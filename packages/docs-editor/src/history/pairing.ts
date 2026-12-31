/**
 * Which dropped block became which added one, for blocks no id ties together: a block written whole gets a new id, and
 * still reads as the old one when it says much the same.
 */
import { type Block, isAtom, isText, noteKeyOf } from '@openartifactsai/docs-core';
import { LONGEST, UNSPACED, diffSequences, tokensOf, wordSegmenter } from './tokens.ts';

/** Kinds of block that are compared inside. Tables stay whole: a row or a column of new cells has no place in the old grid. */
const PAIRED = new Set(['paragraph', 'codeBlock', 'list', 'listItem', 'blockquote', 'figure', 'embed', 'horizontalRule']);
/** Less than this in common (0 to 1) is two different blocks. */
const SOMEWHAT_ALIKE = 0.2;
/** Text made code, or code made text, has to say nearly the same. */
const NEARLY_ALIKE = 0.7;
/** More of the words changed than this: the text was written anew. */
const REWRITTEN = 0.6;
/** A text of fewer words than this is never written anew: its changed words are shown. */
const FEW_WORDS = 5;
/** More combinations than this are not weighed. */
const MAX_PAIRS = 40_000;

const KANA = /^[\p{Script=Hiragana}\u30fc]+$/u;
/** What makes a token one that says something: a letter, a number or an emoji. */
const SAYS = /\p{L}|\p{N}|\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const NUMBER = /^\p{N}+(?:[.,]\p{N}*)*$/u;

/** Things counted, in any order. */
interface Bag {
  size: number;
  times: ReadonlyMap<string, number>;
}

/** What a block says, as its words are weighed against another's. */
interface Gist {
  /** Words as they stand between spaces, with the marks around them. */
  words: Bag;
  /** Words and atoms, in one case. */
  said: Bag;
  /** The same without the kana that only join words together (kept when there is nothing else). */
  matter: Bag;
  first: string | undefined;
  last: string | undefined;
  /** Atoms only. */
  wordless: boolean;
  /** Every token but the spaces, full stops and all. */
  tokens: Bag;
}

function bagOf(items: readonly string[]): Bag {
  const times = new Map<string, number>();
  for (const item of items) times.set(item, (times.get(item) ?? 0) + 1);
  return { size: items.length, times };
}

function shared(a: Bag, b: Bag): number {
  let count = 0;
  for (const [item, times] of a.times) count += Math.min(times, b.times.get(item) ?? 0);
  return count;
}

const textsIn = (block: Block): Block[] => (isText(block) ? [block] : (block.children ?? []).flatMap(textsIn));

/** The words between spaces; where a script leaves none, its words: the marks after each, kana in a row, and a number's counter go with them. */
function spacedWords(text: string): string[] {
  return (text.match(/\S+/g) ?? []).flatMap(chunk => {
    const segmenter = chunk.length <= LONGEST && UNSPACED.test(chunk) ? wordSegmenter() : null;
    if (!segmenter) return [chunk];
    const words: string[] = [];
    let open = '';
    let last: { unspaced: boolean; kana: boolean; number: boolean } | null = null;
    for (const { segment, isWordLike } of segmenter.segment(chunk)) {
      const unspaced = UNSPACED.test(segment);
      const kana = unspaced && KANA.test(segment);
      const counter = unspaced && last?.number && /^.\p{M}*$/su.test(segment);
      if (isWordLike && last && (unspaced || last.unspaced) && !(kana && last.kana) && !counter) {
        words.push(open);
        open = '';
      }
      open += segment;
      if (isWordLike) last = { unspaced, kana, number: NUMBER.test(segment) };
      else if (last) last = { unspaced: last.unspaced, kana: false, number: false };
    }
    return [...words, open];
  });
}

function gistOf(block: Block): Gist {
  const words: string[] = [];
  const said: Array<{ word: string; kana: boolean }> = [];
  const tokens: string[] = [];
  for (const { inline = [] } of textsIn(block)) {
    let joined = false;
    let text = '';
    for (const item of inline) text += isAtom(item) ? ' ' : item.ch;
    words.push(...spacedWords(text), ...inline.flatMap(item => (isAtom(item) ? [`atom ${item.atom}`] : [])));
    for (const { key, from } of tokensOf(inline)) {
      const item = inline[from]!;
      if (isAtom(item)) {
        tokens.push(key);
        if (item.atom !== 'hardBreak') said.push({ word: key, kana: false });
        joined = false;
        continue;
      }
      const word = key.slice(1);
      const kana = KANA.test(word);
      if (kana && joined) {
        tokens[tokens.length - 1] += word;
        said[said.length - 1]!.word += word;
      } else if (/\S/.test(word)) {
        tokens.push(key);
        if (SAYS.test(word)) said.push({ word: `w${word.toLowerCase()}`, kana });
      }
      joined = kana;
    }
  }
  const telling = said.filter(({ kana }) => !kana);
  const matter = telling.length ? telling : said;
  return {
    words: bagOf(words),
    said: bagOf(said.map(({ word }) => word)),
    matter: bagOf(matter.map(({ word }) => word)),
    first: said[0]?.word,
    last: matter[matter.length - 1]?.word,
    wordless: said.length > 0 && said.every(({ word }) => word.startsWith('a')),
    tokens: bagOf(tokens),
  };
}

/** 0 (nothing in common) to 1. */
const alike = (a: Bag, b: Bag): number => (a.size + b.size ? (2 * shared(a, b)) / (a.size + b.size) : 1);

/** Whether a text was written anew, by its words (the spaces left out): how many it had, has, and kept. */
export function writtenAnew(before: number, after: number, kept: number): boolean {
  if (before < FEW_WORDS || after < FEW_WORDS || kept === before || kept === after) return false;
  return (before + after - 2 * kept) / (before + after) > REWRITTEN;
}

/** Whether two lines have what they are about in common, not only the words any line has. */
function sameMatter(old: Gist, fresh: Gist): boolean {
  if (old.wordless && fresh.wordless) return true;
  const count = shared(old.said, fresh.said);
  if (count === old.said.size || count === fresh.said.size) return true;
  if (old.said.size + fresh.said.size <= 6 && (old.first === fresh.first || old.last === fresh.last)) return true;
  if (writtenAnew(old.tokens.size, fresh.tokens.size, shared(old.tokens, fresh.tokens))) return false;
  const matter = shared(old.matter, fresh.matter);
  return matter >= 2 || 4 * matter >= old.matter.size + fresh.matter.size;
}

/** One paragraph, alone or as all there is in a list item. */
const isLine = (block: Block): boolean => block.type === 'paragraph' || (block.type === 'listItem' && block.children?.length === 1 && block.children[0]!.type === 'paragraph');

/** Blocks of one kind that can be compared inside; a footnote's text only with another's, a chart only with itself. */
function sameKind(old: Block, fresh: Block): boolean {
  if (old.type !== fresh.type || !PAIRED.has(old.type)) return false;
  if (old.type === 'embed') return old.attrs?.ref === fresh.attrs?.ref;
  return (noteKeyOf(old) === null) === (noteKeyOf(fresh) === null);
}

const becameCode = (old: Block, fresh: Block): boolean =>
  (old.type === 'codeBlock' && fresh.type === 'paragraph') || (old.type === 'paragraph' && fresh.type === 'codeBlock' && (old.inline ?? []).every(item => !isAtom(item) || item.atom === 'hardBreak'));

/** How well `fresh` continues `old`: 0 not at all, up to 101 word for word. */
function likeness(old: Block, fresh: Block, gist: (block: Block) => Gist): number {
  const same = sameKind(old, fresh);
  if (!same && !becameCode(old, fresh)) return 0;
  const [a, b] = [gist(old), gist(fresh)];
  const common = alike(a.words, b.words);
  if (common < (same ? SOMEWHAT_ALIKE : NEARLY_ALIKE)) return 0;
  if (same && isLine(old) && isLine(fresh) && !sameMatter(a, b)) return 0;
  return 1 + Math.round(common * 100);
}

/** The pairs, in the order of both lists, with the greatest sum of `weights` (row by row; 0 can't be paired). */
function bestPairs(rows: number, columns: number, weights: Uint8Array): Array<[number, number]> {
  const width = columns + 1;
  const best = new Uint32Array((rows + 1) * width);
  for (let x = rows - 1; x >= 0; x--)
    for (let y = columns - 1; y >= 0; y--) {
      const weight = weights[x * columns + y]!;
      best[x * width + y] = Math.max(best[(x + 1) * width + y]!, best[x * width + y + 1]!, weight && weight + best[(x + 1) * width + y + 1]!);
    }
  const pairs: Array<[number, number]> = [];
  for (let x = 0, y = 0; x < rows && y < columns; ) {
    const weight = weights[x * columns + y]!;
    if (weight && best[x * width + y] === weight + best[(x + 1) * width + y + 1]!) pairs.push([x++, y++]);
    else if (best[(x + 1) * width + y]! >= best[x * width + y + 1]!) x++;
    else y++;
  }
  return pairs;
}

/** What a block says and how it looks, without its ids. */
const contentOf = (block: Block): unknown[] => [
  block.type,
  block.attrs ?? {},
  (block.inline ?? []).map(item => (isAtom(item) ? [item.atom, item.attrs ?? {}, item.marks ?? {}] : [item.ch, item.marks ?? {}])),
  (block.children ?? []).map(contentOf),
];

/**
 * The pairs of a dropped and an added block that are one block written again, as places in the two lists, in order.
 * `known` holds the ids both versions have: such a block is itself, wherever it went, and pairs with no other. Blocks
 * that read the same pair first; between them, one dropped and one added of a kind are always one, and of several
 * those that say the same.
 */
export function pairBlocks(gone: readonly Block[], added: readonly Block[], known: ReadonlySet<string>): Array<[number, number]> {
  const free = (blocks: readonly Block[]) => blocks.flatMap((block, at) => (known.has(block.id) ? [] : [at]));
  const olds = free(gone);
  const freshes = free(added);
  if (!olds.length || !freshes.length) return [];
  const gists = new Map<Block, Gist>();
  const gist = (block: Block): Gist => {
    const found = gists.get(block) ?? gistOf(block);
    gists.set(block, found);
    return found;
  };
  const pairs: Array<[number, number]> = [];
  const between = (a: readonly number[], b: readonly number[]): void => {
    if (!a.length || !b.length) return;
    if (a.length === 1 && b.length === 1 && sameKind(gone[a[0]!]!, added[b[0]!]!)) {
      pairs.push([a[0]!, b[0]!]);
      return;
    }
    if (a.length * b.length > MAX_PAIRS) {
      if (a.length === b.length && a.every((at, index) => sameKind(gone[at]!, added[b[index]!]!))) a.forEach((at, index) => pairs.push([at, b[index]!]));
      return;
    }
    const weights = Uint8Array.from({ length: a.length * b.length }, (_, cell) => likeness(gone[a[Math.floor(cell / b.length)]!]!, added[b[cell % b.length]!]!, gist));
    for (const [x, y] of bestPairs(a.length, b.length, weights)) pairs.push([a[x]!, b[y]!]);
  };
  const keys = (blocks: readonly Block[], places: readonly number[]) => places.map(at => JSON.stringify(contentOf(blocks[at]!)));
  let x = 0;
  let y = 0;
  for (const step of diffSequences(keys(gone, olds), keys(added, freshes))) {
    if (step.op !== 'same') continue;
    between(olds.slice(x, step.a), freshes.slice(y, step.b));
    pairs.push([olds[step.a]!, freshes[step.b]!]);
    x = step.a + 1;
    y = step.b + 1;
  }
  between(olds.slice(x), freshes.slice(y));
  return pairs;
}
