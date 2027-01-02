/** The lines and arrows between two steps, moved to where two steps now stand. */

import { connectorBend } from '../connectors.ts';
import { pinnedRectIn, pxValue, rotationOf, round2, type Rect } from '../edit.ts';
import type { ConnectorNode, ConnectorTarget, SlideNode } from '../model.ts';
import type { Room } from '../off-slide.ts';
import { distanceTo, middleOf, type Point } from './guess-marks.ts';
import type { DiagramPart } from './outline.ts';

/** A line leads from one step to another when it starts and ends this near to them, as a part of the way between. */
const REACH = 0.35;

export interface Pair {
  from: Rect;
  to: Rect;
}

/** How the ends of a line keep their place: against the sides of the steps, or on the way from middle to middle. */
export type Hold = 'sides' | 'way';

/** Whether a part really joins the two steps, rather than being one piece of a longer line. */
export function joins(part: DiagramPart, { from, to }: Pair): boolean {
  const way = Math.hypot(...minus(middleOf(to), middleOf(from)));
  if (!part.ends) return true;
  const [a, b] = part.ends;
  const reach = Math.max(32, way * REACH);
  const both = (p: Point, q: Point): boolean => distanceTo(p, from) <= reach && distanceTo(q, to) <= reach;
  return both(a, b) || both(b, a);
}

const minus = ([x, y]: Point, [a, b]: Point): [number, number] => [x - a, y - b];

type Span = readonly [start: number, end: number];
const spans = ({ x, y, w, h }: Rect): [Span, Span] => [[x, x + w], [y, y + h]];

const along = (value: number, [a, b]: Span, [c, d]: Span): number => (b === a ? value - a + c : c + ((value - a) / (b - a)) * (d - c));

/** One coordinate, held to the sides of two steps that stand apart on its axis, or else to those of `nearest`. */
function heldToSides(value: number, was: [Span, Span], now: [Span, Span], nearest: 0 | 1): number {
  const first = was[0][0] <= was[1][0] ? 0 : 1;
  const [a, b] = [was[first], was[1 - first]!];
  const [c, d] = [now[first], now[1 - first]!];
  if (a![1] > b[0] || c![1] > d[0]) return along(value, was[nearest], now[nearest]);
  if (value <= a![1]) return along(value, a!, c!);
  return value >= b[0] ? along(value, b, d) : along(value, [a![1], b[0]], [c![1], d[0]]);
}

function movedPoint(point: Point, was: Pair, now: Pair, hold: Hold): Point {
  const nearest = distanceTo(point, was.from) <= distanceTo(point, was.to) ? 0 : 1;
  if (hold === 'sides') {
    const held = (axis: 0 | 1): number => heldToSides(point[axis], [spans(was.from)[axis], spans(was.to)[axis]], [spans(now.from)[axis], spans(now.to)[axis]], nearest);
    return [held(0), held(1)];
  }
  const [a, b, c, d] = [middleOf(was.from), middleOf(was.to), middleOf(now.from), middleOf(now.to)];
  const [dx, dy] = minus(b, a);
  const [ex, ey] = minus(d, c);
  const [length, next] = [Math.hypot(dx, dy) || 1, Math.hypot(ex, ey) || 1];
  const [px, py] = minus(point, nearest ? b : a);
  const size = (nearest ? now.to.w / (was.to.w || 1) : now.from.w / (was.from.w || 1)) || 1;
  const [on, off] = [((px * dx + py * dy) / length) * size, ((py * dx - px * dy) / length) * size];
  const [ox, oy] = nearest ? d : c;
  return [ox + (on * ex - off * ey) / next, oy + (on * ey + off * ex) / next];
}

export function moveLine(node: ConnectorNode, ends: readonly [Point, Point], was: Pair, now: Pair, hold: Hold): ConnectorNode {
  const [a, b] = [movedPoint(ends[0], was, now, hold), movedPoint(ends[1], was, now, hold)];
  const px = (value: number): { value: number; unit: 'px' } => ({ value: round2(value), unit: 'px' });
  return { ...node, points: { x1: px(a[0]), y1: px(a[1]), x2: px(b[0]), y2: px(b[1]) } };
}

const halfway = ({ from, to }: Pair): Point => {
  const [a, b] = [middleOf(from), middleOf(to)];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
};

const directionOf = ({ from, to }: Pair): number => {
  const [dx, dy] = minus(middleOf(to), middleOf(from));
  return (Math.atan2(dy, dx) * 180) / Math.PI;
};

/** The room between two steps, on the axis they stand apart on. */
const gapOf = ({ from, to }: Pair): number =>
  Math.max(1, Math.abs(from.x + from.w / 2 - to.x - to.w / 2) - (from.w + to.w) / 2, Math.abs(from.y + from.h / 2 - to.y - to.h / 2) - (from.h + to.h) / 2);

/** An arrow or a mark on the way between two steps. On a ring it turns with the way. */
export function moveMark(part: DiagramPart, room: Room, was: Pair, now: Pair, hold: Hold): SlideNode {
  const { node, box } = part;
  const middle = middleOf(box);
  const to = hold === 'sides' ? movedPoint(middle, was, now, hold) : minus(halfway(now), minus(halfway(was), middle));
  const own = pinnedRectIn(node, room.w, room.h) ?? box;
  const tight = hold === 'sides' ? Math.min(1, gapOf(now) / gapOf(was)) || 1 : 1;
  const { right: _right, bottom: _bottom, ...style } = node.style;
  const turned = hold === 'sides' ? 0 : round2(directionOf(now) - directionOf(was));
  return {
    ...node,
    style: {
      ...style,
      left: pxValue(own.x + to[0] - middle[0] + (own.w * (1 - tight)) / 2),
      top: pxValue(own.y + to[1] - middle[1] + (own.h * (1 - tight)) / 2),
      ...(tight < 1 ? { width: pxValue(own.w * tight), height: pxValue(own.h * tight) } : {}),
      ...(turned ? { transform: `rotate(${round2(rotationOf(node) + turned)}deg)` } : {}),
    },
  };
}

/** The bend of a line in a ring of `count` steps that had it among `before`. */
export function ringBend(node: ConnectorNode, before: number, count: number): ConnectorNode {
  if (!node.bend || before === count) return node;
  const bend = connectorBend(node.bend.along, (node.bend.across * before) / count);
  return bend ? { ...node, bend } : node;
}

/** `target` on another element, at the point where the line now ends when it named one. */
export function retarget(target: ConnectorTarget, id: string, box: Rect, end: Point): ConnectorTarget {
  if (!target.position || !box.w || !box.h) return { id };
  const part = (value: number): number => round2(Math.min(100, Math.max(0, value * 100)));
  return { id, position: [part((end[0] - box.x) / box.w), part((end[1] - box.y) / box.h)] };
}
