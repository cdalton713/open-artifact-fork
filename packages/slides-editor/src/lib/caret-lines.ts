/** The lines of a text being typed into, as they are drawn: which ones a selection touches, and where each is in the text that is kept. */

import type { LineSpan } from '@openartifactsai/slides-core';
import type { TextTree } from './caret-offset.ts';

const BLOCKS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'PRE']);

interface Place {
  line: number;
  column: number;
}

type Point = readonly [node: TextTree, offset: number];

export interface TouchedLines {
  /** The words of every line drawn. */
  words: string[];
  /** The lines from the start of the selection to its end; null when an end is outside the text. */
  touched: LineSpan | null;
}

/**
 * Reads the lines of `root`: a break or a block ends one, and an item of a list is one whatever breaks it has. A
 * selection that ends where a line starts leaves that line out.
 */
export function touchedLines(root: TextTree, start: Point, end: Point): TouchedLines {
  const words: string[] = [];
  const places: Array<Place | undefined> = [undefined, undefined];
  let open = false;
  let inItem = false;
  const write = (text: string): void => {
    if (!open) words.push('');
    open = true;
    words[words.length - 1] += text;
  };
  const note = (node: TextTree, offset: number, more = 0): void => {
    [start, end].forEach((point, i) => {
      if (point[0] === node && point[1] === offset) places[i] = open ? { line: words.length - 1, column: words.at(-1)!.length + more } : { line: words.length, column: more };
    });
  };
  const visit = (parent: TextTree): void => {
    for (let i = 0; i < parent.childNodes.length; i++) {
      const child = parent.childNodes[i]!;
      note(parent, i);
      if (child.nodeName === '#text') {
        const text = child.nodeValue ?? '';
        for (const [node, offset] of [start, end]) if (node === child) note(child, offset, offset);
        if (text) write(text);
      } else if (child.nodeName === 'BR') {
        write(inItem ? '\n' : '');
        open = inItem;
      } else if (child.nodeName === 'LI') {
        open = false;
        write('');
        inItem = true;
        visit(child);
        inItem = open = false;
        words[words.length - 1] = words.at(-1)!.replace(/\n$/, '');
      } else {
        const block = !inItem && BLOCKS.has(child.nodeName);
        if (block) open = false;
        visit(child);
        if (block) open = false;
      }
    }
    note(parent, parent.childNodes.length);
  };
  visit(root);
  const last = Math.max(0, words.length - 1);
  const [from, to] = places.map((place) => (place && place.line > last ? { line: last, column: words[last]?.length ?? 0 } : place));
  if (!from || !to) return { words, touched: null };
  return { words, touched: [from.line, to.column === 0 && to.line > from.line ? to.line - 1 : to.line] };
}

/**
 * The lines of the text that is kept for some of the lines drawn. A blank line that is drawn where the kept text goes on
 * with words is in no line of its own there, and stands for the one above it.
 */
export function keptLines(drawn: readonly string[], kept: readonly string[], lines: LineSpan): LineSpan {
  let next = 0;
  const at = drawn.map((words) => (words === '' && kept[next] !== '' ? Math.max(0, next - 1) : next++));
  return [at[lines[0]] ?? lines[0], at[lines[1]] ?? lines[1]];
}
