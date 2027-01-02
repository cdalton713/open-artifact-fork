/** What two versions are compared by: the words of a text, and the longest run two lists share. */
import { type Inline, isAtom } from '@openartifactsai/docs-core';

/** A word, a run of spaces, another character or an atom: what text is compared by. */
export interface Token {
  key: string;
  from: number;
  to: number;
}

export const isSpace = (item: Inline) => !isAtom(item) && /^\s$/u.test(item.ch);
/** The scripts that leave no space between words. */
const RUN_ON = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}`;
/** The marks that lengthen or voice kana, which belong to no script. */
const KANA_MARKS = String.raw`\u30fc\uff70\u309b\u309c\uff9e\uff9f`;
/** A letter of those scripts. */
export const UNSPACED = new RegExp(`[${RUN_ON}]`, 'u');

const PICTURE = String.raw`\p{Extended_Pictographic}[\p{Emoji_Modifier}\p{M}]*`;
const LETTER = String.raw`(?:(?![${RUN_ON}])[\p{L}\p{N}_]\p{M}*)`;
/**
 * The parts of text without spaces, the first that fits: an emoji however many characters make it, one letter of a
 * script written without spaces, a percentage, a word with the points, colons and apostrophes inside it ("3.5",
 * "1,000", "10:30", "don't", "example.com"), and any other character by itself.
 */
const PART = new RegExp(
  [
    String.raw`\p{Regional_Indicator}\p{Regional_Indicator}`,
    String.raw`${PICTURE}(?:\u200d${PICTURE})*`,
    String.raw`[${RUN_ON}]\p{M}*`,
    String.raw`\p{N}+(?:[,.:]\p{N}+)*%`,
    String.raw`${LETTER}+(?:[,.:'\u2019]${LETTER}+)*`,
    String.raw`[^]\p{M}*`,
  ].join('|'),
  'gu',
);
/** Letters written without spaces, told into words together. */
const RUNS_ON = new RegExp(String.raw`^(?:(?!\p{M})[${RUN_ON}${KANA_MARKS}]\p{M}*)+$`, 'u');
/** Marks of kana another word starts with: they end the kana before it. */
const LEADING_MARKS = new RegExp(String.raw`^(?:[${KANA_MARKS}]\p{M}*)+(?=.)`, 'u');
/** Text without a space longer than this is no words: it is compared in pieces this long. */
export const LONGEST = 4096;
const PIECE = 256;

let segmenter: Intl.Segmenter | null | undefined;

/** Tells the words of `UNSPACED` text apart; `null` where the browser can't. */
export const wordSegmenter = (): Intl.Segmenter | null => (segmenter ??= typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('und', { granularity: 'word' }) : null);

/** The words of text without spaces in it. */
function wordsIn(text: string): string[] {
  const words: string[] = [];
  if (text.length > LONGEST) {
    let piece = '';
    for (const ch of text) {
      piece += ch;
      if (piece.length < PIECE) continue;
      words.push(piece);
      piece = '';
    }
    return piece ? [...words, piece] : words;
  }
  const parts: string[] = text.match(PART) ?? [];
  const telling = UNSPACED.test(text) ? wordSegmenter() : null;
  if (!telling) return parts;
  let run = '';
  const endRun = () => {
    for (const { segment } of telling.segment(run)) words.push(segment);
    run = '';
  };
  for (const part of parts) {
    if (RUNS_ON.test(part)) {
      run += part;
      continue;
    }
    const marks = run ? (LEADING_MARKS.exec(part)?.[0] ?? '') : '';
    run += marks;
    endRun();
    words.push(part.slice(marks.length));
  }
  endRun();
  return words;
}

export function tokensOf(items: readonly Inline[]): Token[] {
  const tokens: Token[] = [];
  for (let at = 0; at < items.length; ) {
    const item = items[at]!;
    if (isAtom(item)) {
      tokens.push({ key: `a${item.atom}${JSON.stringify(item.attrs ?? {})}`, from: at, to: ++at });
      continue;
    }
    const spaces = isSpace(item);
    let text = '';
    for (let end = at, next: Inline | undefined = item; next && !isAtom(next) && isSpace(next) === spaces; next = items[++end]) text += next.ch;
    for (const word of spaces ? [text] : wordsIn(text)) {
      const from = at;
      at += Array.from(word).length;
      tokens.push({ key: `w${word}`, from, to: at });
    }
  }
  return tokens;
}

/** Character comparisons larger than this are shown as the whole text replaced. */
const MAX_CELLS = 400_000;

export type DiffStep = { op: 'same'; a: number; b: number } | { op: 'del'; a: number } | { op: 'ins'; b: number };

/** The steps from `a` to `b` keeping their longest common subsequence; deletions come before insertions at a change. */
export function diffSequences(a: readonly string[], b: readonly string[]): DiffStep[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const steps: DiffStep[] = [];
  for (let k = 0; k < head; k++) steps.push({ op: 'same', a: k, b: k });
  const midA = a.length - head - tail;
  const midB = b.length - head - tail;
  if (midA * midB > MAX_CELLS) {
    for (let k = 0; k < midA; k++) steps.push({ op: 'del', a: head + k });
    for (let k = 0; k < midB; k++) steps.push({ op: 'ins', b: head + k });
  } else {
    // lengths[x][y]: the common subsequence of a[head + x…] and b[head + y…].
    const width = midB + 1;
    const lengths = new Uint32Array((midA + 1) * width);
    for (let x = midA - 1; x >= 0; x--)
      for (let y = midB - 1; y >= 0; y--)
        lengths[x * width + y] = a[head + x] === b[head + y] ? lengths[(x + 1) * width + y + 1]! + 1 : Math.max(lengths[(x + 1) * width + y]!, lengths[x * width + y + 1]!);
    let x = 0;
    let y = 0;
    const pendingIns: DiffStep[] = [];
    const flush = () => steps.push(...pendingIns.splice(0));
    while (x < midA || y < midB) {
      if (x < midA && y < midB && a[head + x] === b[head + y]) {
        flush();
        steps.push({ op: 'same', a: head + x++, b: head + y++ });
      } else if (y < midB && (x === midA || lengths[x * width + y + 1]! >= lengths[(x + 1) * width + y]!)) {
        pendingIns.push({ op: 'ins', b: head + y++ });
      } else {
        steps.push({ op: 'del', a: head + x++ });
      }
    }
    flush();
  }
  for (let k = 0; k < tail; k++) steps.push({ op: 'same', a: a.length - tail + k, b: b.length - tail + k });
  return steps;
}
