/**
 * How much of a recording an edited transcript in a tab kept, chapter by chapter: the words of each `##` section
 * against those said in the same minutes (`captions.ts`). An agent that writes a long transcript in one go condenses
 * it evenly and does not notice; the numbers say which minutes to open again. They cannot tell a good edit from a bad
 * one, only a chapter that is too short to hold what was said.
 */
import { type Block, type Inline, committed, isAtom, isVideoMedia } from '@openartifactsai/docs-core';
import { amountOf, clock, cuesOf, hanIn, secondsOf } from '../captions.ts';
import type { DocStore } from './store.ts';

/** `thin`: under the floor. `thinner`: well under the tab's other chapters. `fuller`: longer than speech turns into. */
export type CoverageFlag = 'thin' | 'thinner' | 'fuller' | 'open';

export interface CoverageChapter {
  title: string;
  /** When it starts, and when the next one does. */
  at: string;
  to?: string;
  kept: number;
  said: number;
  ratio: number;
  /** Pictures and drawings in it. */
  figures: number;
  flag?: CoverageFlag;
}

export interface Coverage {
  tab: string;
  kept: number;
  said: number;
  ratio: number;
  /** The least a fair edit keeps between these two languages; null when that is not known. */
  floor: number | null;
  chapters: CoverageChapter[];
  /** What the flags in `chapters` ask for. */
  flags?: Partial<Record<CoverageFlag, string>>;
  /** Sections with no time: measured with nothing. */
  untimed?: string[];
  note?: string;
}

const FLAGS: Record<CoverageFlag, string> = {
  thin: 'Too short to hold what was said: read these minutes of the source again and put back what is missing. Never pad.',
  thinner: 'Much shorter than the other chapters: read these minutes again.',
  fuller: 'Longer than what was said: check that nothing was added in a speaker’s name.',
  open: 'Still to be written.',
};

type Script = 'han' | 'hangul' | 'other';

function scriptOf(text: string): Script {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (hanIn(text) > letters / 2) return 'han';
  return (text.match(/\p{sc=Hangul}/gu)?.length ?? 0) > letters / 2 ? 'hangul' : 'other';
}

/**
 * Speech loses about a quarter of its words when only fillers and repeats go. English into Chinese was measured on
 * finished transcripts: 1.1 to 1.6 characters a word when little is lost, under 0.7 when follow-up questions and
 * examples are gone.
 */
export function coverageFloor(from: Script, into: Script): number | null {
  if (from === into) return 0.6;
  if (from === 'other' && into === 'han') return 0.9;
  if (from === 'han' && into === 'other') return 0.4;
  return null;
}

const headingOf = (block: Block): number => (block.type === 'paragraph' ? Number(block.attrs?.heading) || 0 : 0);
const wordsOf = (inline: readonly Inline[] | undefined): string => (inline ?? []).map((item) => (isAtom(item) ? ' ' : item.ch)).join('');
const TIME = /(?:\d{1,2}:)?\d{1,2}:\d{2}(?!\d)/;
const TIMES = new RegExp(TIME.source, 'g');
/** A caption written as a paragraph of its own. */
const CAPTION = /^(?:图|圖|図|표|그림|Figure|Fig\.)\s?\d+/i;
/** How far into a section its time is looked for, in characters. */
const TIME_WITHIN = 600;

/** When a section starts: the time a link there jumps to (`&t=760s`), else the first time it writes. */
function startOf(blocks: readonly Block[]): number | null {
  let left = TIME_WITHIN;
  let written: number | null = null;
  const visit = (list: readonly Block[]): number | null => {
    for (const block of list) {
      if (left <= 0) return null;
      for (const item of block.inline ?? []) {
        const href = isAtom(item) ? undefined : item.marks?.link;
        const at = typeof href === 'string' ? /[?&#]t=(\d+)/.exec(href) : null;
        if (at) return Number(at[1]);
      }
      const text = wordsOf(block.inline);
      written ??= TIME.test(text) ? secondsOf(TIME.exec(text)![0]) : null;
      left -= text.length;
      const inside = visit(block.children ?? []);
      if (inside !== null) return inside;
    }
    return null;
  };
  return visit(blocks) ?? written;
}

/** What a section says in running text. Tables, code, pictures and their captions are beside the speech, not in it. */
function measure(blocks: readonly Block[]): { text: string; figures: number; open: boolean } {
  const lines: string[] = [];
  let figures = 0;
  let open = false;
  const visit = (list: readonly Block[], said: boolean) => {
    for (const block of list) {
      if (block.type === 'pending') open = true;
      if (block.type === 'embed') figures++;
      for (const item of block.inline ?? []) if (isAtom(item) && item.atom === 'media' && !isVideoMedia(item.attrs)) figures++;
      const text = wordsOf(block.inline);
      if (said && block.type === 'paragraph' && !CAPTION.test(text.trim())) lines.push(text.replace(TIMES, ' '));
      visit(block.children ?? [], said && block.type !== 'table' && block.type !== 'figure');
    }
  };
  visit(blocks, true);
  return { text: lines.join('\n'), figures, open };
}

interface Section {
  title: string;
  blocks: Block[];
}

/** The tab's `##` sections (`#`, when it has several and no `##`), without a closing note under a rule; none without either. */
function sectionsOf(blocks: readonly Block[]): Section[] {
  const level = blocks.some((block) => headingOf(block) === 2) ? 2 : 1;
  // A lone `#` is the tab's title: the times under it are the recording's own (its length, its chapter list).
  if (level === 1 && blocks.filter((block) => headingOf(block) === 1).length < 2) return [];
  const sections: Section[] = [];
  for (const block of blocks) {
    if (headingOf(block) === level) sections.push({ title: wordsOf(block.inline).replace(/\s+/g, ' ').trim(), blocks: [block] });
    else sections.at(-1)?.blocks.push(block);
  }
  const last = sections.at(-1);
  const rule = last ? last.blocks.findLastIndex((block) => block.type === 'horizontalRule') : -1;
  if (last && rule > 0) last.blocks.length = rule;
  return sections;
}

const round = (value: number): number => Math.round(value * 100) / 100;

export interface CoverageOptions {
  /** Ranges that are not the conversation (a sponsor's message), in seconds. */
  skip?: readonly (readonly [number, number])[];
  floor?: number;
}

/** Measures the sections of `blocks` against `source`, a caption file or transcript. */
export function coverageOf(tab: string, blocks: readonly Block[], source: string, options: CoverageOptions = {}): Coverage {
  const sections = sectionsOf(blocks).map((section) => ({ ...section, ...measure(section.blocks), start: startOf(section.blocks) }));
  const everything = sections.length ? sections.map((section) => section.text).join('\n') : measure(blocks).text;
  const all = cuesOf(source);
  const said = all.filter((cue) => !(options.skip ?? []).some(([from, to]) => cue.t >= from && cue.t < to));
  const heard = all.length ? said.map((cue) => cue.text).join(' ') : source;
  const floor = options.floor ?? coverageFloor(scriptOf(heard), scriptOf(everything));
  const timed = sections.flatMap((section) => (section.start === null ? [] : [{ ...section, start: section.start }])).sort((a, b) => a.start - b.start);
  if (!all.length || !timed.length) {
    const kept = amountOf(everything);
    const total = amountOf(heard);
    return { tab, kept, said: total, ratio: round(kept / (total || 1)), floor, chapters: [], note: `${!all.length ? 'The source has no times' : sections.length ? 'No section of the tab says when it starts' : 'The tab has no ## sections yet'}: only the whole was measured. Compare it chapter by chapter yourself.` };
  }
  const chapters = timed.map((section, index): CoverageChapter & { open: boolean } => {
    const next = timed[index + 1]?.start;
    const words = said.reduce((sum, cue) => (cue.t >= section.start || index === 0) && cue.t < (next ?? Infinity) ? sum + amountOf(cue.text) : sum, 0);
    const kept = amountOf(section.text);
    return { title: section.title, at: clock(section.start), ...(next === undefined ? {} : { to: clock(next) }), kept, said: words, ratio: round(kept / (words || 1)), figures: section.figures, open: section.open };
  });
  const written = chapters.filter((chapter) => !chapter.open).map((chapter) => chapter.ratio).sort((a, b) => a - b);
  const middle = written[Math.floor(written.length / 2)] ?? 0;
  const flagOf = ({ open, ratio, said: words }: (typeof chapters)[number]): CoverageFlag | undefined => {
    if (open) return 'open';
    if (!words) return undefined;
    if (floor !== null && ratio < floor) return 'thin';
    if (ratio < middle * 0.7) return 'thinner';
    return floor !== null && ratio > floor * 2.2 ? 'fuller' : undefined;
  };
  const flagged = chapters.map(({ open, ...chapter }) => {
    const flag = flagOf({ open, ...chapter });
    return { ...chapter, ...(flag ? { flag } : {}) };
  });
  const flags = Object.fromEntries(flagged.flatMap(({ flag }) => (flag ? [[flag, FLAGS[flag]]] : [])));
  const kept = flagged.reduce((sum, chapter) => sum + chapter.kept, 0);
  const total = flagged.reduce((sum, chapter) => sum + chapter.said, 0);
  const untimed = sections.filter((section) => section.start === null).map((section) => section.title);
  return {
    tab,
    kept,
    said: total,
    ratio: round(kept / (total || 1)),
    floor,
    chapters: flagged,
    ...(Object.keys(flags).length ? { flags } : {}),
    ...(untimed.length ? { untimed } : {}),
  };
}

/** `31:58-34:30`, alone, in a list or with commas between, as seconds; null for anything else. */
export function rangesOf(given: unknown): [number, number][] | null {
  if (given === undefined) return [];
  const list = typeof given === 'string' ? given.split(',') : given;
  if (!Array.isArray(list)) return null;
  const ranges: [number, number][] = [];
  for (const item of list) {
    const found = typeof item === 'string' ? new RegExp(`^\\s*(${TIME.source})\\s*[-–]\\s*(${TIME.source})\\s*$`).exec(item) : null;
    if (!found) return null;
    const range: [number, number] = [secondsOf(found[1]!), secondsOf(found[2]!)];
    if (range[1] <= range[0]) return null;
    ranges.push(range);
  }
  return ranges;
}

/** The coverage of one tab of the doc in `store`. */
export function tabCoverage(store: DocStore, tab: string, source: string, options: CoverageOptions): Coverage {
  return coverageOf(store.tab(tab).name, committed(store.doc(tab)).blocks, source, options);
}
