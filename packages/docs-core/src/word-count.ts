/**
 * How long a text is, counted the same way on the page and on the server.
 *
 * `countWords` is the length a writer goes by. Text is taken a stretch at a time, a stretch being what stands between
 * two spaces or line breaks. A stretch with a Chinese or Japanese character in it (Han, hiragana, katakana) is counted
 * by the character: each of those characters is one, each punctuation mark is one, and each Western word or number
 * in it is one (`don't`, `3.5` and `re-use` are one word each). Any other stretch is one word when it has a letter or
 * a digit, and an em dash parts two words. So 「他说：“好。”」 is 7 and "He said: “fine.”" is 3. Nothing here asks
 * the system how to split Chinese or Japanese, so two computers give the same number. `countLength` gives with it how
 * many of those words are punctuation marks counted by themselves, for a reader who goes by the characters alone: what
 * a printer calls the length of a Chinese text leaves the marks out.
 *
 * `countSegmentedWords` is the count the More menu has always shown: the same for text without those scripts, and for
 * them the words the system's word segmenter finds, which differ from one system to the next.
 *
 * `countCharacters` counts what a reader sees as one character (an emoji with its modifiers is one); line breaks are
 * not characters.
 *
 * `tabText` is a tab as it reads, for counting: a proposed insertion is not in the text yet, a block drawn as a
 * picture (a diagram, a formula, a table drawn from CSV) has no words of its own, nor has a formula in the text, and
 * a chip counts as the words it shows. docs-editor reads the open tab the same way from the editor's own document
 * (topbar/word-count.ts); a test holds the two to the same numbers.
 *
 * `tabHeadings` is a tab by its headings: each one with the length of what stands from it to the next, so a page can
 * show how long a section is. The page counts the open tab the same way, and the two lists name the same headings.
 */
import { type ChipLookup, type DateStyle, chipText, isChipKind } from './chip-text.ts';
import { headingLevel } from './contents.ts';
import { liveKind } from './drawn-code.ts';
import { drawsAsFormula } from './inline-math.ts';
import { type Block, type Char, type DocState, type Inline, isAtom, isBreak, isFormulaMarks, isText, sameProposal } from './model.ts';

const NO_SPACES = String.raw`\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}`;
const HAS_NO_SPACE_SCRIPT = new RegExp(`[${NO_SPACES}]`, 'u');
/** A run in those scripts, with what continues a word there: combining marks, the long vowel and repeat signs. */
const NO_SPACE_RUN = new RegExp(String.raw`([${NO_SPACES}][${NO_SPACES}\p{M}ー々〆]*)`, 'u');
const HAS_LETTER = /[\p{L}\p{N}]/u;
const BETWEEN_WORDS = /[\s—]+/u;
/** Zero-width characters: a zero-width space parts two words, and none of them is a character one sees. */
const ZERO_WIDTH = /[\u200B\u2060\uFEFF]/gu;
const LINE_BREAKS = /\n+/;

type Granularity = 'word' | 'grapheme';
const segmenters = new Map<Granularity, Intl.Segmenter | null>();
function segmenter(granularity: Granularity): Intl.Segmenter | null {
  if (!segmenters.has(granularity)) segmenters.set(granularity, typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity }) : null);
  return segmenters.get(granularity) ?? null;
}

/** Words in a run of a script written without spaces: the segmenter's, else one per letter. */
function wordsWithoutSpaces(run: string): number {
  const words = segmenter('word');
  if (!words) return [...run].filter(ch => HAS_LETTER.test(ch)).length;
  let count = 0;
  for (const part of words.segment(run)) if (part.isWordLike || HAS_LETTER.test(part.segment)) count++;
  return count;
}

const spaced = (text: string): string => text.replace(/\u200B/gu, ' ').replace(ZERO_WIDTH, '');

/** The More menu's words: Chinese, Japanese, Thai and the other scripts written without spaces split by the system. */
export function countSegmentedWords(text: string): number {
  let count = 0;
  for (const piece of spaced(text).split(BETWEEN_WORDS)) {
    if (!HAS_NO_SPACE_SCRIPT.test(piece)) {
      if (HAS_LETTER.test(piece)) count++;
      continue;
    }
    // Split keeps the runs at the odd places, so Latin written up against such a run ("Q3" before Han) is a word of its own.
    piece.split(NO_SPACE_RUN).forEach((part, index) => {
      if (index % 2) count += wordsWithoutSpaces(part);
      else if (HAS_LETTER.test(part)) count++;
    });
  }
  return count;
}

/** A character counted by itself: Han, hiragana, katakana, and the long vowel sign between them. */
const BY_ITSELF = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ー]/u;
/** A punctuation mark, or a sign from the blocks of Chinese and Japanese punctuation and full-width forms (～, ￥). */
const isMark = (ch: string): boolean => /\p{P}/u.test(ch) || (/[\u3001-\u303F\uFF01-\uFFEF]/u.test(ch) && !/[\p{L}\p{N}\p{M}]/u.test(ch));
/** A letter or digit of a Western word: one not counted by itself. */
const inWord = (ch: string | undefined): boolean => ch !== undefined && HAS_LETTER.test(ch) && !BY_ITSELF.test(ch);

/** A text's length: its words, and how many of them are punctuation marks counted by themselves. */
export interface TextLength {
  words: number;
  /** Of `words`, the punctuation marks that count as one each: those in a stretch with Chinese or Japanese in it. */
  punctuation: number;
}

/** A stretch with Chinese or Japanese in it, by the character. */
function byCharacter(stretch: string, length: TextLength): void {
  const chars = [...stretch];
  let run = '';
  const endRun = () => {
    if (run) length.words += countSegmentedWords(run);
    run = '';
  };
  chars.forEach((ch, index) => {
    // A mark inside a Western word (don't, 3.5) is part of the word.
    const mark = !BY_ITSELF.test(ch) && isMark(ch) && !(inWord(chars[index - 1]) && inWord(chars[index + 1]));
    if (!mark && !BY_ITSELF.test(ch)) run += ch;
    else {
      endRun();
      length.words++;
      if (mark) length.punctuation++;
    }
  });
  endRun();
}

/** The length a writer goes by, with the punctuation marks in it that count by themselves (see the top). */
export function countLength(text: string): TextLength {
  const length: TextLength = { words: 0, punctuation: 0 };
  for (const stretch of spaced(text).split(/\s+/u)) {
    if (!stretch) continue;
    if (BY_ITSELF.test(stretch)) byCharacter(stretch, length);
    else length.words += countSegmentedWords(stretch);
  }
  return length;
}

/** The length a writer goes by: Chinese and Japanese by the character, everything else by the word (see the top). */
export const countWords = (text: string): number => countLength(text).words;

export function countCharacters(text: string): number {
  const graphemes = segmenter('grapheme');
  let count = 0;
  for (const line of text.replace(ZERO_WIDTH, '').split(LINE_BREAKS)) {
    if (!graphemes) count += [...line].length;
    else for (const _ of graphemes.segment(line)) count++;
  }
  return count;
}

/**
 * What a date chip counts as in `countWords`: one word. The words it shows depend on who looks and when ("Mar 4",
 * "3月4日", with the year once it is last year's), and a count that a page and a server both give cannot.
 */
export const DATE_AS_WORD = '1';

/** What a tab's chips show: the doc's names, and the dates as the asking page writes them. */
export interface ChipReading {
  lookup: ChipLookup;
  dates?: DateStyle;
}

/** The formula characters of a text block that the page draws, and so shows no words for. */
function drawnFormulaChars(inline: readonly Inline[]): Set<Char> {
  interface Piece {
    chars: Char[];
    from: number;
  }
  const drawn = new Set<Char>();
  let group: Piece[] = [];
  const close = () => {
    const [first, second] = group;
    if (!first) return;
    const a = first.chars[0]!.suggest;
    const b = second?.chars[0]!.suggest;
    // One suggestion strikes a formula and puts another in its place: each is drawn.
    const replaces = group.length === 2 && !!a && !!b && a.id === b.id && new Set([a.op, b.op]).size === 2 && [a.op, b.op].every(op => op === 'ins' || op === 'del');
    if (group.length === 1 || replaces) {
      for (const piece of group) if (drawsAsFormula(piece.chars.map(each => each.ch).join(''))) for (const each of piece.chars) drawn.add(each);
    }
    group = [];
  };
  inline.forEach((item, index) => {
    if (isAtom(item) || !isFormulaMarks(item.marks)) return close();
    const last = group.at(-1);
    if (last && last.from + last.chars.length === index && sameProposal(last.chars[0]!.suggest, item.suggest)) last.chars.push(item);
    else {
      if (last && last.from + last.chars.length !== index) close();
      group.push({ chars: [item], from: index });
    }
  });
  close();
  return drawn;
}

/**
 * A tab as it reads, one line per text block. `chips.dates` writes a date chip as that viewer reads it; without it a
 * date chip reads as {@link DATE_AS_WORD}.
 */
export function tabText(doc: DocState, chips: ChipReading): string {
  return blocksText(doc.blocks, chips);
}

function blocksText(blocks: readonly Block[], chips: ChipReading): string {
  let text = '';
  const read = (blocks: readonly Block[]): void => {
    for (const block of blocks) {
      if (block.suggest?.op === 'ins' && !isBreak(block)) continue;
      if (!isText(block)) {
        if (block.children) read(block.children);
        else text += '\n';
        continue;
      }
      text += '\n';
      if (block.type === 'codeBlock' && liveKind(block.attrs?.language) !== null) continue;
      const inline = block.inline ?? [];
      const formulas = drawnFormulaChars(inline);
      for (const item of inline) {
        if (item.suggest?.op === 'ins') continue;
        if (!isAtom(item)) {
          if (!formulas.has(item)) text += item.ch;
          continue;
        }
        const words = !isChipKind(item.atom) ? null : item.atom === 'date' && !chips.dates ? (chipText('date', item.attrs ?? {}, chips.lookup) === null ? null : DATE_AS_WORD) : chipText(item.atom, item.attrs ?? {}, chips.lookup, chips.dates);
        text += words ?? '\n';
      }
    }
  };
  read(blocks);
  return text;
}

/** A tab's length in `countWords`, a date chip one word. */
export const tabWords = (doc: DocState, lookup: ChipLookup): number => countWords(tabText(doc, { lookup }));

/** The same with the punctuation marks in it. */
export const tabLength = (doc: DocState, lookup: ChipLookup): TextLength => countLength(tabText(doc, { lookup }));

/** The most headings a tab's list names: a tab with more has the rest of its text under the last one named. */
export const TAB_HEADINGS_MAX = 500;
/** The most characters of a heading's words its line in the list carries. */
export const HEADING_TEXT_MAX = 120;

/** A heading of a tab, and the length of the tab from it to the next heading. */
export interface HeadingLength extends TextLength {
  /** The heading block's id. */
  id: string;
  /** 1 to 6. */
  level: number;
  /** Its words, spaces and line breaks as one space each, at most `HEADING_TEXT_MAX` characters. */
  text: string;
}

/** A heading's words as a list names them, from its characters. */
export function headingText(characters: string): string {
  return characters.replace(/\s+/gu, ' ').trim().slice(0, HEADING_TEXT_MAX).trim();
}

/** What a block reads as a heading of its tab; null for any other block, and for a heading with no words. */
function headingOf(block: Block): Pick<HeadingLength, 'id' | 'level' | 'text'> | null {
  const level = headingLevel(block);
  if (!level || (block.suggest?.op === 'ins' && !isBreak(block))) return null;
  const text = headingText((block.inline ?? []).map(item => (isAtom(item) || item.suggest?.op === 'ins' ? '' : item.ch)).join(''));
  return text ? { id: block.id, level, text } : null;
}

/**
 * A tab's headings in order, each with the length of the tab from it to the next one, its own words included. Only a
 * heading that is a block of the tab itself is one: a heading inside a table, a quote or a list belongs to the text
 * around it. The levels are not nested here, so what stands under a heading with its deeper headings is the sum of
 * the lines down to the next one as shallow. What stands before the first heading is in no line: it is the rest of
 * the tab's length.
 */
export function tabHeadings(doc: DocState, lookup: ChipLookup): HeadingLength[] {
  const found: { heading: Pick<HeadingLength, 'id' | 'level' | 'text'>; read: string }[] = [];
  for (const block of doc.blocks) {
    const heading = found.length < TAB_HEADINGS_MAX ? headingOf(block) : null;
    if (heading) found.push({ heading, read: '' });
    const under = found.at(-1);
    if (under) under.read += blocksText([block], { lookup });
  }
  return found.map(({ heading, read }) => ({ ...heading, ...countLength(read) }));
}
