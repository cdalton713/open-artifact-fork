import type { Rect } from '@openartifactsai/design-core';
import { isLockedObject, MAX_BOARD_SIZE, MIN_BOARD_SIZE, SECTION_MAX, SECTION_MIN, type Canvas, type CanvasNote } from '@openartifactsai/design-core';

import { drawStart, guidesThrough, type SnapTargets } from './draw-snap.ts';
import { shapeRatioLocked, takesRatio } from './keep-ratio.ts';
import { isPathNote, rotatedNoteBounds } from './notes.ts';
import { noteRect } from './scene.ts';

/** A resize handle, by the sides it drags. */
export type Handle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';

/** Where a handle drag puts a rect. With `lock` it keeps the rect's proportions. */
export function resizeRect(rect: Rect, handle: Handle, dx: number, dy: number, min: number, lock: boolean): Rect {
  let { x, y, w, h } = rect;
  if (handle.includes('e')) w = Math.max(min, w + dx);
  if (handle.includes('s')) h = Math.max(min, h + dy);
  if (handle.includes('w')) w = Math.max(min, w - dx);
  if (handle.includes('n')) h = Math.max(min, h - dy);
  const horizontal = handle.includes('e') || handle.includes('w');
  const vertical = handle.includes('n') || handle.includes('s');
  const kept = lock && rect.w > 0 && rect.h > 0;
  if (kept) {
    // A corner follows the larger of the two scales; an edge scales the other side to match.
    const scale = Math.max(horizontal ? w / rect.w : 0, vertical ? h / rect.h : 0, min / rect.w, min / rect.h);
    w = rect.w * scale;
    h = rect.h * scale;
  }
  if (handle.includes('w')) x += rect.w - w;
  else if (kept && !horizontal) x += (rect.w - w) / 2;
  if (handle.includes('n')) y += rect.h - h;
  else if (kept && !vertical) y += (rect.h - h) / 2;
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/** Which edges a handle drags: -1 the near side of an axis, 1 the far one, 0 neither. */
export function handleSides(handle: Handle): { x: -1 | 0 | 1; y: -1 | 0 | 1 } {
  return { x: handle.includes('w') ? -1 : handle.includes('e') ? 1 : 0, y: handle.includes('n') ? -1 : handle.includes('s') ? 1 : 0 };
}

/** Where a handle sits on a box. */
export function handlePoint(rect: Rect, handle: Handle): { x: number; y: number } {
  const sides = handleSides(handle);
  return { x: rect.x + (rect.w * (sides.x + 1)) / 2, y: rect.y + (rect.h * (sides.y + 1)) / 2 };
}

export function unionOf(rects: readonly Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}

/** The factors a box may be scaled by on each axis. */
export interface FactorRange {
  x: [min: number, max: number];
  y: [min: number, max: number];
}

/** A box scaled by `fx`, `fy` about the point `ax`, `ay`. */
export interface Scaling {
  fx: number;
  fy: number;
  ax: number;
  ay: number;
}

const clampTo = (value: number, [min, max]: [number, number]) => Math.min(max, Math.max(min, value));

/**
 * What dragging a handle of `box` by `dx`, `dy` does to it. `keep` holds the
 * proportions: the axis further from its old size sets both at a corner, the
 * dragged one at an edge. `center` grows both sides alike.
 */
export function scalingFor(box: Rect, handle: Handle, dx: number, dy: number, options: { keep: boolean; center: boolean; range: FactorRange }): Scaling {
  const sides = handleSides(handle);
  const both = options.center ? 2 : 1;
  let fx = box.w ? (box.w + sides.x * dx * both) / box.w : 1;
  let fy = box.h ? (box.h + sides.y * dy * both) / box.h : 1;
  const { range } = options;
  if (options.keep) {
    const along = sides.x && sides.y ? (Math.abs(fx - 1) >= Math.abs(fy - 1) ? fx : fy) : sides.x ? fx : fy;
    fx = fy = clampTo(along, [Math.max(range.x[0], range.y[0]), Math.min(range.x[1], range.y[1])]);
  } else {
    fx = sides.x ? clampTo(fx, range.x) : 1;
    fy = sides.y ? clampTo(fy, range.y) : 1;
  }
  const anchor = (start: number, size: number, side: number) => (options.center || !side ? start + size / 2 : side < 0 ? start + size : start);
  return { fx, fy, ax: anchor(box.x, box.w, sides.x), ay: anchor(box.y, box.h, sides.y) };
}

/**
 * Where a span starts once scaled about `anchor`, when it ends up `size`
 * long (not always `length * factor`: sizes are rounded, some never change).
 * The end nearer the anchor lands exactly.
 */
export function scaledStart(start: number, length: number, size: number, anchor: number, factor: number): number {
  const held = length ? Math.min(1, Math.max(0, (anchor - start) / length)) : 0;
  return anchor + (start + held * length - anchor) * factor - held * size;
}

/**
 * A drag of a handle of `box`, snapped: the point under the handle lands on a
 * line within `reach`. A drag that keeps proportions snaps only the axis that
 * sets the size.
 */
export function snappedDrag(box: Rect, handle: Handle, dx: number, dy: number, keep: boolean, targets: SnapTargets, reach: number | null) {
  const sides = handleSides(handle);
  const leading = sides.x && sides.y ? (Math.abs(dx / (box.w || 1)) >= Math.abs(dy / (box.h || 1)) ? 'x' : 'y') : sides.x ? 'x' : 'y';
  const moves = { x: sides.x !== 0 && (!keep || leading === 'x'), y: sides.y !== 0 && (!keep || leading === 'y') };
  const from = handlePoint(box, handle);
  const to = drawStart(targets, { x: from.x + dx, y: from.y + dy }, reach);
  const snapped = { x: moves.x && to.snapped.x, y: moves.y && to.snapped.y };
  const at = { x: snapped.x ? to.at.x : from.x + dx, y: snapped.y ? to.at.y : from.y + dy };
  return { dx: at.x - from.x, dy: at.y - from.y, guides: guidesThrough(targets, [at], snapped) };
}

/** An artboard or note of a canvas selection being resized together. */
export interface ObjectMember {
  kind: 'board' | 'note';
  id: string;
  /** Its box before any turn. */
  rect: Rect;
  /** The upright bounds of what is drawn. */
  bounds: Rect;
}

/** The unlocked artboards and notes of a selection, with their boxes. */
export function objectMembers(canvas: Canvas, boards: readonly string[], notes: readonly string[], measured: (id: string) => { w: number; h: number } | undefined): ObjectMember[] {
  const out: ObjectMember[] = [];
  for (const id of boards) {
    const entry = canvas.boards[id];
    if (!entry || isLockedObject(entry)) continue;
    const rect = { x: entry.x, y: entry.y, w: entry.w, h: entry.h };
    out.push({ kind: 'board', id, rect, bounds: rect });
  }
  for (const id of notes) {
    const note = canvas.notes[id];
    if (!note || isLockedObject(note)) continue;
    const rect = noteRect(note, measured(id));
    out.push({ kind: 'note', id, rect, bounds: rotatedNoteBounds(note, rect) });
  }
  return out;
}

/** True when a canvas selection can only be resized with its proportions kept. */
export function objectsKeepRatio(canvas: Canvas, members: readonly ObjectMember[]): boolean {
  const notes = members.flatMap((member) => (member.kind === 'note' ? [canvas.notes[member.id]!] : []));
  if (notes.some((note) => note.rotate || note.kind === 'image' || (takesRatio(note) && note.keepRatio === true))) return true;
  const shapes = notes.filter(takesRatio);
  return notes.length === members.length && shapes.length > 0 && shapes.every(shapeRatioLocked);
}

/** Whether this drag holds the proportions. */
export function objectsDragKeeps(canvas: Canvas, members: readonly ObjectMember[], handle: Handle, keys: { shift: boolean }): boolean {
  const sides = handleSides(handle);
  return objectsKeepRatio(canvas, members) || (sides.x !== 0 && sides.y !== 0 && keys.shift);
}

/** The sides a resize of this object may leave it with; `null` when it only moves or scales its points. */
function sideLimits(canvas: Canvas, member: ObjectMember): [min: number, max: number] | null {
  if (member.kind === 'board') return canvas.boards[member.id]!.frameless ? null : [MIN_BOARD_SIZE, MAX_BOARD_SIZE];
  const note = canvas.notes[member.id]!;
  if (note.kind === 'section') return [SECTION_MIN, SECTION_MAX];
  if (note.kind === 'rect' || note.kind === 'oval' || note.kind === 'image' || (note.kind === 'pen' && !note.points?.length)) return [16, Infinity];
  return null;
}

/** The keys of `next` that differ from what `from` holds (or, for a key it lacks, from `drawn`). */
function changed<T extends object>(from: T, next: Record<string, number>, drawn: Record<string, number>): T {
  const patch = Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== Math.round((from as Record<string, number>)[key] ?? drawn[key]!)));
  return Object.keys(patch).length ? { ...from, ...patch } : from;
}

/**
 * The canvas after dragging a handle of the box around `members` by `dx`,
 * `dy`: each keeps its place in that box, and takes its new size if it has one
 * to take. `canvas` is the one the drag started from.
 */
export function resizeObjects(canvas: Canvas, members: readonly ObjectMember[], handle: Handle, dx: number, dy: number, keys: { shift: boolean; alt: boolean }): Canvas {
  if (!members.length) return canvas;
  const box = unionOf(members.map((member) => member.bounds));
  const range: FactorRange = { x: [Math.min(box.w, 8) / (box.w || 1), Infinity], y: [Math.min(box.h, 8) / (box.h || 1), Infinity] };
  for (const member of members) {
    const limits = sideLimits(canvas, member);
    if (!limits) continue;
    const bound = (side: [number, number], size: number) => {
      if (!size) return;
      side[0] = Math.max(side[0], Math.min(size, limits[0]) / size);
      side[1] = Math.min(side[1], Math.max(size, limits[1]) / size);
    };
    bound(range.x, member.rect.w);
    bound(range.y, member.rect.h);
  }
  const keep = objectsDragKeeps(canvas, members, handle, keys);
  const { fx, fy, ax, ay } = scalingFor(box, handle, dx, dy, { keep, center: keys.alt, range });

  const boards = { ...canvas.boards };
  const notes = { ...canvas.notes };
  let moved = false;
  for (const member of members) {
    const { rect } = member;
    const sized = sideLimits(canvas, member) !== null;
    const w = sized ? rect.w * fx : rect.w;
    const h = sized ? rect.h * fy : rect.h;
    const note: CanvasNote | undefined = member.kind === 'note' ? canvas.notes[member.id]! : undefined;
    const x = note?.rotate ? ax + (rect.x + rect.w / 2 - ax) * fx - w / 2 : scaledStart(rect.x, rect.w, w, ax, fx);
    const y = note?.rotate ? ay + (rect.y + rect.h / 2 - ay) * fy - h / 2 : scaledStart(rect.y, rect.h, h, ay, fy);
    const next: Record<string, number> = { x: Math.round(x), y: Math.round(y), ...(sized ? { w: Math.round(w), h: Math.round(h) } : {}) };
    if (!note) {
      const entry = canvas.boards[member.id]!;
      const after = changed(entry, next, { ...rect });
      moved ||= after !== entry;
      boards[member.id] = after;
      continue;
    }
    let after: CanvasNote;
    if (isPathNote(note) && note.points?.length) {
      // Its points count from `x`,`y`, so scaling both keeps the stroke in place.
      const points = note.points.map(([px, py]): [number, number] => [Math.round(px * fx), Math.round(py * fy)]);
      after = changed(note, { x: Math.round(ax + (note.x - ax) * fx), y: Math.round(ay + (note.y - ay) * fy) }, { ...rect });
      if (points.some(([px, py], i) => px !== Math.round(note.points![i]![0]) || py !== Math.round(note.points![i]![1]))) after = { ...after, points };
    } else {
      after = changed(note, next, { ...rect });
    }
    moved ||= after !== note;
    notes[member.id] = after;
  }
  return moved ? { ...canvas, boards, notes } : canvas;
}
