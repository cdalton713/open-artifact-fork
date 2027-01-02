/**
 * In Suggesting, a paste of several lines, or of a heading on an empty line, is proposed as the blocks it is: they stand
 * in the place of an empty line or of one selected whole. Beside words the first line's words join those before the
 * caret, the last line's those after it, and the rest are blocks between the two. A list of single lines at the edge of a
 * list item goes on as items of that list. Null when the paste is words for the one line, or holds what no suggestion can
 * add yet (pictures).
 */
import { Fragment, type Node as PMNode, type Slice } from 'prosemirror-model';
import { isSuggestionMark, schema } from '../editor/schema.ts';
import { holdsPlainLines, withoutHeadings } from '../paste/landing.ts';
import { blockToJson, type PageNode } from '../sync/page.ts';
import { type Caret, closedBlock, foreign, itemCount, itemIndexAt, ownBlock, ownOf, type Plan, type PlanContext, planInsert, planRemove, REFUSALS, textPlace } from './typing.ts';

type Json = Record<string, unknown>;

const { paragraph, codeBlock, list, listItem, blockquote, horizontalRule, table, tableRow, cell, figure, media } = schema.nodes;
const HELD = new Set([paragraph, codeBlock, list, listItem, blockquote, horizontalRule, table, tableRow, cell]);

const isLine = (node: PMNode | undefined): node is PMNode => node?.type === paragraph;
const canHold = (node: PMNode): boolean => (node.isBlock ? HELD.has(node.type) && !node.attrs.footnote : node.type !== media) && node.children.every(canHold);

/** The lines of a list whose every item is one line. */
function linesOfItems(node: PMNode | undefined): PMNode[] | null {
  return node?.type === list && node.children.every(item => item.childCount === 1 && isLine(item.firstChild!)) ? node.children.map(item => item.firstChild!) : null;
}

/** A cell holds no table: only the lines in one. */
function linesInCells(node: PMNode): PMNode[] {
  if (node.type !== table) return [node];
  const lines: PMNode[] = [];
  node.descendants(each => void (isLine(each) && lines.push(each)));
  return lines;
}

/** The block without the suggestions it was part of where it was copied. */
function plain(node: PMNode): PMNode {
  const marks = node.marks.filter(mark => !isSuggestionMark(mark));
  if (node.isText) return node.mark(marks);
  const attrs = 'suggestId' in node.attrs ? { ...node.attrs, suggestId: null, suggestOp: null } : node.attrs;
  return node.type.create(attrs, Fragment.from(node.children.map(plain)), marks);
}

const toJson = (node: PMNode): Json => blockToJson(plain(node).toJSON() as PageNode) as Json;
const contentOf = (block: Json) => (block.content ?? []) as Json[];
const holdsText = (block: Json) => block.type === 'paragraph' || block.type === 'codeBlock';
const idsIn = (block: Json): number => 1 + (holdsText(block) ? itemCount(contentOf(block)) : contentOf(block).reduce((sum, child) => sum + idsIn(child), 0));

/** The end of the last text in `blocks`, whose ids are `ids` in document order. */
function endOf(blocks: readonly Json[], ids: readonly string[]): Caret | null {
  let end: Caret | null = null;
  let next = 0;
  const visit = (block: Json) => {
    const bid = ids[next++]!;
    if (!holdsText(block)) return contentOf(block).forEach(visit);
    next += itemCount(contentOf(block));
    end = { bid, after: ids[next - 1] === bid ? null : ids[next - 1]! };
  };
  blocks.forEach(visit);
  return end;
}

const asBlocks = (content: readonly Json[]) => ({ as: 'blocks', from: { kind: 'blocks', content } });
const insert = (target: Json, side: 'before' | 'after', source: Json, ids: readonly string[], id: string): Json => ({
  op: 'insert',
  target,
  side,
  ids: { from: ids[0], count: ids.length },
  with: source,
  suggest: id,
});

/** The items of `pasted` beside the item `from`..`to` is at the end or the start of; the one next to its words joins them. */
function planItems(ctx: PlanContext, from: number, to: number, pasted: PMNode): Plan | null {
  const { block, node, $pos, depth, start } = textPlace(ctx, from)!;
  const item = $pos.node(depth - 1);
  const at = $pos.index(depth - 1);
  const lines = linesOfItems(pasted);
  const side = at === item.childCount - 1 && to === start + node.content.size ? 'after' : at === 0 && to === start ? 'before' : null;
  if (!lines || !side || typeof item.attrs.bid !== 'string') return null;
  const added = item.attrs.suggestOp === 'ins' ? ownOf(ctx, { id: String(item.attrs.suggestId), op: 'ins' }) : null;
  if (closedBlock(ctx, block) || (item.attrs.suggestId && !added)) return { kind: 'refuse', why: REFUSALS.peer };

  const ticks = $pos.node(depth - 2).attrs.kind === 'check';
  const items = lines.map((line, index) => toJson(listItem!.create({ checked: ticks ? !!pasted.child(index).attrs.checked : null }, line)));
  const nearest = toJson(lines.at(side === 'after' ? 0 : -1)!);
  const others = side === 'after' ? items.slice(1) : items.slice(0, -1);
  const words = contentOf(nearest);
  const joined = words.length || to > from ? planInsert(ctx, from, to, words) : null;
  if (joined && joined.kind !== 'write') return joined;
  if (!others.length) return joined;
  const id = joined?.id ?? ownBlock(ctx, block) ?? added ?? ctx.fresh();
  const taken = itemCount(words);
  const ids = ctx.take(taken + others.reduce((sum, each) => sum + idsIn(each), 0)).slice(taken);
  const ops = [...(joined?.ops ?? []), insert({ kind: 'blocks', ids: [item.attrs.bid] }, side, asBlocks(others), ids, id)];
  return { kind: 'write', ops, id, caret: (side === 'after' ? endOf(others, ids) : joined?.caret) ?? { bid: block.id, after: null } };
}

export function planPaste(ctx: PlanContext, from: number, to: number, slice: Slice): Plan | null {
  const place = textPlace(ctx, from);
  if (!place || !isLine(place.node) || place.node.attrs.footnote || !ctx.state.doc.resolve(to).sameParent(place.$pos)) return null;
  const { block, $pos, depth } = place;
  const parent = $pos.node(depth - 1);
  const at = $pos.index(depth - 1);
  const content = holdsPlainLines($pos) ? withoutHeadings(slice.content) : slice.content;
  const nodes = parent.type === cell ? content.content.flatMap(linesInCells) : content.content;
  if (parent.type === figure || block.suggest?.op === 'del' || !nodes.every(node => canHold(node) && parent.canReplaceWith(at + 1, at + 1, node.type))) return null;
  const beside = parent.type === listItem && nodes.length === 1 ? planItems(ctx, from, to, nodes[0]!) : null;
  if (beside) return beside;

  const inline = block.inline!;
  const a = itemIndexAt(place.node, from - place.start);
  const b = itemIndexAt(place.node, to - place.start);
  const several = nodes.length > 1;
  const startsAsLine = isLine(nodes[0]);
  const leadsItem = parent.type === listItem && at === 0;
  const added = block.suggest?.op === 'ins' && inline.every(item => item.suggest?.op === 'ins');
  const inPlace = a === 0 && b === inline.length && (added ? !leadsItem || startsAsLine : !leadsItem && !block.suggest);
  const blocks = nodes.map(toJson);
  const here = { kind: 'blocks', ids: [block.id] };

  if (inPlace && (several || !startsAsLine || (!inline.length && !!nodes[0]!.attrs.heading))) {
    if (closedBlock(ctx, block) || foreign(ctx, inline)) return { kind: 'refuse', why: REFUSALS.peer };
    const id = ownBlock(ctx, block) ?? inline.map(item => ownOf(ctx, item.suggest)).find(Boolean) ?? ctx.fresh();
    const ids = ctx.take(blocks.reduce((sum, each) => sum + idsIn(each), 0));
    const ops = [insert(here, 'before', asBlocks(blocks), ids, id), { op: 'delete', target: here, suggest: id }];
    return { kind: 'write', ops, id, caret: endOf(blocks, ids) ?? { near: from, bias: -1 } };
  }
  if (!several && startsAsLine) return null;

  const next = inline[b];
  // Nothing is left in front of the paste: its blocks go before the line, which an item can't have before its first.
  const before = a === 0 && !!next && !leadsItem && (b === 0 || !startsAsLine);
  const joinsFirst = !before && startsAsLine;
  const joinsLast = !!next && isLine(nodes[nodes.length - 1]);
  const between = blocks.slice(joinsFirst ? 1 : 0, joinsLast ? -1 : undefined);
  const lastWords = joinsLast ? contentOf(blocks[blocks.length - 1]!) : [];
  // The words on this line, struck or added, come first: the ids they take are the first of the write's.
  const words = before ? lastWords : joinsFirst ? contentOf(blocks[0]!) : [];
  const first = words.length || b > a ? (words.length ? planInsert(ctx, from, to, words) : planRemove(ctx, from, to, 1)) : null;
  if (first && first.kind !== 'write') return first.kind === 'refuse' ? first : null;
  if (closedBlock(ctx, block)) return { kind: 'refuse', why: REFUSALS.peer };
  const id = first?.id ?? ownBlock(ctx, block) ?? ownOf(ctx, inline[a - 1]?.suggest) ?? ownOf(ctx, next?.suggest) ?? ctx.fresh();
  const splits = !!next && !before;
  const sizes = [itemCount(words), splits ? 1 : 0, between.reduce((sum, each) => sum + idsIn(each), 0), splits ? itemCount(lastWords) : 0];
  const ids = ctx.take(sizes.reduce((sum, size) => sum + size, 0));
  let taken = 0;
  const [wordIds, splitIds, blockIds, lastIds] = sizes.map(size => ids.slice(taken, (taken += size))) as [string[], string[], string[], string[]];
  const ops: Json[] = [...(first?.ops ?? [])];
  const rest = { kind: 'chars', range: [next?.id, next?.id] };
  if (splits) ops.push({ op: 'split', target: rest, side: 'before', ids: { from: splitIds[0], count: 1 }, suggest: id });
  if (between.length) ops.push(insert(here, before ? 'before' : 'after', asBlocks(between), blockIds, id));
  if (lastIds.length) ops.push(insert(rest, 'before', { as: 'inline', from: { kind: 'inline', content: lastWords } }, lastIds, id));
  // The start of the words after the paste, or what it adds to them.
  const tail = next && { bid: before ? block.id : splitIds[0]!, after: (joinsLast && (before ? wordIds : lastIds).at(-1)) || null };
  const written = joinsLast || (tail && nodes.at(-1)?.type === table) ? null : endOf(between, blockIds);
  const caret = written ?? tail ?? first?.caret ?? { bid: block.id, after: inline[b - 1]?.id ?? null };
  return { kind: 'write', ops, id, caret };
}
