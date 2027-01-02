/**
 * A limit on highlighting one block, so that a long or odd one (thousands of brackets never closed) shows as plain
 * text instead of holding up the page. The grammars' patterns count what they read, and stop when it is too much.
 */
import type { HLJSApi, Language, LanguageFn, Mode } from 'highlight.js';

/** How long a block of this many characters may take, in milliseconds. */
export const timeAllowed = (length: number): number => 500 + length / 40;

/** How many characters its patterns may read in all, over and over. */
export const readingAllowed = (length: number): number => Math.min(2500 * length, 250 * length + 4_000_000);

/** How many pieces it may be drawn in, a piece inside others counting once for each. */
export const piecesAllowed = (length: number): number => Math.min(100 * length, 20 * length + 200_000);

/** What starting a pattern costs, in characters. */
const START = 64;
/** The clock is read each time this many characters are. */
const BETWEEN_LOOKS = 5000;

/** The block being highlighted: what it may still read, and until when. */
interface Reading {
  left: number;
  unseen: number;
  until: number;
  now: () => number;
}

let reading: Reading | null = null;

function read(length: number): void {
  if (!reading) return;
  reading.left -= START + length;
  reading.unseen += length;
  if (reading.unseen >= BETWEEN_LOOKS) {
    reading.unseen = 0;
    if (reading.now() > reading.until) reading.left = -1;
  }
}

/** The parts of a compiled mode the highlighter keeps to itself. */
interface Pattern {
  lastIndex: number;
  exec: (text: string) => { index: number; 0: string } | null;
}
interface Matcher {
  getMatcher: (index: number) => Pattern;
}
interface CompiledMode extends Mode {
  matcher?: Matcher;
  endRe?: RegExp;
}

function countPattern(pattern: Pattern): void {
  const exec = pattern.exec.bind(pattern);
  pattern.exec = text => {
    if (reading && reading.left < 0) throw new Error('too much to highlight');
    const from = pattern.lastIndex;
    const match = exec(text);
    read((match ? match.index + match[0].length : text.length) - from);
    return match;
  };
}

function countMatcher(matcher: Matcher): Matcher {
  const find = matcher.getMatcher.bind(matcher);
  const counted = new Set<Pattern>();
  matcher.getMatcher = index => {
    const pattern = find(index);
    if (!counted.has(pattern)) countPattern(pattern);
    counted.add(pattern);
    return pattern;
  };
  return matcher;
}

/** A mode's end counts only where the text starts: looking on from there would read the rest of the block each time. */
function atStart(end: RegExp): RegExp {
  const pattern = new RegExp(end.source, `${end.flags.replace(/[gy]/g, '')}y`);
  const exec = pattern.exec.bind(pattern);
  pattern.exec = text => {
    pattern.lastIndex = 0;
    return exec(text);
  };
  return pattern;
}

/** Has a mode keep its patterns, as they are compiled, in the counted form. */
function countMode(mode: Mode): void {
  const compiled = mode as CompiledMode;
  let matcher = compiled.matcher;
  let endRe = compiled.endRe;
  Object.defineProperties(compiled, {
    matcher: { configurable: true, enumerable: true, get: () => matcher, set: (next: Matcher) => (matcher = countMatcher(next)) },
    endRe: { configurable: true, enumerable: true, get: () => endRe, set: (next: RegExp) => (endRe = atStart(next)) },
  });
}

/** A grammar whose patterns {@link withinBudget} can stop. */
export const countedGrammar =
  (grammar: LanguageFn): LanguageFn =>
  (hljs: HLJSApi): Language => {
    const language = grammar(hljs);
    language.compilerExtensions = [...(language.compilerExtensions ?? []), countMode];
    return language;
  };

/** What `highlight` makes of a block of this many characters, or null when it reads too much or takes too long. */
export function withinBudget<T>(length: number, highlight: () => T, now: () => number = () => performance.now()): T | null {
  const block: Reading = { left: readingAllowed(length + 1), unseen: 0, until: now() + timeAllowed(length), now };
  reading = block;
  try {
    const made = highlight();
    return block.left < 0 ? null : made;
  } finally {
    reading = null;
  }
}

/** How many pieces highlighted HTML is drawn in: each stretch of text, once for every span around it. */
export function piecesIn(html: string): number {
  let depth = 0;
  let pieces = 0;
  for (const [, closes] of html.matchAll(/<(\/?)span[^>]*>|[^<]+/g)) {
    if (closes === undefined) pieces += depth;
    else depth += closes ? -1 : 1;
  }
  return pieces;
}
