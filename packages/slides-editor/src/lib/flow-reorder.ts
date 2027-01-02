/**
 * Dragging children of a row, a column or a grid to another place in it.
 *
 * Works on boxes in slide coordinates; the stage measures them and shows
 * the order that comes out while the drag goes on.
 */

import { boxPaints, isPinned, nodeText, parseTransform, updateNodeAt, withoutShift, type NodePath, type Rect, type Slide, type SlideNode } from '@openartifactsai/slides-core';

/** How far a drag may stray across the flow and still take another place, in screen pixels. */
export const STRAY = 16;

/** How a container lays out its children: `cells` for a grid and for rows that wrap. */
export type FlowKind = 'row' | 'column' | 'cells';

export interface Point {
  x: number;
  y: number;
}

export interface FlowDrag {
  kind: FlowKind;
  /** The children run from right to left, or from the bottom up. */
  reversed?: { x?: boolean; y?: boolean };
  children: readonly SlideNode[];
  /** Where each child is drawn before the drag. */
  boxes: readonly Rect[];
  /** The order the stage shows now, as indexes into `children`, and the places in it. */
  shown: { order: readonly number[]; places: readonly Rect[] };
  /** Indexes of the dragged children, ascending. */
  dragged: readonly number[];
  /** The dragged child the pointer holds. */
  held: number;
  /** Where the press was. */
  press: Point;
  /** How far the pointer went from there. */
  travel: Point;
  /** `STRAY` in slide pixels. */
  stray: number;
}

/** How far a node's own `translate` moves it from its place. */
export function ownShift(node: SlideNode): Point {
  const read = node.style.transform ? parseTransform(node.style.transform) : null;
  const px = (value: number | string | undefined): number => (typeof value === 'number' ? value : 0);
  return read?.ok ? { x: px(read.value.translateX), y: px(read.value.translateY) } : { x: 0, y: 0 };
}

/** Punctuation, icons, shapes without words and plain boxes of them: what stands between the items of a row. */
export function isSeparator(node: SlideNode): boolean {
  switch (node.kind) {
    case 'box':
      return node.children.length > 0 && !boxPaints(node.style) && node.children.every(isSeparator);
    case 'text':
    case 'list':
    case 'textbox':
      return !/[\p{L}\p{N}]/u.test(nodeText(node));
    case 'shape':
      return !node.label;
    default:
      return node.kind === 'icon' || node.kind === 'rule';
  }
}

/** True for item, separator, item and so on. A text only counts as an item when its box is painted. */
export function separatorsAlternate(children: readonly SlideNode[]): boolean {
  if (children.length % 2 === 0) return false;
  return children.every((child, i) => {
    if (isSeparator(child)) return i % 2 === 1;
    const words = child.kind === 'text' || child.kind === 'list' || child.kind === 'textbox';
    return i % 2 === 0 && (!words || boxPaints(child.style));
  });
}

const middle = (box: Rect): Point => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
const moved = (box: Rect, by: Point): Rect => ({ ...box, x: box.x + by.x, y: box.y + by.y });
const holds = (box: Rect, at: Point): boolean => at.x >= box.x && at.x <= box.x + box.w && at.y >= box.y && at.y <= box.y + box.h;

/** What decides the new place: a point, and how far ahead of it the dragged box reaches. */
interface Lead extends Point {
  halfW: number;
  halfH: number;
}

/** Whether the lead has yet to pass the middle of `place`, coming from the place at `home`. */
function short(lead: Lead, place: Rect, index: number, home: number, axis: 'x' | 'y'): boolean {
  const reach = axis === 'x' ? lead.halfW : lead.halfH;
  const edge = index > home ? lead[axis] + reach : lead[axis] - reach;
  return edge < middle(place)[axis];
}

/** How many of the places that stay come before the lead. */
function countBefore(kind: FlowKind, places: readonly Rect[], leaving: readonly number[], home: number, lead: Lead): number {
  const staying = places.flatMap((_, i) => (leaving.includes(i) ? [] : [i]));
  if (kind === 'cells') {
    const away = places.map((place) => Math.hypot(lead.x - middle(place).x, lead.y - middle(place).y));
    const near = away.indexOf(Math.min(...away));
    const place = places[near]!;
    const ahead = lead.y < place.y || (lead.y <= place.y + place.h && short(lead, place, near, home, 'x'));
    return staying.filter((i) => i < near || (i === near && !ahead)).length;
  }
  const next = staying.findIndex((i) => short(lead, places[i]!, i, home, kind === 'row' ? 'x' : 'y'));
  return next < 0 ? staying.length : next;
}

/** True when the drag keeps to the flow, or puts a child that was moved off it back on. */
function keepsToFlow({ kind, boxes, dragged, held, travel, stray }: FlowDrag, shift: Point): boolean {
  const total = { x: shift.x + travel.x, y: shift.y + travel.y };
  const straight = (along: 'x' | 'y', across: 'x' | 'y'): boolean =>
    shift.x || shift.y
      ? Math.abs(shift[across]) > stray && Math.abs(total[across]) <= stray
      : Math.abs(total[across]) <= Math.max(stray, 0.6 * Math.abs(total[along]));
  if (kind === 'row') return straight('x', 'y');
  if (kind === 'column') return straight('y', 'x');
  if (straight('x', 'y') || straight('y', 'x')) return true;
  const at = middle(moved(boxes[held]!, travel));
  return !shift.x && !shift.y && boxes.some((box, i) => !dragged.includes(i) && holds(box, at));
}

/** True when a child was moved more than half its size along the flow. */
function leftItsPlace(kind: FlowKind, child: SlideNode, box: Rect): boolean {
  const { x, y } = ownShift(child);
  return (kind !== 'column' && Math.abs(x) > box.w / 2) || (kind !== 'row' && Math.abs(y) > box.h / 2);
}

/**
 * The children's order, as their old indexes, if the drag ended now; null
 * when it does not reorder them. Separators keep their places between the
 * items.
 */
export function reorderedBy(drag: FlowDrag): number[] | null {
  const { kind, reversed, children, boxes, shown, dragged, held, travel, press } = drag;
  const shift = ownShift(children[held]!);
  if (!keepsToFlow(drag, shift)) return null;
  // Counted from the side the children start on.
  const facing = (box: Rect): Rect => ({ ...box, x: reversed?.x ? -box.x - box.w : box.x, y: reversed?.y ? -box.y - box.h : box.y });
  const box = facing(moved(boxes[held]!, travel));
  const point = facing({ x: press.x + travel.x, y: press.y + travel.y, w: 0, h: 0 });
  const alone = dragged.length === 1;
  const lead: Lead = alone ? { ...middle(box), halfW: box.w / 2, halfH: box.h / 2 } : { x: point.x, y: point.y, halfW: 0, halfH: 0 };

  let order: number[];
  if (alone && held % 2 === 0 && separatorsAlternate(children)) {
    const rests = boxes.map((rest, i) => facing(i === held ? moved(rest, { x: -shift.x, y: -shift.y }) : rest));
    const items = children.map((_, i) => i).filter((i) => i % 2 === 0);
    const before = countBefore(kind, items.map((i) => rests[i]!), [held / 2], held / 2, lead);
    const others = items.filter((i) => i !== held);
    others.splice(before, 0, held);
    order = children.map((_, i) => (i % 2 ? i : others[i / 2]!));
  } else {
    const leaving = shown.order.flatMap((child, place) => (dragged.includes(child) ? [place] : []));
    const before = countBefore(kind, shown.places.map(facing), leaving, shown.order.indexOf(held), lead);
    const staying = children.map((_, i) => i).filter((i) => !dragged.includes(i));
    if (before === staying.filter((i) => i < held).length) return null;
    order = [...staying.slice(0, before), ...dragged, ...staying.slice(before)];
  }

  const to = order.indexOf(held);
  if (to === held && alone) return null;
  const passed = children.some((child, i) => i >= Math.min(to, held) && i <= Math.max(to, held) && !dragged.includes(i) && !isSeparator(child) && leftItsPlace(kind, child, boxes[i]!));
  return passed ? null : order;
}

/**
 * The slide with the flow children of the box at `host` in `order` (their
 * old indexes). Dragged children take their place without the shift they
 * had; pinned children stay where they are in the list.
 */
export function withFlowOrder(slide: Slide, host: NodePath, order: readonly number[], dragged: readonly number[]): Slide {
  return updateNodeAt(slide, host, (box) => {
    if (box.kind !== 'box') return box;
    const flowing = box.children.filter((child) => !isPinned(child));
    let next = 0;
    const children = box.children.map((child) => {
      if (isPinned(child)) return child;
      const from = order[next++]!;
      return dragged.includes(from) ? withoutShift(flowing[from]!) : flowing[from]!;
    });
    return { ...box, children };
  });
}
