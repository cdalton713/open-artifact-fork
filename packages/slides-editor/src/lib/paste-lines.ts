import {
  LIMITS, LIST_LEVELS, countMarks, normalizeRuns, runsLength, type ListItem, type ListNode, type Marks, type Run, type TextBlock, type TextNode,
} from '@openartifactsai/slides-core';

/**
 * The lines a paste holds, whatever it was written in, and what they become: the blocks of a text box, one list, or
 * plain runs where no list fits.
 */

/** One pasted line. */
export interface PasteLine {
  runs: Run[];
  list?: 'ul' | 'ol';
  /** 0 for the outer list. */
  level?: number;
  /** The number of an `ol` line; absent when it follows from the line before. */
  number?: number;
  /** A marker as its source spelled it (`a.`, `(iv)`, `1.2`). */
  label?: string;
  heading?: number;
}

/** What a paste may hold before it is read as plain text only. */
export const PASTE_LIMITS = { text: 50_000, html: 1_000_000, lines: 500, tables: 10 };

const LONGEST_ADDRESS = 2048;
const HARD_SPACE = '\u00a0';
const STRIKE = { 'text-decoration-line': 'line-through' } as const;

export const strikeMarks = (marks: Marks): Marks => ({ ...marks, look: { ...marks.look, ...STRIKE } });

export const lineText = (line: PasteLine): string => line.runs.map((run) => run.text).join('');

/** Something a person can see: not blank, not a control or an ignorable character. */
export const isSeen = (text: string): boolean => /[^\s\p{C}\p{DI}\u2800]/u.test(text);

/** The address a pasted link keeps: a full web address on some host, with no name or password in it. */
export function pastedAddress(href: string | undefined): string | undefined {
  const address = href?.trim() ?? '';
  if (address.length > LONGEST_ADDRESS || /[\s\p{C}\\]/u.test(address)) return undefined;
  if (!address.startsWith('https://') && !address.startsWith('http://')) return undefined;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  const named = url.hostname !== '' && !url.hostname.endsWith('.');
  return named && url.username === '' && url.password === '' ? address : undefined;
}

/** `line` with words put before it. */
export function withLead(line: PasteLine, lead: string): PasteLine {
  return lead === '' ? line : { ...line, runs: normalizeRuns([{ text: lead }, ...line.runs]) };
}

/** The number each line shows: its own, or one more than the last at its level. 0 for lines without one. */
function shownNumbers(lines: readonly PasteLine[], numberOf: (line: PasteLine, index: number) => number | undefined): number[] {
  const last: number[] = [];
  return lines.map((line, index) => {
    const level = line.list ? (line.level ?? 0) : -1;
    last.length = level + 1;
    if (level < 0) return 0;
    last[level] = line.list === 'ol' ? (numberOf(line, index) ?? (last[level] ?? 0) + 1) : 0;
    return last[level]!;
  });
}

/** The list markers written out, as plain text shows them. */
export function markerTexts(lines: readonly PasteLine[], bullet = '\u2022'): string[] {
  const numbers = shownNumbers(lines, (line) => line.number);
  return lines.map((line, i) => (line.list ? `${'  '.repeat(line.level ?? 0)}${line.list === 'ul' ? bullet : `${numbers[i]}.`} ` : ''));
}

/** The lines as they read in plain text. */
export function linesAsText(lines: readonly PasteLine[]): string {
  const markers = markerTexts(lines);
  return lines.map((line, i) => markers[i] + lineText(line)).join('\n');
}

/** Lines that count down by one from the first, at the outer level. */
function countsDown(lines: readonly PasteLine[]): boolean {
  const outer = lines.filter((line) => !line.level).map((line) => line.number);
  return outer.length > 1 && outer[0] !== undefined && outer.every((number, i) => number === outer[0]! - i);
}

/** Runs of lines that one list can hold: its outer items are of one kind, and so are those of each level in it. */
function splitLists(lines: readonly PasteLine[]): { groups: PasteLine[][]; fits: boolean } {
  const groups: PasteLine[][] = [];
  let fits = true;
  let group: PasteLine[] | undefined;
  const clash = (line: PasteLine): boolean => group!.some((other) => (other.level ?? 0) === (line.level ?? 0) && other.list !== line.list);
  for (const line of lines) {
    if (!line.list) {
      group = undefined;
      groups.push([line]);
      continue;
    }
    if (group && clash(line)) {
      const outer = line.level ? group.findLastIndex((other) => !other.level) : group.length;
      if (outer <= 0) fits = false;
      const moved: PasteLine[] = outer > 0 ? group.splice(outer) : group.splice(0);
      group = moved;
      if (outer > 0) groups.push(group);
      if (group.length && clash(line)) fits = false;
    } else if (!group) {
      group = [];
      groups.push(group);
    }
    group.push(line);
  }
  return { groups, fits };
}

/** A numbered line with its number in its words. */
function numberWritten(line: PasteLine, marker: string): PasteLine {
  const lead = line.label === undefined ? marker : `${HARD_SPACE.repeat(4 * (line.level ?? 0))}${line.label} `;
  return withLead({ runs: line.runs, ...(line.heading && { heading: line.heading }) }, lead);
}

/** Heading lines among others are bold through and through. */
function withBoldHeadings(lines: readonly PasteLine[]): PasteLine[] {
  if (lines.length < 2) return [...lines];
  return lines.map((line) => (line.heading ? { ...line, runs: line.runs.map((run) => ({ ...run, marks: { ...run.marks, b: true as const } })) } : line));
}

/** The lines without the marks past `room`, counted from the first. */
function withinMarks(lines: readonly PasteLine[], room: number): PasteLine[] {
  let left = room;
  return lines.map((line) => {
    left -= countMarks(line.runs);
    return left >= 0 ? line : { ...line, runs: normalizeRuns(line.runs.map(({ text }) => ({ text }))) };
  });
}

function listNode(group: readonly PasteLine[]): ListNode {
  const kinds = new Map(group.map((line) => [line.level ?? 0, line.list!]));
  const tag = kinds.get(0) ?? group[0]!.list!;
  const nested = [...kinds].filter(([level, kind]) => level > 0 && kind !== tag);
  return {
    kind: 'list',
    tag,
    style: {},
    items: group.map((line): ListItem => (line.level ? { runs: line.runs, level: Math.min(line.level, LIST_LEVELS - 1) } : { runs: line.runs })),
    ...(nested.length > 0 && { levelTags: Object.fromEntries(nested) }),
  };
}

const blockTag = (heading: number | undefined): TextNode['tag'] => (heading === 1 ? 'h1' : heading === 2 ? 'h2' : heading ? 'h3' : 'p');

export interface BlockOptions {
  /** A list may start at any number and count down (a list of its own can, one inside a text box counts from 1). */
  ownList?: boolean;
  /** Inline marks there is room for. */
  marks?: number;
  /** Headings stay headings instead of bold words. */
  headings?: boolean;
}

/**
 * The blocks of a text box that hold the lines. Where a list would show other numbers than the paste did, the numbers
 * are written into the words. Undefined when the words are too long for one element.
 */
export function blocksOfLines(lines: readonly PasteLine[], { ownList = false, marks = LIMITS.inlineMarks, headings = false }: BlockOptions = {}): TextBlock[] | undefined {
  const numbered = ownList && lines.every((line) => line.list === 'ol');
  const down = numbered && countsDown(lines);
  const wanted = shownNumbers(lines, (line) => line.number);
  const shown = shownNumbers(lines, (line, i) => (numbered && (i === 0 || (down && !line.level)) ? line.number : undefined));
  const split = splitLists(lines);
  const asLists = split.fits && lines.every((line, i) => line.list !== 'ol' || wanted[i] === shown[i]) && (numbered || restartsHold(split.groups, wanted));
  const markers = asLists ? [] : markerTexts(lines);
  const written = asLists ? lines : lines.map((line, i) => (line.list === 'ol' ? numberWritten(line, markers[i]!) : line));
  const drawn = withinMarks(headings ? written : withBoldHeadings(written), marks);
  const blocks = splitLists(drawn).groups.map((group): TextBlock => (group[0]!.list ? listNode(group) : { kind: 'text', tag: headings ? blockTag(group[0]!.heading) : 'p', style: {}, runs: group[0]!.runs }));
  if (runsLength(blocks.flatMap((block) => (block.kind === 'text' ? block.runs : block.items.flatMap((item) => item.runs)))) > LIMITS.textChars) return undefined;
  const [first] = blocks;
  if (numbered && asLists && blocks.length === 1 && first?.kind === 'list') {
    const start = lines[0]!.number ?? 1;
    const natural = down ? lines.filter((line) => !line.level).length : 1;
    if (start !== natural) first.start = start;
    if (down) first.reversed = true;
  }
  return blocks;
}

/** Whether every list starting over still shows the numbers its lines had. */
function restartsHold(groups: readonly PasteLine[][], wanted: readonly number[]): boolean {
  let at = 0;
  return groups.every((group) => {
    const numbers = shownNumbers(group, () => undefined);
    const from = at;
    at += group.length;
    return group.every((line, i) => line.list !== 'ol' || numbers[i] === wanted[from + i]);
  });
}

/** The lines as one run of words with breaks, for text that holds no list. */
export function runsOfLines(lines: readonly PasteLine[], marks: number = LIMITS.inlineMarks): Run[] {
  const markers = markerTexts(lines);
  const written = lines.map((line, i) => (line.list === 'ol' ? numberWritten(line, markers[i]!) : withLead(line, markers[i]!)));
  return normalizeRuns(withinMarks(withBoldHeadings(written), marks).flatMap((line, i) => (i ? [{ text: '\n' }, ...line.runs] : line.runs)));
}
