/** Room for one more step, or for one fewer, among steps that stand in some order: where each goes so that the order still shows. */

import type { Rect } from '../edit.ts';
import type { Room } from '../off-slide.ts';
import { middleOf, type Point } from './guess-marks.ts';

/** How much of a step the next one may cover and still count as beside it. */
const OVERLAP = 0.4;
/** Two places closer than this part of a step's size are the same. */
const SAME = 0.1;
const MOST_GROWTH = 1.4;
/** Below this the steps of a grid get too small to be worth keeping its shape. */
const LEAST_GRID = 0.85;
/** How far apart steps of a tree stay, as a part of their size. */
const APART = 1.05;
/** How far apart steps on a ring stay, as a part of their size. */
const CLEAR = 1.1;

type Axis = 'x' | 'y';
const lengthOn = (axis: Axis): 'w' | 'h' => (axis === 'x' ? 'w' : 'h');
const other = (axis: Axis): Axis => (axis === 'x' ? 'y' : 'x');
const middleOn = (box: Rect, axis: Axis): number => box[axis] + box[lengthOn(axis)] / 2;
const boxOn = (axis: Axis, start: number, length: number, cross: number, thick: number): Rect =>
  axis === 'x' ? { x: start, y: cross, w: length, h: thick } : { x: cross, y: start, w: thick, h: length };

export const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
};

const range = (count: number): number[] => Array.from({ length: count }, (_, i) => i);
const near = (a: number, b: number, size: number): boolean => Math.abs(a - b) <= size * SAME;

/** Where the `i`th of `count` steps stands across the line they go along: level, by turns, or as on a stair. */
function crossPlaces(at: readonly number[], thick: number): ((i: number, count: number) => number) | null {
  const [first, last] = [at[0]!, at.at(-1)!];
  if (at.every((value) => near(value, first, thick))) return () => first;
  if (at.length > 2 && at.every((value, i) => near(value, at[i % 2]!, thick))) return (i) => at[i % 2]!;
  if (at.every((value, i) => near(value, first + ((last - first) * i) / (at.length - 1), thick))) return (i, count) => (count === 1 ? first : first + ((last - first) * i) / (count - 1));
  return null;
}

export interface Row {
  axis: Axis;
  gap: number;
}

/** Whether steps differ in where, across the line they go along, their words are: over a time line for one, under it for the next. */
export function takesTurns(boxes: readonly Rect[], words: readonly Rect[]): boolean {
  const row = rowOf(boxes, { axis: 'x', gap: 0 });
  if (!row || boxes.length < 2) return false;
  const cross = other(row.axis);
  const off = boxes.map((box, i) => middleOn(words[i]!, cross) - middleOn(box, cross));
  return off.some((value, i) => !near(value, off[0]!, boxes[i]![lengthOn(cross)]));
}

/** The way steps follow each other along a line, or null when they do not. A single one goes along `usual`. */
export function rowOf(boxes: readonly Rect[], usual: Row): Row | null {
  if (boxes.length < 2) return usual;
  for (const axis of ['x', 'y'] as const) {
    const length = lengthOn(axis);
    const gaps = boxes.slice(1).map((box, i) => box[axis] - boxes[i]![axis] - boxes[i]![length]);
    if (gaps.every((gap, i) => gap > -OVERLAP * Math.min(boxes[i]![length], boxes[i + 1]![length]))) return { axis, gap: median(gaps) };
  }
  return null;
}

/**
 * Steps along a line. `order` tells which of the old boxes gives each its size. They keep their size while they fit in
 * the room, and give and take when they filled it. `firm` keeps the gap, since lines run through it. `level` keeps each
 * where its own box is across the line.
 */
export function alongRow(boxes: readonly Rect[], order: readonly number[], room: Room, usual: Row, { firm, level }: { firm: boolean; level: boolean }): Rect[] | null {
  const row = rowOf(boxes, usual);
  if (!row) return null;
  const { axis } = row;
  const [length, thickness, cross] = [lengthOn(axis), lengthOn(other(axis)), other(axis)];
  const thick = median(boxes.map((box) => box[thickness]));
  const places = level ? null : crossPlaces(boxes.map((box) => middleOn(box, cross)), thick);
  if (!places && !level) return null;
  const whole = room[length];
  const [first, last] = [boxes[0]![axis], boxes.at(-1)![axis] + boxes.at(-1)![length]];
  const margin = Math.max(0, Math.min(first, whole - last));
  const open = Math.max(last - first, whole - 2 * Math.min(margin, 8));
  const sizes = order.map((i) => boxes[i]![length]);
  const taken = sizes.reduce((sum, size) => sum + size, 0);
  const between = order.length - 1;
  let gap = row.gap;
  if (!firm && gap > 0 && between && taken + gap * between > open) gap = Math.max(Math.min(gap, open / order.length / 12), Math.min(gap, (open - taken) / between));
  const total = taken + gap * between;
  const filled = last - first >= whole * 0.9;
  const scale = total > open ? open / total : filled ? Math.min(MOST_GROWTH, (last - first) / total) : 1;
  const span = total * scale;
  const centered = filled || Math.abs(first - (whole - last)) <= whole * 0.02;
  let at = centered ? (first + last - span) / 2 : first;
  at = Math.max(Math.min(at, whole - margin - span, Math.max(first, whole - span)), Math.min(first, 0));
  return order.map((i, k) => {
    const box = boxes[i]!;
    const start = at;
    at += (sizes[k]! + gap) * scale;
    return boxOn(axis, start, sizes[k]! * scale, places ? places(k, order.length) - box[thickness] / 2 : box[cross], box[thickness]);
  });
}

/** Steps in rows and columns, filled along the rows, or there and back. */
export function inGrid(boxes: readonly Rect[], count: number, room: Room): Rect[] | null {
  const n = boxes.length;
  const { w, h } = boxes[0]!;
  if (n < 3 || !boxes.every((box) => near(box.w, w, w) && near(box.h, h, h))) return null;
  const rows: Rect[][] = [];
  for (const box of boxes) {
    const row = rows.at(-1);
    if (row && near(row[0]!.y, box.y, h)) row.push(box);
    else rows.push([box]);
  }
  const [top] = rows;
  const across = top!.length;
  if (rows.length < 2 || across < 2 || rows.slice(0, -1).some((row) => row.length !== across) || rows.at(-1)!.length > across) return null;
  const left = Math.min(...top!.map((box) => box.x));
  const pitch = { x: (Math.max(...top!.map((box) => box.x)) - left) / (across - 1), y: (rows.at(-1)![0]!.y - top![0]!.y) / (rows.length - 1) };
  const back = rows[1]!.length > 1 && rows[1]![0]!.x > rows[1]![1]!.x;
  const lastRow = rows.at(-1)!;
  const centered = lastRow.length < across && !near(Math.min(...lastRow.map((box) => box.x)), left, w) && !back;
  const place = (row: number, i: number, inRow: number): number => {
    const column = back && row % 2 ? across - 1 - i : i;
    return left + (column + (centered ? (across - inRow) / 2 : 0)) * pitch.x;
  };
  const expected = rows.every((row, r) => row.every((box, i) => near(box.x, place(r, i, row.length), w) && near(box.y, top![0]!.y + r * pitch.y, h)));
  if (!expected) return null;
  const down = Math.ceil(count / across);
  const needed = (down - 1) * pitch.y + h;
  const start = top![0]!.y;
  const free = Math.max(room.h - Math.min(start, 8), lastRow[0]!.y + h) - Math.min(start, 8);
  const scale = Math.min(1, free / needed);
  if (scale < LEAST_GRID) return null;
  const y0 = Math.max(Math.min(start, Math.min(start, 8) + free - needed * scale), 0);
  return range(count).map((i) => {
    const row = Math.floor(i / across);
    const inRow = Math.min(across, count - row * across);
    return { x: place(row, i % across, inRow), y: y0 + row * pitch.y * scale, w, h: h * scale };
  });
}

/** The most two steps may come to cover each other, as a part of their size: under 1 they do. */
function clearance(points: readonly Point[], { w, h }: Room): number {
  const n = points.length;
  return Math.min(...points.map(([x, y], i) => {
    const [x2, y2] = points[(i + 1) % n]!;
    return Math.max(Math.abs(x2 - x) / w, Math.abs(y2 - y) / h);
  }));
}

/** Steps around a middle, `core` when something stands there, evenly and all the way round. */
export function onRing(boxes: readonly Rect[], count: number, core?: Rect): Rect[] | null {
  const n = boxes.length;
  const points = boxes.map(middleOf);
  const { w, h } = boxes[0]!;
  if (n < 2 || !boxes.every((box) => near(box.w, w, w) && near(box.h, h, h))) return null;
  const middle: Point = core ? middleOf(core) : [points.reduce((sum, [x]) => sum + x, 0) / n, points.reduce((sum, [, y]) => sum + y, 0) / n];
  const away = points.map(([x, y]): Point => [x - middle[0], y - middle[1]]);
  const [rx, ry] = radii(away);
  if (!rx || !ry || away.some(([x, y]) => Math.abs(Math.hypot(x / rx, y / ry) - 1) > 0.2)) return null;
  const turns = away.map(([x, y]) => Math.atan2(y / ry, x / rx));
  const step = (a: number, b: number): number => ((b - a) / (2 * Math.PI) + 2) % 1;
  const steps = turns.map((turn, i) => step(turn, turns[(i + 1) % n]!));
  const clockwise = steps[0]! <= 0.5;
  if (steps.some((part) => Math.abs((clockwise ? part : 1 - part) - 1 / n) > 0.4 / n)) return null;
  const next = range(count).map((i): Point => {
    const turn = turns[0]! + ((clockwise ? 1 : -1) * i * 2 * Math.PI) / count;
    return [middle[0] + rx * Math.cos(turn), middle[1] + ry * Math.sin(turn)];
  });
  const size = count === 1 ? 1 : Math.min(1, clearance(next, { w, h }) / Math.min(CLEAR, clearance(points, { w, h })));
  return next.map(([x, y]) => ({ x: x - (w * size) / 2, y: y - (h * size) / 2, w: w * size, h: h * size }));
}

/** The half axes of the ellipse through points around a middle; those of a circle when they do not tell more. */
function radii(points: readonly Point[]): [number, number] {
  const mean = points.reduce((sum, [x, y]) => sum + Math.hypot(x, y), 0) / points.length;
  let [xx, xy, yy, x1, y1] = [0, 0, 0, 0, 0];
  for (const [x, y] of points) {
    const [a, b] = [(x / mean) ** 2, (y / mean) ** 2];
    xx += a * a;
    xy += a * b;
    yy += b * b;
    x1 += a;
    y1 += b;
  }
  const det = xx * yy - xy * xy;
  const [u, v] = [(x1 * yy - y1 * xy) / det, (y1 * xx - x1 * xy) / det];
  return points.length > 2 && Math.abs(det) > 1e-6 && u > 0.05 && v > 0.05 ? [mean / Math.sqrt(u), mean / Math.sqrt(v)] : [mean, mean];
}

export interface Branch {
  /** Which of the old boxes gives the step its size and stands for its level. */
  like: number;
  steps: readonly Branch[];
}

const leavesOf = (branch: Branch): number => Math.max(1, branch.steps.reduce((sum, step) => sum + leavesOf(step), 0));

/** The steps of a tree, a level to a row or a column. `levels` holds the old boxes by level, each in its order. */
export function asTree(boxes: readonly Rect[], levels: ReadonlyArray<readonly number[]>, roots: readonly Branch[], room: Room): Rect[] | null {
  if (levels.length < 2) return null;
  const levelAt = (axis: Axis): number[] => levels.map((level) => median(level.map((i) => middleOn(boxes[i]!, axis))));
  const steady = (axis: Axis): boolean => {
    const at = levelAt(axis);
    const forward = Math.sign(at[1]! - at[0]!);
    return (
      levels.every((level, d) => level.every((i) => near(middleOn(boxes[i]!, axis), at[d]!, boxes[i]![lengthOn(axis)] * 2))) &&
      at.every((value, d) => d === 0 || Math.sign(value - at[d - 1]!) === forward)
    );
  };
  const axis = (['y', 'x'] as const).find(steady);
  if (!axis) return null;
  const cross = other(axis);
  const width = lengthOn(cross);
  const at = levelAt(axis);
  const deepest = levels.at(-1)!.length > 1 ? levels.at(-1)! : levels.find((level) => level.length > 1);
  const widest = Math.max(...boxes.map((box) => box[width]));
  const rows = deepest?.map((i) => middleOn(boxes[i]!, cross)) ?? [];
  if (rows.some((value, i) => i > 0 && value <= rows[i - 1]!)) return null;
  const usual = rows.length > 1 ? median(rows.slice(1).map((value, i) => value - rows[i]!)) : widest * 1.15;
  const count = roots.reduce((sum, root) => sum + leavesOf(root), 0);
  const space = room[width] - 16;
  const whole = count > 1 ? (space - widest) / (count - 1) : usual;
  const fits = whole >= widest * APART ? whole : space / (count - 1 + 1 / APART);
  const pitch = Math.max(Math.min(usual, fits), 1);
  const scale = Math.min(1, pitch / (widest * APART));
  const old = levels[0]!.map((i) => middleOn(boxes[i]!, cross));
  const center = (old[0]! + old.at(-1)!) / 2;
  const half = ((count - 1) * pitch + widest * scale) / 2;
  const middle = Math.max(half, Math.min(center, room[width] - half));
  const placed: Rect[] = [];
  const put = (list: readonly Branch[], depth: number, from: number): number[] | null => {
    let leaf = from;
    const found: number[] = [];
    for (const branch of list) {
      const mine = placed.length;
      const like = boxes[branch.like]!;
      placed.push(like);
      const below = put(branch.steps, depth + 1, leaf);
      const along = at[depth];
      if (!below || along === undefined) return null;
      const c = below.length ? (below[0]! + below.at(-1)!) / 2 : middle + (leaf - (count - 1) / 2) * pitch;
      placed[mine] = boxOn(cross, c - (like[width] * scale) / 2, like[width] * scale, along - like[lengthOn(axis)] / 2, like[lengthOn(axis)]);
      found.push(c);
      leaf += leavesOf(branch);
    }
    return found;
  };
  return put(roots, 0, 0) ? placed : null;
}
