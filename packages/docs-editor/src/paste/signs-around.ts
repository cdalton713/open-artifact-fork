/**
 * Signs around pasted words, drawn as what they say: `**bold**`, `_slanted_`, `~~struck~~`, `` `code` ``. They count
 * at the start of what is pasted into a line and after a blank, so `2*3*4` and `file_name_here` stay as they are.
 */
import { formulasIn, NOT_TEXT, onlySigns, underscoresStay } from '@openartifactsai/docs-core';
import { Fragment, type MarkType, type Node as PMNode, Slice } from 'prosemirror-model';
import { schema } from '../editor/schema.ts';

const { bold, italic, strike, code } = schema.marks;

/** In the order they are read: a later one finds the words as the earlier ones left them. */
const SIGNS: ReadonlyArray<readonly [string, MarkType]> = [['~~', strike!], ['*', italic!], ['_', italic!], ['**', bold!], ['__', bold!], ['`', code!]];

/** How much of the text after `__words__` tells whether it is a name out of code. */
const AFTER = 8;

interface Signed {
  /** Where the first sign starts, and the last one ends. */
  from: number;
  to: number;
}

/** Where words between two of `sign` stand in a line. */
function signedIn(line: string, sign: string): Signed[] {
  const found: Signed[] = [];
  const blank = (at: number) => /\s/.test(line[at] ?? '');
  /** The same sign opens again right after the blanks at `at`. */
  const again = (at: number) => blank(at) && line.slice(at).trimStart().startsWith(sign);
  let reached = 0;
  for (let from = line.indexOf(sign); from >= 0; from = line.indexOf(sign, Math.max(from + 1, reached))) {
    const inside = from + sign.length;
    const end = line.indexOf(sign[0]!, inside);
    if (sign === '`' ? line[from - 1] === '`' : from > 0 && (!blank(from - 1) || from - 1 < reached)) continue;
    if (end <= inside || !line.startsWith(sign, end)) continue;
    const to = end + sign.length;
    if (sign === '`' ? line[to] === '`' : again(inside) || again(to)) continue;
    reached = to;
    const words = line.slice(inside, end);
    if (words !== words.trim()) continue;
    if (sign[0] === '_' && (onlySigns(words) || underscoresStay(words, line.slice(to, to + AFTER), sign === '__'))) continue;
    found.push({ from, to });
  }
  return found;
}

/** Whether `type` can be put on these words: code takes no other look. */
function takes(content: Fragment, type: MarkType): boolean {
  let free = true;
  content.forEach(node => (free &&= !node.marks.some(mark => mark.type !== type && mark.type.excludes(type))));
  return free;
}

function drawLine(content: Fragment): Fragment {
  for (const [sign, type] of SIGNS) {
    let line = '';
    content.forEach(node => (line += node.isText ? node.text : NOT_TEXT.repeat(node.nodeSize)));
    const formulas = formulasIn(line);
    for (const { from, to } of signedIn(line, sign).reverse()) {
      const words = content.cut(from + sign.length, to - sign.length);
      if (!takes(content.cut(from, to), type) || formulas.some(formula => (formula.from < from && from < formula.to) || (formula.from < to && to < formula.to))) continue;
      const drawn: PMNode[] = [];
      words.forEach(node => drawn.push(node.mark(type.create().addToSet(node.marks))));
      content = content.cut(0, from).append(Fragment.from(drawn)).append(content.cut(to));
    }
  }
  return content;
}

function drawBlocks(content: Fragment): Fragment {
  if (content.firstChild?.isInline) return drawLine(content);
  return Fragment.from(content.content.map(node => (node.isLeaf || node.type.spec.code ? node : node.copy(drawBlocks(node.content)))));
}

export const drawSigns = (slice: Slice): Slice => new Slice(drawBlocks(slice.content), slice.openStart, slice.openEnd);
