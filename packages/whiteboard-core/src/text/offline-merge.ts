/**
 * Joining two people's edits of the same words, when one of them was out of
 * reach of the store: nothing either of them wrote is lost.
 */

import { clampElementText } from '../image-source.ts';

/** With more lines than this on any side, the two texts are kept one below the other. */
export const MAX_JOINED_LINES = 400;

/** The one stretch of `before` that differs from `after`: `[from, to)` was replaced by `put`. */
interface Replaced<T> {
  from: number;
  to: number;
  put: T[];
}

function replacedBetween<T>(before: readonly T[], after: readonly T[]): Replaced<T> {
  const shorter = Math.min(before.length, after.length);
  let from = 0;
  while (from < shorter && before[from] === after[from]) from += 1;
  let tail = 0;
  while (tail < shorter - from && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return { from, to: before.length - tail, put: after.slice(from, after.length - tail) };
}

const sizeOf = (change: Replaced<unknown>): number => change.to - change.from + change.put.length;

/** Words, the spaces between them and line breaks, in order. */
function pieces(text: string): string[] {
  const found: string[] = [];
  let from = 0;
  for (let at = 1; at <= text.length; at++) {
    const [last, next] = [text[at - 1]!, text[at]];
    if (next !== undefined && last !== '\n' && next !== '\n' && isSpace(last) === isSpace(next)) continue;
    found.push(text.slice(from, at));
    from = at;
  }
  return found;
}

const isSpace = (char: string | undefined): boolean => char !== undefined && char.trim() === '';
const BETWEEN_WORDS = /[^\p{L}\p{N}\p{M}]+/u;
const wordsOf = (line: string): string[] => line.split(BETWEEN_WORDS).filter((word) => word !== '');

/** Whether `longer` is `shorter` with something after it that does not spell its last word further. */
function goesOnFrom(longer: string, shorter: string): boolean {
  if (!longer.startsWith(shorter)) return false;
  const [joined = ''] = pieces(longer.slice(shorter.length));
  return !/\p{L}|\p{N}/u.test(joined);
}

/** Both texts, theirs first; only one of them when it already says what the other does. */
function keepBoth(theirs: string, mine: string): string {
  if (theirs === '' || goesOnFrom(mine, theirs)) return mine;
  if (mine === '' || goesOnFrom(theirs, mine)) return theirs;
  return `${theirs}\n${mine}`;
}

/** How surely two lines are the same line, edited: 0 when they are not. */
function likeness(before: string, after: string): number {
  if (before === after) return before.trim() === '' ? 0.5 : 2;
  const [a, b] = [wordsOf(before), wordsOf(after)];
  const [few, many] = a.length <= b.length ? [a, b] : [b, a];
  if (few.length === 0) return 0;
  const shared = few.filter((word) => many.includes(word)).length / few.length;
  return shared >= 0.5 ? shared : 0;
}

/** For each line of `before`, its line in `after` (-1: gone), keeping the order and the most likeness. */
function matchLines(before: readonly string[], after: readonly string[]): number[] {
  const alike = before.map((line) => after.map((other) => likeness(line, other)));
  const best = Array.from({ length: before.length + 1 }, () => new Float64Array(after.length + 1));
  for (let row = before.length - 1; row >= 0; row--) {
    for (let column = after.length - 1; column >= 0; column--) {
      best[row]![column] = Math.max(best[row + 1]![column]!, best[row]![column + 1]!, alike[row]![column]! + best[row + 1]![column + 1]!);
    }
  }
  let next = 0;
  return before.map((_, row) => {
    for (; next < after.length && best[row]![next]! > best[row + 1]![next]!; next++) {
      const score = alike[row]![next]!;
      if (score > 0 && best[row]![next] === score + best[row + 1]![next + 1]!) return next++;
    }
    return -1;
  });
}

/** One side read against the lines it started from. */
interface Side {
  /** Each starting line as this side has it (`undefined`: deleted). */
  kept: (string | undefined)[];
  /** The lines this side added before each starting line, and after the last. */
  added: string[][];
}

function readSide(start: readonly string[], text: string): Side {
  const lines = text.split('\n');
  const places = matchLines(start, lines);
  const added = Array.from({ length: start.length + 1 }, (): string[] => []);
  let slot = 0;
  let from = 0;
  places.forEach((place, index) => {
    if (place < 0) return;
    added[slot] = lines.slice(from, place);
    slot = index + 1;
    from = place + 1;
  });
  added[slot] = lines.slice(from);
  return { kept: places.map((place) => (place < 0 ? undefined : lines[place])), added };
}

/** A line both sides changed. */
function joinLine(start: string, theirs: string, mine: string): string {
  const addsWords = (line: string): boolean => {
    const more = line.startsWith(start) ? line.slice(start.length) : '';
    return isSpace(more[more[0] === ',' || more[0] === ';' ? 1 : 0]) && /\p{L}/u.test(more);
  };
  if (addsWords(theirs) && addsWords(mine) && !goesOnFrom(theirs, mine) && !goesOnFrom(mine, theirs)) return theirs + mine.slice(start.length);
  const words = pieces(start);
  const [first, second] = [replacedBetween(words, pieces(theirs)), replacedBetween(words, pieces(mine))].sort((a, b) => a.from - b.from) as [Replaced<string>, Replaced<string>];
  const between = words.slice(first.to, second.from).join('');
  if (between.trim() === '') return keepBoth(theirs, mine);
  return [...words.slice(0, first.from), ...first.put, between, ...second.put, ...words.slice(second.to)].join('');
}

/** The text both started from: the first of `bases`, or a later one `theirs` only adds to that is closer to both. */
function startOf(theirs: string, mine: string, bases: readonly string[]): string {
  const [first = '', ...others] = bases;
  const [theirPieces, myPieces] = [pieces(theirs), pieces(mine)];
  const distance = (base: string): number => sizeOf(replacedBetween(pieces(base), theirPieces)) + sizeOf(replacedBetween(pieces(base), myPieces));
  let start = first;
  for (const base of others) {
    const change = replacedBetween(pieces(base), theirPieces);
    if (change.from === change.to && distance(base) < distance(start)) start = base;
  }
  return start;
}

const isLong = (text: string): boolean => text.split('\n', MAX_JOINED_LINES + 1).length > MAX_JOINED_LINES;

/**
 * The text after someone else stored `theirs` while `mine` could not be
 * sent. `bases` are what `mine` was typed on, the stored text first. Edits of
 * different lines, or of different words in a line, are all kept; edits of
 * the same words leave both lines, theirs first.
 */
export function joinOfflineText(theirs: string, mine: string, bases: readonly string[]): string {
  if (theirs === '' || bases.includes(theirs)) return mine;
  if (mine === '' || bases.includes(mine)) return theirs;
  if ([theirs, mine, ...bases].some(isLong)) return keepBoth(theirs, mine);
  const start = startOf(theirs, mine, bases).split('\n');
  const [other, own] = [readSide(start, theirs), readSide(start, mine)];
  const lines: string[] = [];
  const add = (slot: number): void => {
    const [a, b] = [other.added[slot]!, own.added[slot]!];
    if (a.length > 0 && b.length > 0) lines.push(keepBoth(a.join('\n'), b.join('\n')));
    else lines.push(...a, ...b);
  };
  start.forEach((line, index) => {
    add(index);
    const [a, b] = [other.kept[index], own.kept[index]];
    if (a !== undefined && b !== undefined) lines.push(a === line || a === b ? b : b === line ? a : joinLine(line, a, b));
    else if (a !== undefined || b !== undefined) {
      const left = (a ?? b)!;
      if (left !== line) lines.push(left);
    }
  });
  add(start.length);
  return lines.join('\n');
}

/** {@link joinOfflineText}, or `mine` alone when both together are more than an element holds. */
export function joinElementText(theirs: string, mine: string, bases: readonly string[]): string {
  const joined = joinOfflineText(theirs, mine, bases);
  return clampElementText(joined) === joined ? joined : mine;
}

export function textChangeSize(first: string, second: string): number {
  return sizeOf(replacedBetween([...first], [...second]));
}

export type TextBranch = [string, string[]];

/** The first string in a saved version is the current text. The rest are its earlier versions. */
export function textBranches(stored: Readonly<Record<string, unknown>>): TextBranch[] {
  return Object.entries(stored).filter((entry): entry is TextBranch => {
    const [key, texts] = entry;
    return key.startsWith('late_') && Array.isArray(texts) && texts.length > 0 && texts.every(text => typeof text === 'string');
  }).sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1);
}

export function joinedBranches(start: string, branches: TextBranch[]): string {
  const superseded = new Set(branches.filter(([key, [head]]) =>
    branches.some(([other, words]) => key !== other && words.includes(head!, 1))
  ).map(([key]) => key));
  return branches.reduce((text, [key, [mine = '', ...bases]]) =>
    superseded.has(key) ? text : joinElementText(text, mine, bases), start);
}

/** A stored element with the words set aside in it joined into its text. */
export function joinSetAside(stored: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  if (!Object.keys(stored).some(key => key.startsWith('late_'))) return stored;
  const versions = textBranches(stored);
  const rest = Object.fromEntries(Object.entries(stored).filter(([key]) => !key.startsWith('late_')));
  if (versions.length === 0) return rest;
  return { ...rest, text: joinedBranches(String(stored.text ?? ''), versions) };
}

/** Whether `longer` is `text` with something put in at one place, so that nothing of `text` is missing from it. */
export function holdsAll(longer: string, text: string): boolean {
  const { from, to } = replacedBetween(pieces(text), pieces(longer));
  return from === to;
}

/** Whether `next` was typed on `own` rather than on `shown`, the text the board has now. */
export function typedOn(next: string, own: string, shown: string): boolean {
  const [onOwn, onShown] = [own, shown].map((text) => replacedBetween([...text], [...next])) as [Replaced<string>, Replaced<string>];
  const onlyTakesOut = (change: Replaced<string>): boolean => change.put.length === 0;
  if (onlyTakesOut(onShown) && !onlyTakesOut(onOwn)) return false;
  return sizeOf(onOwn) < sizeOf(onShown);
}
