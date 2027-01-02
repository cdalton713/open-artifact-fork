import type { Run } from '@openartifactsai/slides-core';

/**
 * Digits a `<sup>` raises, written as superscript characters where only plain text travels: a raised 5 after 10 must
 * not read as 105.
 */

const PLAIN = '0123456789+-\u2212\u2013';
const RAISED = '\u2070\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079\u207a\u207b\u207b\u207b';

/** Digits and signs as superscript characters, one for one; everything else as it is. */
export function raiseDigits(text: string): string {
  let out = '';
  for (const char of text) {
    const at = PLAIN.indexOf(char);
    out += at < 0 ? char : RAISED[at];
  }
  return out;
}

const isDigit = (char: string | undefined): boolean => char !== undefined && char >= '0' && char <= '9';
const isSign = (char: string | undefined): boolean => char !== undefined && char !== '' && PLAIN.indexOf(char) >= 10;

/** A number with at most one sign before it, then only digits, blanks and the characters of `tail`. */
export function isRaisedNumber(text: string, tail: string): boolean {
  const from = isSign(text[0]) ? 1 : 0;
  return isDigit(text[from]) && [...text.slice(from + 1)].every((char) => isDigit(char) || char.trim() === '' || tail.includes(char));
}

/** How many superscript digits `text` holds. */
export const raisedCount = (text: string): number => [...text].filter((char) => RAISED.indexOf(char) >= 0 && RAISED.indexOf(char) < 10).length;

/** Whether pasted `words` in a `<sup>` are a number raised over the character before them, not a bracketed or signed one. */
export const isRaisedOver = (before: string, words: string): boolean =>
  before.trim() !== '' && !'+-\u2212\u2013(['.includes(before) && isRaisedNumber(words, '.,)*+-\u2212\u2013');

function withRaisedNumbers(runs: readonly Run[], raises: (before: string, words: string) => boolean): Run[] {
  const out: Run[] = [];
  for (let i = 0; i < runs.length; ) {
    const raised = runs[i]!.marks?.sup === true;
    const end = runs.findIndex((run, at) => at > i && (run.marks?.sup === true) !== raised);
    const stretch = runs.slice(i, end < 0 ? runs.length : end);
    if (raised && raises(out.at(-1)?.text.at(-1) ?? '', flat(stretch))) {
      out.push(...stretch.map(({ text, marks: { sup: _sup, ...marks } = {} }) => ({ text: raiseDigits(text), ...(Object.keys(marks).length > 0 && { marks }) })));
    } else out.push(...stretch);
    i += stretch.length;
  }
  return out;
}

const flat = (runs: readonly Run[]): string => runs.map((run) => run.text).join('');

/** `runs` to leave the deck: the raised numbers after a digit in superscript characters (`m2` stays). */
export const runsForCopy = (runs: readonly Run[]): Run[] =>
  withRaisedNumbers(runs, (before, words) => isDigit(before) && isRaisedNumber(words, '.,)*-\u2013'));

/** The words of pasted runs as plain text, with every raised number as superscript characters. */
export const pastedWords = (runs: readonly Run[]): string => flat(withRaisedNumbers(runs, isRaisedOver));
