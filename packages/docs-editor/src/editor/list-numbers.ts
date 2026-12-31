/**
 * Keeps numbered lists counting. The lower half of a list cut in two goes on from the upper half, two numbered lists an
 * edit leaves side by side become one, and a list that goes on from the one above it follows when that one gains or
 * loses items. Undo takes each back together with the edit it came with.
 */
import { isHistoryTransaction } from 'prosemirror-history';
import type { Node as PMNode } from 'prosemirror-model';
import { Plugin, type Transaction } from 'prosemirror-state';
import { AddMarkStep, Mapping, RemoveMarkStep, ReplaceStep, canJoin } from 'prosemirror-transform';
import { isSyncedTransaction } from './binding.ts';
import { LIST_PICKED } from './commands.ts';
import { MADE_HERE } from './outside-changes.ts';
import { schema } from './schema.ts';

const { nodes, marks } = schema;

export const isNumbered = (node: PMNode | null | undefined): node is PMNode => node?.type === nodes.list && node.attrs.kind === 'ordered';
const firstNumber = (list: PMNode): number => (typeof list.attrs.start === 'number' ? list.attrs.start : 1);

/** Everything in it is an open suggestion's: until that is accepted it is not in the doc. */
function isProposed(node: PMNode): boolean {
  if (node.attrs.suggestOp !== 'ins') return false;
  let whole = true;
  node.descendants(inner => {
    if (inner.isInline) whole &&= inner.marks.some(mark => mark.type === marks.suggestIns);
    else if (inner.type === nodes.codeBlock && inner.attrs.suggestOp === 'ins') return false;
    else whole &&= [null, 'ins', 'wrap'].includes(inner.attrs.suggestOp ?? null);
    return whole;
  });
  return whole;
}

const itemsThatCount = (list: PMNode): number => list.children.filter(item => !isProposed(item)).length;
export const numberAfter = (list: PMNode): number => firstNumber(list) + itemsThatCount(list);
const counts = (list: PMNode): boolean => list.attrs.suggestOp !== 'wrap' && !isProposed(list) && itemsThatCount(list) > 0;

interface ListPlace {
  list: PMNode;
  pos: number;
  parent: PMNode;
  index: number;
}

function numberedLists(parent: PMNode, start = 0, found: ListPlace[] = []): ListPlace[] {
  parent.forEach((child, offset, index) => {
    if (child.isTextblock || child.isLeaf) return;
    if (isNumbered(child)) found.push({ list: child, pos: start + offset, parent, index });
    numberedLists(child, start + offset + 1, found);
  });
  return found;
}

/** The nearest numbered list above, whatever stands between. */
const listAbove = (parent: PMNode, index: number): PMNode | undefined => parent.children.slice(0, index).findLast(node => isNumbered(node) && counts(node));

/**
 * Whether a list may start at `number` on the line `index` of `parent`: at 1 anywhere, and at another number unless the
 * lists around it count otherwise. A number that does not fit is words of the line.
 */
export function mayStartAt(number: number, parent: PMNode, index: number): boolean {
  if (number === 1) return true;
  const [touching, next] = [parent.maybeChild(index - 1), parent.maybeChild(index + 1)];
  if (isNumbered(touching) && !touching.attrs.suggestOp) return number === numberAfter(touching);
  if (parent.type === nodes.listItem) return false;
  const above = listAbove(parent, index);
  const due = above && numberAfter(above);
  if (number === due) return true;
  if (isNumbered(next) && !next.attrs.suggestOp && ![number, number + 1].includes(firstNumber(next))) return false;
  const below = parent.children.slice(index + 1).find(node => isNumbered(node) && counts(node));
  return !due || !below || below.attrs.start !== due;
}

/** The person's own edit, one Undo takes back. */
function isOwnEdit(tr: Transaction): boolean {
  const parent = tr.getMeta('appendedTransaction') as Transaction | undefined;
  return tr.docChanged && !isSyncedTransaction(tr) && tr.getMeta('addToHistory') !== false && !isHistoryTransaction(tr) && !(parent && isHistoryTransaction(parent));
}

/** What comes after each numbered list around `pos`, the outermost first; nothing after one that does not count. */
function numbersDue(doc: PMNode, pos: number): string {
  const $pos = doc.resolve(pos);
  const around = Array.from({ length: $pos.depth }, (_, i) => $pos.node(i + 1)).filter(isNumbered);
  return around.map(list => (counts(list) ? numberAfter(list) : '')).join();
}

/** The step puts in or takes out words of one line. */
function isTyping(step: ReplaceStep, doc: PMNode): boolean {
  const $from = doc.resolve(step.from);
  const { content, openStart, openEnd } = step.slice;
  return $from.parent.inlineContent && step.to <= $from.end() && openStart + openEnd === 0 && (content.firstChild?.isInline ?? true);
}

/** The edit only types or formats, and every numbered list counts as far as before. */
function leavesNumbers(tr: Transaction): boolean {
  const docs = [...tr.docs, tr.doc];
  return tr.steps.every((step, i) => {
    if (!(step instanceof ReplaceStep)) return step instanceof AddMarkStep || step instanceof RemoveMarkStep;
    return isTyping(step, docs[i]!) && numbersDue(docs[i]!, step.from) === numbersDue(docs[i + 1]!, step.from);
  });
}

const replacesAll = (tr: Transaction): boolean => tr.steps.some((step, i) => step instanceof ReplaceStep && step.from === 0 && step.to === tr.docs[i]!.content.size);

/** Pasted, dropped, or made with a list button or its keys: what comes in beside a list stays a list of its own. */
function standsAlone(tr: Transaction): boolean {
  const cause = (tr.getMeta('appendedTransaction') as Transaction | undefined) ?? tr;
  return ['paste', 'drop'].includes(cause.getMeta('uiEvent') as string) || cause.getMeta('paste') === true || cause.getMeta(LIST_PICKED) === true;
}

/** The lower halves of the lists `tr` cut, each with the number it goes on from. */
function lowerHalves(tr: Transaction): [pos: number, start: number][] {
  const back = tr.mapping.invert();
  const halves: [number, number][] = [];
  for (const { list, pos } of numberedLists(tr.doc)) {
    const was = back.map(pos, 1);
    if (was <= 0 || was >= tr.before.content.size || tr.before.nodeAt(was)?.type === nodes.list) continue;
    const $was = tr.before.resolve(was);
    let depth = $was.depth;
    while (depth > 0 && $was.node(depth).type !== nodes.list) depth--;
    if (!depth || !isNumbered($was.node(depth)) || was <= $was.start(depth)) continue;
    const top = tr.mapping.map($was.before(depth), -1);
    const upper = top < pos ? tr.doc.nodeAt(top) : null;
    if (!isNumbered(upper) || top + upper.nodeSize > pos) continue;
    const start = tr.doc.resolve(top).sameParent(tr.doc.resolve(pos)) ? numberAfter(upper) : 1;
    if (firstNumber(list) !== start) halves.push([pos, start]);
  }
  return halves;
}

/** Where two numbered lists meet that did not before. */
function newlyMet(before: PMNode, after: PMNode, back: Mapping): number[] {
  const met = numberedLists(after).filter(({ list, parent, index }) => {
    const above = parent.maybeChild(index - 1);
    return isNumbered(above) && !above.attrs.suggestOp && !list.attrs.suggestOp;
  });
  return met.map(({ pos }) => pos).filter(pos => {
    const [from, to] = [back.map(pos, -1), back.map(pos, 1)];
    const { nodeBefore, nodeAfter } = before.resolve(from);
    return from !== to || !isNumbered(nodeBefore) || !isNumbered(nodeAfter);
  });
}

/** Whether the edit took a line out of an item or a quote. */
function tookOut(before: PMNode, after: PMNode, back: Mapping): boolean {
  const around = (doc: PMNode, pos: number, type: unknown) => {
    const $pos = doc.resolve(pos);
    return Array.from({ length: $pos.depth }, (_, i) => $pos.node(i + 1)).filter(node => node.type === type).length;
  };
  let out = false;
  after.descendants((node, pos) => {
    if (out || !node.isTextblock) return !out;
    const was = back.map(pos + 1, 1);
    if (was > 0 && was <= before.content.size)
      out = around(before, was, nodes.listItem) > around(after, pos + 1, nodes.listItem) || around(before, back.map(pos + 1, -1), nodes.blockquote) > around(after, pos + 1, nodes.blockquote);
    return false;
  });
  return out;
}

export function listNumbers(): Plugin {
  return new Plugin({
    appendTransaction(transactions, { doc: before }, state) {
      const edits = transactions.filter(tr => tr.docChanged);
      if (!edits.length || edits.every(leavesNumbers)) return null;
      const tr = state.tr.setMeta(MADE_HERE, true);
      const count = (pos: number, start: number) => {
        const list = tr.doc.nodeAt(pos);
        if (isNumbered(list) && firstNumber(list) !== start) tr.setNodeAttribute(pos, 'start', start > 1 ? start : null);
      };
      const mapping = new Mapping();
      for (const edit of edits) mapping.appendMapping(edit.mapping);
      const own = edits.every(isOwnEdit) && !edits.some(replacesAll);
      const back = mapping.invert();
      let met = own && !edits.some(standsAlone) ? newlyMet(before, state.doc, back) : [];
      if (met.length && tookOut(before, state.doc, back)) met = [];
      edits.forEach((edit, i) => {
        if (!isOwnEdit(edit)) return;
        for (const [at, start] of lowerHalves(edit)) {
          const pos = edits.slice(i + 1).reduce((to, later) => later.mapping.map(to, 1), at);
          if (!met.includes(pos)) count(pos, start);
        }
      });
      if (own) {
        for (const pos of met.toReversed()) if (canJoin(tr.doc, pos)) tr.join(pos);
        for (const { list, pos: at, parent, index } of numberedLists(before)) {
          const above = typeof list.attrs.start === 'number' && counts(list) ? listAbove(parent, index) : undefined;
          if (!above || firstNumber(list) !== numberAfter(above)) continue;
          const made = mapping.mapResult(at, 1);
          const now = tr.mapping.mapResult(made.pos, 1);
          if (made.deletedAfter || now.deletedAfter) continue;
          const $now = tr.doc.resolve(now.pos);
          if (!isNumbered($now.nodeAfter) || (list.attrs.bid !== null && $now.nodeAfter.attrs.bid !== list.attrs.bid)) continue;
          const goesOn = listAbove($now.parent, $now.index());
          if (goesOn) count(now.pos, numberAfter(goesOn));
        }
      }
      return tr.docChanged ? tr : null;
    },
  });
}
