/**
 * How many words and characters the open tab holds, and how many of them are selected, as the More menu tells it.
 *
 * Counted as the page reads: a proposed insertion is not in the text yet, a block drawn as a picture (a diagram, a
 * formula, a table drawn from CSV) has no words of its own, nor has a formula in the text, and a chip counts as the words it shows.
 * The counting itself is docs-core's (word-count.ts), which the server uses for the tabs that are not open: `words` is
 * the length a writer goes by (Chinese and Japanese by the character), the same number on every computer;
 * `segmented` and `characters` are the menu's first two lines, as this reader's system splits and writes the text. Pure.
 */
import { DATE_AS_WORD, type HeadingLength, TAB_HEADINGS_MAX, countCharacters, countLength, countSegmentedWords, headingText } from '@openartifactsai/docs-core';
import type { Node as PMNode } from 'prosemirror-model';
import type { EditorState } from 'prosemirror-state';
import { uiFormat, uiLocale } from '@openartifactsai/ui/language';
import { liveKind } from '../code/languages.ts';
import { formulasInBlock } from '../formula/formulas.ts';
import { isBreakNode, schema } from '../editor/schema.ts';

export interface TextCount {
  /** docs-core's `countWords`, a date chip one word: what the doc tells a page that shows it, and the whole doc's count. */
  words: number;
  /** Of `words`, the punctuation marks counted one each. */
  punctuation: number;
  /** The menu's words: scripts written without spaces split by this system's word segmenter. */
  segmented: number;
  characters: number;
}

export interface TabCount {
  tab: TextCount;
  /** What the selection holds; null when nothing is selected. */
  selected: TextCount | null;
}

/** The words a chip shows, or null for an inline node with none (a picture). */
export type ChipText = (node: PMNode) => string | null;

interface Span {
  from: number;
  to: number;
}

/** `shown` is the text as this reader sees it; `steady` the same with each date chip as one word. */
const textCount = (shown: string, steady: string): TextCount => ({ ...countLength(steady), segmented: countSegmentedWords(shown), characters: countCharacters(shown) });

/** A piece of the tab as it reads: text at a place, a chip's words (taken whole), or a break between lines. */
type Piece = { kind: 'text'; text: string; at: number } | { kind: 'chip'; text: string; steady: string; at: number; size: number } | { kind: 'break'; at: number };

const proposed = (node: PMNode): boolean => (node.attrs.suggestOp === 'ins' && !isBreakNode(node)) || node.marks.some(mark => mark.type === schema.marks.suggestIns);
const drawn = (node: PMNode): boolean => node.type === schema.nodes.codeBlock && liveKind(node.attrs.language as string | null) !== null;
const overlaps = (spans: readonly Span[], from: number, to: number): boolean => spans.some(span => span.from < to && span.to > from);

/** `doc` as it reads, piece by piece; `selectedSkipped` when `selecting` covers something that is not counted. */
function piecesOf(doc: PMNode, selecting: readonly Span[], chipText: ChipText): { pieces: Piece[]; selectedSkipped: boolean } {
  const pieces: Piece[] = [];
  // A selection over only what isn't counted (a proposed insertion) still says "0 of n selected".
  let selectedSkipped = false;
  const skip = (node: PMNode, pos: number) => {
    if (!selectedSkipped && (node.isInline || node.textContent !== '') && overlaps(selecting, pos, pos + node.nodeSize)) selectedSkipped = true;
  };
  let formulas: readonly Span[] = [];
  doc.descendants((node, pos) => {
    if (proposed(node)) {
      skip(node, pos);
      return false;
    }
    if (node.isTextblock) formulas = formulasInBlock(node).map(({ from, to }) => ({ from: pos + 1 + from, to: pos + 1 + to }));
    else if (node.isText && overlaps(formulas, pos, pos + node.nodeSize)) {
      skip(node, pos);
      return false;
    }
    if (!node.isInline) {
      if (node.isTextblock || node.isLeaf) pieces.push({ kind: 'break', at: pos });
      return !drawn(node);
    }
    if (node.isText) pieces.push({ kind: 'text', text: node.text ?? '', at: pos });
    else {
      const words = node.type === schema.nodes.hardBreak ? null : chipText(node);
      pieces.push(words ? { kind: 'chip', text: words, steady: node.type === schema.nodes.date ? DATE_AS_WORD : words, at: pos, size: node.nodeSize } : { kind: 'break', at: pos });
    }
    return false;
  });
  return { pieces, selectedSkipped };
}

/** A piece as the steady count reads it: each date chip one word. */
const steadyOf = (piece: Piece): string => (piece.kind === 'break' ? '\n' : piece.kind === 'chip' ? piece.steady : piece.text);

/** `doc`'s count, and the count of what `spans` cover when there are any. `chipText` reads a chip's words. */
export function countDoc(doc: PMNode, spans: readonly Span[], chipText: ChipText): TabCount {
  const selecting = spans.filter(span => span.to > span.from);
  const { pieces, selectedSkipped } = piecesOf(doc, selecting, chipText);

  const whole = pieces.map(piece => (piece.kind === 'break' ? '\n' : piece.text)).join('');
  const tab = textCount(whole, pieces.map(steadyOf).join(''));
  if (!selecting.length) return { tab, selected: null };

  let picked = '';
  let pickedSteady = '';
  let lastEnd = -1;
  const take = (text: string, from: number, to: number, steady = text) => {
    const gap = from === lastEnd ? '' : '\n';
    picked += gap + text;
    pickedSteady += gap + steady;
    lastEnd = to;
  };
  for (const piece of pieces) {
    if (piece.kind === 'chip') {
      if (overlaps(selecting, piece.at, piece.at + piece.size)) take(piece.text, piece.at, piece.at + piece.size, piece.steady);
    } else if (piece.kind === 'text') {
      const end = piece.at + piece.text.length;
      for (const span of selecting) {
        const from = Math.max(span.from, piece.at);
        const to = Math.min(span.to, end);
        if (to > from) take(piece.text.slice(from - piece.at, to - piece.at), from, to);
      }
    }
  }
  const selected = textCount(picked, pickedSteady);
  return { tab, selected: selected.characters > 0 || selectedSkipped ? selected : null };
}

/** A heading of the tab shown, and where it starts. */
export interface TabHeading {
  id: string;
  level: number;
  text: string;
  pos: number;
}

/**
 * The tab's headings as docs-core's `tabHeadings` names them from the stored blocks: the headings that are blocks of
 * the tab itself and have words, a proposed one left out, at most `TAB_HEADINGS_MAX`. One that has no id yet (typed
 * this instant) is not one until it has.
 */
export function headingsIn(doc: PMNode): TabHeading[] {
  const out: TabHeading[] = [];
  doc.forEach((node, pos) => {
    if (out.length >= TAB_HEADINGS_MAX || node.type !== schema.nodes.paragraph || proposed(node)) return;
    const level = Math.min(Math.floor(Number(node.attrs.heading) || 0), 6);
    const id = node.attrs.bid as string | null;
    if (level < 1 || !id) return;
    let characters = '';
    node.forEach(child => {
      if (child.isText && !proposed(child)) characters += child.text ?? '';
    });
    const text = headingText(characters);
    if (text) out.push({ id, level, text, pos });
  });
  return out;
}

/** The heading a place in the tab stands under: the last of `headings` that starts at or before it. */
export function headingAt(headings: readonly TabHeading[], pos: number): TabHeading | null {
  let under: TabHeading | null = null;
  for (const heading of headings) {
    if (heading.pos > pos) break;
    under = heading;
  }
  return under;
}

/** Each of `headings` with the length of `doc` from it to the next one (docs-core's `tabHeadings`, from the page). */
export function countHeadings(doc: PMNode, headings: readonly TabHeading[], chipText: ChipText): HeadingLength[] {
  const read = headings.map(() => '');
  let index = -1;
  for (const piece of piecesOf(doc, [], chipText).pieces) {
    while (index + 1 < headings.length && headings[index + 1]!.pos <= piece.at) index++;
    if (index >= 0) read[index] += steadyOf(piece);
  }
  return headings.map(({ id, level, text }, at) => ({ id, level, text, ...countLength(read[at]!) }));
}

/** The open tab's count with its selection (each cell of a cell selection is a range of its own). */
export function countEditor(state: EditorState, chipText: ChipText): TabCount {
  const spans = state.selection.ranges.map(range => ({ from: range.$from.pos, to: range.$to.pos }));
  return countDoc(state.doc, spans, chipText);
}

/** The menu's two lines: words, then characters, numbers grouped ("1,204"). */
export function countLines({ tab, selected }: TabCount, locale = uiLocale()): [string, string] {
  const show = (n: number) => n.toLocaleString(locale);
  const oneWord = tab.segmented === 1;
  const oneCharacter = tab.characters === 1;
  const words = show(tab.segmented);
  const characters = show(tab.characters);
  if (!selected) {
    return [
      oneWord ? uiFormat`${words} word in this tab` : uiFormat`${words} words in this tab`,
      oneCharacter ? uiFormat`${characters} character` : uiFormat`${characters} characters`,
    ];
  }
  const pickedWords = show(selected.segmented);
  const pickedCharacters = show(selected.characters);
  return [
    oneWord ? uiFormat`${pickedWords} of ${words} word selected` : uiFormat`${pickedWords} of ${words} words selected`,
    oneCharacter ? uiFormat`${pickedCharacters} of ${characters} character` : uiFormat`${pickedCharacters} of ${characters} characters`,
  ];
}

/**
 * The line under those two for a tab with Chinese or Japanese in it: its length counted by the character, which is
 * what the whole document's count and a page that shows the doc go by. Null when it would repeat the first line.
 */
export function byCharacterLine({ tab, selected }: TabCount, locale = uiLocale()): string | null {
  if (tab.words === tab.segmented && (!selected || selected.words === selected.segmented)) return null;
  const all = tab.words.toLocaleString(locale);
  if (!selected) return uiFormat`${all} counting each Chinese or Japanese character`;
  const picked = selected.words.toLocaleString(locale);
  return uiFormat`${picked} of ${all} counting each Chinese or Japanese character`;
}

/** The whole document's line, for a doc of several tabs: every tab's `words` together. */
export function documentLine(words: number, locale = uiLocale()): string {
  const shown = words.toLocaleString(locale);
  return words === 1 ? uiFormat`${shown} word in the document` : uiFormat`${shown} words in the document`;
}
