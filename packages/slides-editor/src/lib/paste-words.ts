import { LIST_LEVELS, normalizeRuns, type Run } from '@openartifactsai/slides-core';
import { isSeen, lineText, markerTexts, PASTE_LIMITS, withLead, type PasteLine } from './paste-lines.ts';
import { listMarker, looksLikeMarkdown, markdownParts } from './paste-markdown.ts';
import { counterText, linesOfMarkup, type MarkupLines } from './paste-markup.ts';
import { raisedCount, raiseDigits } from './raised-digits.ts';

/** Reads pasted words: what the clipboard's text or markup says beyond plain characters. */

const isBlank = (line: PasteLine): boolean => line.runs.length === 0;

/** Indents as levels that go up one at a time, headings and links without what they can't show. */
export function settled(lines: readonly PasteLine[]): PasteLine[] {
  const indents: number[] = [];
  return lines.map((line) => {
    const { level: indent = 0, ...rest } = line;
    const runs = normalizeRuns(line.runs.map(({ text, marks }): Run => ({
      text,
      marks: { ...marks, ...(marks?.href && !isSeen(text) && { href: undefined }), ...(line.heading && { b: undefined }) },
    })));
    if (!line.list) {
      indents.length = 0;
      return { ...rest, runs };
    }
    while (indents.length > 0 && indents.at(-1)! >= indent) indents.pop();
    indents.push(indent);
    return { ...rest, runs, level: Math.min(indents.length, LIST_LEVELS) - 1 };
  });
}

/** Plain text that spells out a list, two items or more on end. */
function listInText(text: string): PasteLine[] | undefined {
  let inList = false;
  const lines = text.trimEnd().split('\n').map((line): PasteLine => {
    const item = listMarker(line, '-\u2022');
    if (item && (item.indent === 0 || inList)) {
      inList = true;
      return { runs: [{ text: item.words }], level: item.indent, ...(item.number === undefined ? { list: 'ul' } : { list: 'ol', number: item.number }) };
    }
    if (line.trim()) inList = false;
    return { runs: line.trim() ? [{ text: line }] : [] };
  });
  const kept = lines.filter((line, i) => !isBlank(line) || !lines[i - 1]?.list || !lines[i + 1]?.list);
  return kept.some((line, i) => line.list && kept[i + 1]?.list) ? kept : undefined;
}

function linesOfText(text: string): PasteLine[] | undefined {
  if (!looksLikeMarkdown(text)) return listInText(text);
  const parts = markdownParts(text);
  const [first] = parts;
  return parts.length === 1 && first && 'lines' in first ? first.lines.filter((line) => !isBlank(line)) : undefined;
}

const COUNTED = /\p{L}|\p{N}|\p{Extended_Pictographic}/gu;
/** A marker in front of a line of copied text, and the blank after it. */
const TYPED_MARKER = /^[\s>]*(?:\(?\w{1,4}[.)]|\d{1,3}(?=\t)|o|`{3}\S*)(?:\s|$)/i;

/** The letters, digits and pictures of `text`, addresses aside. */
const countedIn = (text: string): number => text.replace(/(?:https|http):\/\/\S+/gi, '').match(COUNTED)?.length ?? 0;

/** `text` without what only copied text spells: markers and ticks. */
const withoutTyped = (text: string): string =>
  text.split('\n').map((line) => line.replace(TYPED_MARKER, ' ')).join('\n').replace(/\[x\]|\[image: |\u25aa/gi, '');

const labelCount = (line: PasteLine): number => countedIn(withoutTyped(`${line.label ?? ''}\t`));

/** Whether `text` has letters or digits that neither the lines nor `others` do. */
export const saysMoreThan = (text: string, lines: readonly PasteLine[], others: readonly string[] = []): boolean =>
  countedIn(withoutTyped(text)) > countedIn([...lines.map(lineText), ...others].join('\n')) + lines.reduce((sum, line) => sum + labelCount(line), 0);

/** One case, and digits alike whether raised or not. */
const folded = (text: string): string => raiseDigits(text.toUpperCase());

/** Where each line is in `plain`, one after the other; `apart` wants each on a later line than the one before. */
function placesIn(plain: string, lines: readonly PasteLine[], apart: boolean): { from: number; to: number }[] | undefined {
  const places: { from: number; to: number }[] = [];
  let to = 0;
  for (const line of lines) {
    if (apart && places.length > 0) to = Math.max(to, plain.indexOf('\n', to));
    let from = -1;
    for (const char of folded(lineText(line)).replace(/\s+/g, '')) {
      const at = plain.indexOf(char, to);
      if (at < 0) return undefined;
      if (from < 0) from = at;
      to = at + char.length;
    }
    places.push({ from, to });
  }
  return places;
}

/** Whether `text` says every one of `words`, one after the other, list markers and signs aside. */
export const saysInOrder = (text: string, words: readonly string[]): boolean =>
  placesIn(folded(text), words.map((said) => ({ runs: [{ text: (withoutTyped(said).match(COUNTED) ?? []).join('') }] })), false) !== undefined;

/** The lines when they are what `text` says, with the blank lines both have. */
export function matchedLines(text: string, { lines, spaced }: Pick<MarkupLines, 'lines' | 'spaced'>): PasteLine[] | undefined {
  const plain = folded(text);
  const places = placesIn(plain, lines, true) ?? placesIn(plain, lines, false);
  return places && lines.flatMap((line, i) => {
    const above = lines[i - 1];
    if (!above || !spaced.has(line) || (line.list && above.list)) return [line];
    return /\n[^\S\n]*\n/.test(plain.slice(places[i - 1]!.to, places[i]!.from)) ? [{ runs: [] }, line] : [line];
  });
}

const sameLines = (text: string, lines: readonly PasteLine[]): boolean =>
  folded(text.split('\n').map((line) => line.trim()).filter((line) => line).join('\n')) === folded(lines.map((line) => lineText(line).trim()).join('\n'));

/** The lines of `html`, when they and `text` say the same. */
function linesOfHtml(text: string, html: string, withAlts: boolean): PasteLine[] | undefined {
  let read = linesOfMarkup(html, withAlts);
  if (text.split('\n').filter((line) => line.trim()).length > read.lines.length) {
    const apart = linesOfMarkup(html, withAlts, true);
    if (sameLines(text, apart.lines)) read = apart;
  }
  if (read.lines.length > PASTE_LIMITS.lines) return undefined;
  if (saysMoreThan(text, read.lines)) return undefined;
  const lines = matchedLines(text, read)?.map((line) => withLead(line, read.ticks.get(line) ?? ''));
  const [only] = lines ?? [];
  if (!lines || !only || lines.length > 1 || only.list || lineText(only).startsWith(' ')) return lines;
  const runs = [...(text.startsWith(' ') ? [{ text: ' ' }] : []), ...only.runs, ...(text.endsWith(' ') ? [{ text: ' ' }] : [])];
  return [{ ...only, runs: normalizeRuns(runs) }];
}

/** How the slide counts each level of a numbered list. */
const LEVEL_STYLES = ['1', 'a', 'i'] as const;
const MOST_LETTERED = 39;

/** The number a marker stands for at a level, when the slide would write it the same way. */
function numberOf(label: string, level: number): number | undefined {
  const style = LEVEL_STYLES[Math.min(level, LEVEL_STYLES.length - 1)]!;
  const said = /[.)]$/.test(label) ? label.slice(label.startsWith('(') ? 1 : 0, -1) : '';
  if (!/^\w+$/.test(said)) return undefined;
  const digits = /^\d{1,3}$/.test(said);
  for (let n = digits ? Number(said) : 1; n <= (digits ? Number(said) : MOST_LETTERED); n++) if (counterText(n, style) === said) return n;
  return undefined;
}

/** Settled lines with their markers read as numbers. Where one can't be, every number between two paragraphs is written out. */
export function labelled(lines: readonly PasteLine[], read: readonly PasteLine[]): PasteLine[] {
  const indents = read.map((line) => (line.list ? Math.min(line.level ?? 0, LIST_LEVELS - 1) : LIST_LEVELS - 1));
  const numbered = lines.map((line): PasteLine => (line.label === undefined ? line : { ...line, number: numberOf(line.label, line.level ?? 0) }));
  const outermost = Math.min(...indents);
  const markers = markerTexts(numbered);
  const out: PasteLine[] = [];
  for (let from = 0; from < numbered.length; ) {
    const next = numbered.findIndex((line, i) => i > from && !line.list && !isBlank(line));
    const to = next < 0 ? numbered.length : next;
    const odd = numbered.slice(from, to).some((line) => line.label !== undefined && line.number === undefined);
    for (let i = from; i < to; i++) {
      const line = numbered[i]!;
      if (!odd || line.list !== 'ol') out.push(line);
      else out.push(withLead({ runs: line.runs }, `${'\u00a0'.repeat(4 * Math.min(LIST_LEVELS - 1, indents[i]! - outermost))}${line.label ?? markers[i]!.trim()} `));
    }
    from = to;
  }
  return out;
}

/** Whether the lines say more than their characters do. */
const saysMore = (lines: readonly PasteLine[]): boolean =>
  lines.some((line) => line.list || line.heading || line.label !== undefined || line.runs.some((run) => run.marks));

/** Whether the lines raise digits that `text` has flat, and are the same words otherwise. */
function raisesMore(text: string, lines: readonly PasteLine[]): boolean {
  const read = lines.map(lineText).join('\n');
  const squeezed = (words: string): string => folded(words).replace(/\s+/g, '');
  return raisedCount(read) > raisedCount(text) && squeezed(read) === squeezed(text);
}

/**
 * The lines of a paste with their lists, headings, emphasis and links. Undefined when its plain text says it all.
 * `inItem` is a paste into a list item, which has a marker already.
 */
export function wordsOfPaste(text: string, html: string, inItem = false): PasteLine[] | undefined {
  const plain = text.replace(/\r\n?/g, '\n');
  if (plain.length > PASTE_LIMITS.text || html.length > PASTE_LIMITS.html || /<(?:table|tr|td|th)[\s>]/i.test(html)) return undefined;
  const read = html ? (linesOfHtml(plain, html, false) ?? linesOfHtml(plain, html, true)) : linesOfText(plain);
  if (!read || read.length > PASTE_LIMITS.lines) return undefined;
  const lines = settled(read);
  if (!saysMore(lines) && !raisesMore(plain, lines)) return undefined;
  if (!inItem) return labelled(lines, read);
  if (read.some((line) => labelCount(line) > 0)) return undefined;
  return lines.map(({ label = '', ...line }) => (/^\d{1,3}\D/.test(label) ? { ...line, number: Number.parseInt(label, 10) } : line));
}
