/**
 * The words a person retyped, as a reading of the film sees them: a reading made under one record of retyped lines
 * still holds once the lines change, each line it read put as the film now shows it. Descriptions written before a
 * line was retyped show it retyped too, wherever its words stand whole.
 */

import { decodeHtmlEntities, type RetypedLine } from '../records/retyped.ts';
import { readScriptText } from './escapes.ts';

const NOTHING_RETYPED: ReadonlyMap<string, string> = new Map();
// A letter, mark or number: any character that is not punctuation, a symbol, a separator or a control.
const NOT_IN_WORDS = /[\p{P}\p{S}\p{Z}\p{C}]/u;
const inWord = (char: string): boolean => char !== '' && !NOT_IN_WORDS.test(char);

const spaced = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The words a line's `was` shows on screen: its code escapes and its entities read. */
export function shownOriginal(was: string): string {
  const read = readScriptText(was) ?? was;
  return spaced(decodeHtmlEntities(read) ?? read);
}

/**
 * Words shown under the lines `before` (`null`: none retyped) and the words shown now under `after`, for each line
 * of `after` whose words differ.
 */
export function retypedSince(before: readonly RetypedLine[] | null, after: readonly RetypedLine[]): ReadonlyMap<string, string> {
  if (before === after) return NOTHING_RETYPED;
  const earlier = new Map((before ?? []).map((line) => [line.was, spaced(line.v)]));
  const changes = new Map<string, string>();
  for (const line of after) {
    const then = earlier.get(line.was) ?? shownOriginal(line.was);
    const now = spaced(line.v);
    if (then !== '' && then !== now) changes.set(then, now);
  }
  return changes.size === 0 ? NOTHING_RETYPED : changes;
}

/** A line read: as now shown when the whole of it was retyped since. */
export const lineAsRetyped = (line: string, changes: ReadonlyMap<string, string>): string => changes.get(spaced(line)) ?? line;

const decimal = /^\p{Nd}$/u;
const numericSeparator = /^[.,:]$/;
function characters(text: string, offset: number): string {
  if (offset < 0 || offset >= text.length) return '';
  const unit = text.charCodeAt(offset);
  const first = offset > 0 && unit >= 0xdc00 && unit < 0xe000 ? offset - 1 : offset;
  return String.fromCodePoint(text.codePointAt(first)!);
}

function wordEdge(text: string, index: number, direction: 1 | -1): boolean {
  const outside = characters(text, index);
  if (inWord(outside)) return false;
  if (!numericSeparator.test(outside)) return true;
  return !decimal.test(characters(text, index - direction)) || !decimal.test(characters(text, index + direction));
}

const standsAlone = (text: string, from: number, to: number): boolean =>
  wordEdge(text, from - 1, -1) && wordEdge(text, to, 1);

/** `text` with each retyped line's words put as now shown where they stand whole, the longest first. */
export function wordsAsRetyped(text: string, changes: ReadonlyMap<string, string>): string {
  if (changes.size === 0 || text === '') return text;
  const longestFirst = [...changes.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
  const pieces: string[] = [];
  let at = 0;
  let kept = 0;
  while (at < text.length) {
    const found = longestFirst.find((words) => text.startsWith(words, at) && standsAlone(text, at, at + words.length));
    if (found === undefined) {
      at += 1;
      continue;
    }
    pieces.push(text.slice(kept, at), changes.get(found) ?? found);
    at += found.length;
    kept = at;
  }
  pieces.push(text.slice(kept));
  return pieces.join('');
}

/** Resolve a pasted line to the words the receiving film needs to keep in its scene list. */
export function descriptionForPaste(text: string, changes: ReadonlyMap<string, string>): string {
  if (wordsAsRetyped(text, changes) === text) return text;
  const reverse = new Map<string, string>();
  for (const [before, after] of changes) reverse.set(after, before);
  const candidate = wordsAsRetyped(text, reverse);
  return wordsAsRetyped(candidate, changes) === text ? candidate : text;
}
