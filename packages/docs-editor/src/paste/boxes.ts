/**
 * Boxes written as signs in what is pasted: a bulleted list with `[ ]` or `[x]` at the start of an item is a checklist,
 * and its items without one are not ticked. Numbered items keep theirs as words.
 */
import { Fragment, type Node as PMNode, Slice } from 'prosemirror-model';
import { schema } from '../editor/schema.ts';

const BOX = /^\s*\[(x| ?)\]\s+/i;

/** The box an item's words begin with, unless it already has one drawn. */
function boxIn(item: PMNode): RegExpExecArray | null {
  const words = item.firstChild?.firstChild;
  return item.attrs.checked === null && words?.isText && !words.marks.length ? BOX.exec(words.text!) : null;
}

function drawn(node: PMNode): PMNode {
  if (node.isLeaf || node.isTextblock) return node;
  const held = node.copy(Fragment.from(node.children.map(drawn)));
  if (node.type !== schema.nodes.list || node.attrs.kind === 'ordered' || !held.children.some(boxIn)) return held;
  const items = held.children.map(item => {
    const box = boxIn(item);
    const line = item.firstChild!;
    const content = box ? item.content.replaceChild(0, line.copy(line.content.cut(box[0].length))) : item.content;
    return item.type.create({ ...item.attrs, checked: box ? !!box[1]!.trim() : !!item.attrs.checked }, content);
  });
  return node.type.create({ ...node.attrs, kind: 'check' }, items);
}

export const withBoxes = ({ content, openStart, openEnd }: Slice): Slice => new Slice(Fragment.from(content.content.map(drawn)), openStart, openEnd);
