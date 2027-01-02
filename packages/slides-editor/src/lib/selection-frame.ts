/**
 * Where the box around a selection can be taken hold of: its handles, and
 * the stretches between them that leave room to press a thin object lying
 * on the edge.
 */

import type { Rect } from '@openartifactsai/slides-core';
import type { Handle } from '../components/stage/geometry.ts';

/** How wide the strip along an edge is that takes hold of it, in screen px. */
export const STRIP = 8;
/** The shortest edge with room for one between its corner handles. */
const LEAST_EDGE = 3 * STRIP;
/** What is thinner than this could no longer be pressed under one. */
const THIN = 1.5 * STRIP;

export type Edge = 'n' | 'e' | 's' | 'w';

/** What an object covers: its upright box, or the points a line runs through and how far its arrowheads reach beside it. */
export type Body = Rect | { points: ReadonlyArray<readonly [number, number]>; reach: number };

interface Piece extends Rect {
  reach: number;
}

/** The upright boxes of a body: a line has one for each of its stretches. */
function pieces(body: Body): Piece[] {
  if (!('points' in body)) return [{ ...body, reach: 0 }];
  return body.points.slice(1).map(([bx, by], i) => {
    const [ax, ay] = body.points[i]!;
    return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay), reach: body.reach };
  });
}

/** The edges of `box` that can be dragged along their whole length at a stage zoom of `scale`. */
export function grabEdges(box: Rect, bodies: readonly Body[], scale: number): Edge[] {
  const all = bodies.flatMap(pieces);
  const half = STRIP / 2 / scale;
  // A thin object on the edge stays free to be pressed.
  const taken = (at: number, start: 'x' | 'y', size: 'w' | 'h'): boolean =>
    all.some((piece) => piece[size] * scale < THIN && piece[start] - piece.reach < at + half && piece[start] + piece[size] + piece.reach > at - half);
  const across = box.w * scale >= LEAST_EDGE;
  const down = box.h * scale >= LEAST_EDGE;
  return (['n', 'e', 's', 'w'] as const).filter((edge) => {
    if (edge === 'n' || edge === 's') return across && !taken(edge === 'n' ? box.y : box.y + box.h, 'y', 'h');
    return down && !taken(edge === 'w' ? box.x : box.x + box.w, 'x', 'w');
  });
}

/** True when an object is drawn so small that an edge running over it would keep every press from it. */
export function isSmall(body: Rect, scale: number): boolean {
  return Math.min(body.w, body.h) * scale < THIN || Math.max(body.w, body.h) * scale < LEAST_EDGE;
}

/** The handles of a box that has a length on the axes they change: two lines at one height only get longer or shorter. */
export function handlesFor(handles: readonly Handle[], box: Pick<Rect, 'w' | 'h'>): readonly Handle[] {
  return handles.filter((handle) => (box.w > 0 || !handle.hx) && (box.h > 0 || !handle.hy));
}
