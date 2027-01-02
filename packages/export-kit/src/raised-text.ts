/**
 * Superscripts and subscripts in a text layer. A PDF's text says nothing of a raised "2", so copied
 * text would read "m2". Where Unicode has small characters for it and the text around makes it part
 * of a number or a power, the word is written with those; all of them move onto the line they sit by.
 */

import { baselineOf, type TextTags, type Word } from './text-layer.ts';

const SMALL = { sup: '\u2070\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079', sub: '\u2080\u2081\u2082\u2083\u2084\u2085\u2086\u2087\u2088\u2089' };
const MINUS_ABOVE = '\u207b';
const PLUS_ABOVE = '\u207a';
const N_ABOVE = '\u207f';
const SMALL_ABOVE = new Set([...SMALL.sup, MINUS_ABOVE, PLUS_ABOVE, N_ABOVE]);
/** A gap up to this much of the font size is none. */
const CLOSE = 0.15;

const samePlace = (a: TextTags, b: TextTags): boolean => a.block === b.block && a.item === b.item && a.turn === b.turn && a.label === b.label && a.describes === b.describes;

/** How high a word's baseline is, in the direction its letters point up. */
function height(word: Word, baseline?: (word: Word) => number): number {
  if (baseline) return (word.turn === 'down' ? 1 : -1) * baseline(word);
  if (word.turn) return ((word.left + word.right) / 2) * (word.turn === 'up' ? -1 : 1);
  return -baselineOf(word);
}

function follows(word: Word | undefined, before: Word | undefined): boolean {
  if (!word || !before || word.breakBefore || before.space || !samePlace(word, before)) return false;
  if (word.joinsPrevious !== undefined) return word.joinsPrevious;
  const gap = word.turn === 'up' ? before.top - word.bottom : word.turn === 'down' ? word.top - before.bottom : word.left - before.right;
  return Math.abs(gap) <= CLOSE * Math.max(word.size, before.size);
}

/** The word on the line, and at the size, of the text beside it. */
function levelled(word: Word, beside: Word): Word {
  const { size } = beside;
  return word.turn ? { ...word, size, left: beside.left, right: beside.right } : { ...word, size, top: beside.top, bottom: beside.bottom };
}

function above(text: string): string {
  const characters = [...text];
  return characters
    .map((character, index) => {
      if (/\d/.test(character)) return SMALL.sup[Number(character)]!;
      if (character === '\u2013') return /\d/.test(characters[index - 1] ?? '') && /\d/.test(characters[index + 1] ?? '') ? character : MINUS_ABOVE;
      if (character === '-' || character === '\u2212') return MINUS_ABOVE;
      return character === '+' ? PLUS_ABOVE : character === 'n' ? N_ABOVE : character;
    })
    .join('');
}

const below = (text: string): string => text.replace(/\d/g, (digit) => SMALL.sub[Number(digit)]!);

/** Whether every word of a group is raised (or lowered) enough to be one, and what it holds has small characters. */
function readsAsPower(group: readonly Word[], before: Word | undefined, beforeThat: Word | undefined, after: Word | undefined): boolean {
  const written = (shift: Word['shift']): string => group.filter((word) => word.shift === shift).map((word) => word.text).join('');
  const raised = written('sup');
  const lowered = written('sub');
  if (raised && (!/^[0-9n+\-\u2212\u2013,. ]+$/.test(raised) || !/[0-9n]/.test(raised) || /^[.,]/.test(raised))) return false;
  if (raised && /^[0-9, ]+$/.test(lowered)) return true;
  if (follows(after, group.at(-1)) && /^\d/.test(after!.text)) return true;
  if (!follows(group[0], before)) return false;
  // The lower half of a fraction whose upper half was written small.
  const fraction = /^[/\u2044]$/.test(before!.text) && SMALL_ABOVE.has([...(beforeThat?.text ?? '')].at(-1) ?? '');
  return raised !== '' || /\d$/.test(before!.text) || fraction;
}

/** The words with their superscripts and subscripts on the line of the text beside them, in small characters where those read right. */
export function levelScripts(words: readonly Word[], baseline?: (word: Word) => number): Word[] {
  const out = [...words];
  for (let from = 0, to = 0; from < words.length; from = to) {
    to = from + 1;
    if (!words[from]!.shift) continue;
    while (words[to]?.shift && !words[to]!.breakBefore && samePlace(words[from]!, words[to]!)) {
      if (words[to]!.joinsPrevious === undefined && words[to - 1]!.space) break;
      to++;
    }
    const group = words.slice(from, to);
    const before = words[from]!.breakBefore ? undefined : out[from - 1];
    const after = words[to]?.breakBefore ? undefined : words[to];
    const besides = follows(group[0], before) || !follows(after, group.at(-1)) ? [before, after] : [after, before];

    let shifted = true;
    const placed = group.map((word) => {
      const rise = (beside: Word): number => (height(word, baseline) - height(beside, baseline)) * (word.shift === 'sup' ? 1 : -1);
      const beside = besides.find((other) => other && samePlace(word, other) && rise(other) > -other.size / 20 && rise(other) < other.size / 2);
      if (!beside || rise(beside) < word.size / 10) shifted = false;
      return beside ? levelled(word, beside) : word;
    });
    const small = shifted && readsAsPower(group, before, out[from - 2], after);
    const digitsBelow = group.every((word) => word.shift === 'sup' || /^[0-9, ]*$/.test(word.text));
    placed.forEach((word, index) => {
      const text = !small ? word.text : word.shift === 'sup' ? above(word.text) : digitsBelow ? below(word.text) : word.text;
      out[from + index] = { ...word, text };
    });
  }
  return out;
}
