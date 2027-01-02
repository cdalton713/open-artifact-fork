/**
 * Even spacing while an element is dragged: halfway between the neighbours
 * on both sides, or as far from the next one as that one is from the one
 * behind it. Boxes are in slide coordinates.
 */

import type { Rect } from '@openartifactsai/slides-core';
import type { Axis, Gap } from './distances.ts';

/** A box that stays where it is. `inside` is the painted container it belongs to. */
export interface StillBox extends Rect {
  inside: Rect | null;
}

/** Where the dragged box would stand evenly, and the gaps that are equal there. */
export interface EvenPlace {
  shift: number;
  gaps: Gap[];
}

/** Below this two edges are the same. */
const SAME = 0.01;
/** Two places this close count as one. */
const CLOSE = 0.5;

/** A box as one axis sees it. */
interface Stretch {
  start: number;
  end: number;
  low: number;
  high: number;
}

function stretch(box: Rect, axis: Axis): Stretch {
  const [x, y] = [
    [box.x, box.x + box.w],
    [box.y, box.y + box.h],
  ] as const;
  const [along, across] = axis === 'x' ? [x, y] : [y, x];
  return { start: along[0], end: along[1], low: across[0], high: across[1] };
}

const center = (s: Stretch): number => (s.start + s.end) / 2;
const covers = (outer: Stretch, inner: Stretch): boolean => outer.start <= inner.start + SAME && outer.end >= inner.end - SAME;

function drawnGap(axis: Axis, a: Stretch, b: Stretch, moved: Stretch, value = Math.round(b.start - a.end)): Gap {
  const low = Math.max(a.low, b.low);
  const high = Math.min(a.high, b.high);
  return { axis, from: a.end, to: b.start, at: low <= high ? (low + high) / 2 : (moved.low + moved.high) / 2, value, lead: null };
}

/** The boxes next to `moved` in its line, nearest first: those before it and those after it. */
function neighbours(moved: Stretch, peers: readonly Stretch[]): { before: Stretch[]; after: Stretch[]; line: Stretch[] } {
  const crossing = peers.filter((p) => p.low < moved.high - SAME && p.high > moved.low + SAME);
  const around = crossing.filter((p) => covers(p, moved));
  const room = around.reduce<Stretch | null>((least, p) => (least && least.end - least.start <= p.end - p.start ? least : p), null);
  const line = crossing.filter((p) => !around.includes(p) && (!room || covers(room, p)));
  const before = line.filter((p) => center(p) < center(moved)).sort((a, b) => b.end - a.end);
  const after = line.filter((p) => center(p) >= center(moved)).sort((a, b) => a.start - b.start);
  return { before, after, line };
}

/** The even place nearest to where `moved` is on one axis, at most `reach` away. */
export function evenPlace(movedBox: Rect, peers: readonly Rect[], axis: Axis, reach: number): EvenPlace | null {
  const moved = stretch(movedBox, axis);
  const size = moved.end - moved.start;
  const { before, after, line } = neighbours(moved, peers.map((peer) => stretch(peer, axis)));
  const at = (start: number): Stretch => ({ ...moved, start, end: start + size });
  const wide = (gap: number): boolean => Math.round(gap) >= 1;
  /** True when no other box begins or ends between two neighbours. */
  const clear = (a: Stretch, b: Stretch): boolean => !line.some((p) => p.start < b.start - SAME && p.end > a.end + SAME && (p.start > a.end + SAME || p.end < b.start - SAME));

  const places: EvenPlace[] = [];
  const [prev] = before;
  const [next] = after;
  if (prev && next) {
    const here = at(Math.round((prev.end + next.start - size) / 2));
    if (wide(here.start - prev.end) && wide(next.start - here.end)) {
      places.push({ shift: here.start - moved.start, gaps: [drawnGap(axis, prev, here, moved), drawnGap(axis, here, next, moved)] });
    }
  }
  const further = prev && before.find((p) => p !== prev && p.end <= prev.start + SAME);
  if (prev && further && clear(further, prev) && wide(prev.start - further.end)) {
    const here = at(Math.round(prev.end + prev.start - further.end));
    const known = drawnGap(axis, further, prev, moved);
    if (wide(here.start - prev.end)) places.push({ shift: here.start - moved.start, gaps: [known, drawnGap(axis, prev, here, moved, known.value)] });
  }
  const beyond = next && after.find((p) => p !== next && p.start >= next.end - SAME);
  if (next && beyond && clear(next, beyond) && wide(beyond.start - next.end)) {
    const here = at(Math.round(next.start - (beyond.start - next.end) - size));
    const known = drawnGap(axis, next, beyond, moved);
    if (wide(next.start - here.end)) places.push({ shift: here.start - moved.start, gaps: [drawnGap(axis, here, next, moved, known.value), known] });
  }

  // Halfway comes first in the list, so a place has to be clearly nearer to win over it.
  return places
    .filter((place) => Math.abs(place.shift) <= reach)
    .reduce<EvenPlace | null>((best, place) => (best && Math.abs(place.shift) >= Math.abs(best.shift) - CLOSE ? best : place), null);
}

/** The boxes to space `moved` against: what a painted container holds counts only while `moved` is in it too. */
export function peersOf(moved: Rect, still: readonly StillBox[]): StillBox[] {
  const holds = (outer: Rect, start: 'x' | 'y', size: 'w' | 'h'): boolean => outer[start] <= moved[start] && outer[start] + outer[size] >= moved[start] + moved[size];
  return still.filter(({ inside }) => !inside || (holds(inside, 'x', 'w') && holds(inside, 'y', 'h')));
}

/** What a drag snaps to: how far to go on, the guide lines met and the equal gaps. */
export interface MoveSnap {
  dx: number;
  dy: number;
  lines: { x: number[]; y: number[] };
  gaps: Gap[];
}

/**
 * Adds even spacing to the guide lines a dragged box met. On each axis the
 * nearer of the two decides, the line when they are as near, and both are
 * drawn when both hold. An axis that is not `free` stays put.
 */
export function withEvenPlaces(moved: Rect, met: Omit<MoveSnap, 'gaps'>, still: readonly StillBox[], reach: number, free: Record<Axis, boolean>): MoveSnap {
  const lined = { x: free.x ? met.dx : 0, y: free.y ? met.dy : 0 };
  const peers = peersOf(moved, still);
  const out: MoveSnap = { dx: 0, dy: 0, lines: { x: [], y: [] }, gaps: [] };
  for (const axis of ['x', 'y'] as const) {
    if (!free[axis]) continue;
    const row = axis === 'x' ? { ...moved, y: moved.y + lined.y } : { ...moved, x: moved.x + lined.x };
    const even = evenPlace(row, peers, axis, reach);
    const line = met.lines[axis].length > 0 ? lined[axis] : null;
    const shift = line !== null && (!even || Math.abs(line) <= Math.abs(even.shift) + CLOSE) ? line : (even?.shift ?? 0);
    out[axis === 'x' ? 'dx' : 'dy'] = shift;
    if (line !== null && Math.abs(line - shift) <= CLOSE) out.lines[axis] = met.lines[axis];
    if (even && Math.abs(even.shift - shift) <= CLOSE) out.gaps.push(...even.gaps);
  }
  return out;
}
