/**
 * Putting a font on what was picked: whole elements, words inside one, the
 * cells of a table, or a slide. A place remembers how it read when it was
 * picked, so that a font arriving later goes only where nothing changed.
 */

import {
  editTextSubject,
  includesCell,
  nodeAt,
  nodeText,
  normalizeRuns,
  sliceRuns,
  updateNodeAt,
  type DeckFace,
  type NodePath,
  type Run,
  type Slide,
  type SlideNode,
  type StyleMap,
  type TableNode,
  type TableScope,
  type WordsLook,
} from '@openartifactsai/slides-core';
import { firstFamily, withSecondFont } from './fonts.ts';
import { changeInnerStacks, stackAbove } from './font-use.ts';

type Faces = Readonly<Record<string, DeckFace>>;

/** Characters picked in one paragraph or item of an element; `piece` counts those from the top. */
export interface PickedWords {
  piece: number;
  from: number;
  to: number;
}

/** What was picked, and how it read then. */
export interface FontPlace {
  slideId: string;
  /** `[]` is the slide itself. */
  path: NodePath;
  reads: string;
  words?: readonly PickedWords[];
  cells?: TableScope;
}

/** An element's kind and words; a space the browser wrote as non-breaking and a line break at the end say nothing new. */
function reading(slide: Slide, path: NodePath): string {
  const node = path.length ? nodeAt(slide, path) : null;
  if (node === undefined) return '';
  return node ? `${node.kind}|${nodeText(node).replaceAll('\u00a0', ' ').replace(/\n+$/, '')}` : 'slide';
}

export function placeAt(slideId: string, slide: Slide, path: NodePath, picked: Pick<FontPlace, 'words' | 'cells'> = {}): FontPlace {
  return { slideId, path, reads: reading(slide, path), ...picked };
}

/** True while the place still reads as it did. */
export function placeHolds(place: FontPlace, slide: Slide | undefined): boolean {
  return Boolean(slide && place.reads && reading(slide, place.path) === place.reads);
}

const setLook = (run: Run, stack: string): Run => {
  const look: WordsLook = { ...run.marks?.look, 'font-family': stack };
  if (!stack) delete look['font-family'];
  return { ...run, marks: { ...run.marks, look } };
};

function setWords(runs: Run[], { from, to }: PickedWords, set: (run: Run) => Run): Run[] {
  return normalizeRuns([...sliceRuns(runs, 0, from), ...sliceRuns(runs, from, to).map(set), ...sliceRuns(runs, to, Infinity)]);
}

function putOnWords(node: SlideNode, words: readonly PickedWords[], set: (run: Run) => Run): SlideNode {
  let piece = -1;
  const next = (runs: Run[]): Run[] => {
    piece += 1;
    return words.filter((one) => one.piece === piece).reduce((all, one) => setWords(all, one, set), runs);
  };
  if (node.kind === 'text') return { ...node, runs: next(node.runs) };
  if (node.kind === 'list') return { ...node, items: node.items.map((item) => ({ ...item, runs: next(item.runs) })) };
  if (node.kind !== 'textbox') return node;
  const blocks = node.blocks.map((block) => (block.kind === 'text' ? { ...block, runs: next(block.runs) } : { ...block, items: block.items.map((item) => ({ ...item, runs: next(item.runs) })) }));
  return { ...node, blocks };
}

/** A cell takes no font of its own: the words in it do. */
function putOnCells(table: TableNode, scope: TableScope, words: readonly PickedWords[] | undefined, set: (run: Run) => Run): TableNode {
  const whole: PickedWords = { piece: 0, from: 0, to: Infinity };
  return {
    ...table,
    rows: table.rows.map((row, r) => ({
      ...row,
      cells: row.cells.map((cell, c) => (includesCell(scope, r, c) ? { ...cell, runs: (words ?? [whole]).reduce((runs, one) => setWords(runs, one, set), cell.runs) } : cell)),
    })),
  };
}

/**
 * The slide with `css` as the font of `place` ('' clears it). A second font of
 * the deck stays behind the new one, looked up for each place on its own. A
 * whole text also gives up the fonts set on single words of it.
 */
export function putFont(slide: Slide, place: FontPlace, css: string, faces: Faces): Slide {
  const stackFor = (own: string | undefined): string => withSecondFont(css, own, faces);
  if (!place.path.length) {
    const stack = stackFor(slide.style['font-family']);
    const style: StyleMap = { ...slide.style, 'font-family': stack };
    if (!stack) delete style['font-family'];
    return { ...slide, style };
  }
  const above = stackAbove(slide, place.path);
  const put = (node: SlideNode): SlideNode => {
    const own = node.style['font-family'] ?? above;
    const setRun = (run: Run): Run => setLook(run, stackFor(run.marks?.look?.['font-family'] ?? own));
    if (node.kind === 'table' && place.cells) return putOnCells(node, place.cells, place.words, setRun);
    if (place.words?.length) return putOnWords(node, place.words, setRun);
    const plain = node.kind === 'table' ? node : changeInnerStacks(node, () => '');
    const stack = stackFor(own);
    if (plain === node && stack === (node.style['font-family'] ?? '')) return node;
    const style: StyleMap = { ...plain.style, 'font-family': stack };
    if (!stack) delete style['font-family'];
    return { ...plain, style } as SlideNode;
  };
  return updateNodeAt(slide, place.path, (node) => editTextSubject(node, put));
}

/** The slide with every part of `place` that is set in `family` set in `css` instead. */
export function replaceFont(slide: Slide, place: FontPlace, family: string, css: string, faces: Faces): Slide {
  const above = stackAbove(slide, place.path);
  const swap = (stack: string): string => (firstFamily(stack)?.toLowerCase() === family.toLowerCase() ? withSecondFont(css, stack, faces) : stack);
  return updateNodeAt(slide, place.path, (node) =>
    editTextSubject(node, (subject) => {
      const next = changeInnerStacks(subject, swap);
      const own = subject.style['font-family'];
      const stack = swap(own ?? above ?? '');
      return stack === (own ?? above ?? '') ? next : ({ ...next, style: { ...next.style, 'font-family': stack } } as SlideNode);
    }),
  );
}
