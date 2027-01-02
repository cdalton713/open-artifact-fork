/**
 * The frame of a manual group of pinned members: just around them, on whole
 * pixels, held by its top left corner. Members count their offsets from it,
 * so a change of frame writes them anew where they are drawn already.
 */

import { connectorBounds } from './connectors.ts';
import { innerOffset, patchStyle, pinnedRectIn, pinnedRectOf, pxValue, removeNodes, rotationOf, round2, translateConnector, updateNodeAt, type Rect, type StylePatch } from './edit.ts';
import { nodeAt, pathKey, samePath, type NodePath } from './ids.ts';
import { SLIDE_HEIGHT, SLIDE_WIDTH } from './limits.ts';
import { boxPaints, isPinned, type BoxNode, type Slide, type SlideNode, type StyleMap } from './model.ts';
import type { Room } from './off-slide.ts';

/** The box of the element at a path as drawn, in its host's coordinates, for one whose style does not say all of it. */
export type DrawnRect = (path: NodePath) => Rect | null;

const page = (): Rect => ({ x: 0, y: 0, w: SLIDE_WIDTH, h: SLIDE_HEIGHT });

/** The box children of `path` count their offsets from, in its own host's coordinates. */
function hostBox(slide: Slide, path: NodePath, drawn?: DrawnRect): Rect {
  const node = path.length ? nodeAt(slide, path) : undefined;
  if (!node) return page();
  const above = hostBox(slide, path.slice(0, -1), drawn);
  return (isPinned(node) ? pinnedRectIn(node, above.w, above.h) : null) ?? drawn?.(path) ?? page();
}

/** The box around `rects` on whole pixels, or null when one is unknown. */
function boundsOf(rects: ReadonlyArray<Rect | null>): Rect | null {
  const known = rects.filter((r) => r !== null);
  if (!known.length || known.length < rects.length) return null;
  const x = Math.floor(Math.min(...known.map((r) => r.x)));
  const y = Math.floor(Math.min(...known.map((r) => r.y)));
  const side = (start: number, ends: number[]): number => Math.max(1, Math.ceil(round2(Math.max(...ends) - start)));
  return { x, y, w: side(x, known.map((r) => r.x + r.w)), h: side(y, known.map((r) => r.y + r.h)) };
}

/** An offset of the node at `path` as the format keeps it there. */
export function offsetAt(path: NodePath, px: number): string {
  return path.length > 1 ? innerOffset(px) : pxValue(px);
}

function frameStyle(path: NodePath, frame: Rect): StylePatch {
  return { position: 'absolute', left: offsetAt(path, frame.x), top: offsetAt(path, frame.y), width: pxValue(frame.w), height: pxValue(frame.h), right: undefined, bottom: undefined };
}

/** A member at `rect` once its offsets count from `to` instead of a `host.w` × `host.h` box. A size its text gives it stays unwritten. */
function rehost(node: SlideNode, path: NodePath, rect: Rect, host: Rect, to: { x: number; y: number }): SlideNode {
  if (node.kind === 'connector') return translateConnector(node, -to.x, -to.y, host.w, host.h, true);
  const { left, right, width, top, bottom, height } = node.style;
  const size = (written: string | undefined, start: string | undefined, end: string | undefined, length: number): string | undefined =>
    written?.endsWith('%') || (!written && start && end) ? pxValue(length) : written;
  const style: StyleMap = patchStyle(node.style, {
    left: offsetAt(path, round2(rect.x - to.x)), top: offsetAt(path, round2(rect.y - to.y)), right: undefined, bottom: undefined,
    width: size(width, left, right, rect.w), height: size(height, top, bottom, rect.h),
  });
  return { ...node, style } as SlideNode;
}

/** Where a member is, in the box its offsets count from: as its style says, with a size it does not say as drawn. */
export function memberRect(node: SlideNode, host: Room, drawn?: () => Rect | null | undefined): Rect | null {
  if (node.kind === 'connector') return connectorBounds(node, host.w, host.h);
  const said = pinnedRectIn(node, host.w, host.h);
  if (said) return said;
  const seen = drawn?.();
  if (!seen) return null;
  const style: StyleMap = { ...node.style, width: node.style.width ?? pxValue(seen.w), height: node.style.height ?? pxValue(seen.h) };
  return pinnedRectIn({ ...node, style } as SlideNode, host.w, host.h) ?? seen;
}

interface Framed {
  node: BoxNode;
  /** The box the members' offsets count from now, where the group is. */
  frame: Rect;
  members: Rect[];
}

/** The group at `path` with the rects of its members, when all of them are pinned and known. */
function framed(slide: Slide, path: NodePath, drawn?: DrawnRect): Framed | null {
  const node = path.length ? nodeAt(slide, path) : undefined;
  if (node?.kind !== 'box' || !node.group || !node.children.length || !node.children.every(isPinned)) return null;
  const host = hostBox(slide, path.slice(0, -1), drawn);
  // An unplaced group is not a host of its own: its members still count from the box it is in.
  const frame = isPinned(node) ? (pinnedRectIn(node, host.w, host.h) ?? drawn?.(path)) : { ...host, x: 0, y: 0 };
  if (!frame) return null;
  const members = node.children.map((child, i) => memberRect(child, frame, () => drawn?.([...path, i])));
  return members.every((r) => r !== null) ? { node, frame, members } : null;
}

/** The group at `path` with its frame just around its members. */
function fitted(slide: Slide, path: NodePath, { node, frame, members }: Framed): Slide {
  const around = boundsOf(members.map((r) => ({ ...r, x: r.x + frame.x, y: r.y + frame.y })))!;
  const inner = { ...around, x: around.x - frame.x, y: around.y - frame.y };
  const settled = pinnedRectOf(node);
  if (settled && !inner.x && !inner.y && inner.w === settled.w && inner.h === settled.h) return slide;
  // A turned group turns about its middle, which moves with its frame.
  const turn = (rotationOf(node) * Math.PI) / 180;
  const off = { x: inner.x + inner.w / 2 - frame.w / 2, y: inner.y + inner.h / 2 - frame.h / 2 };
  const x = round2(around.x + off.x * Math.cos(turn) - off.y * Math.sin(turn) - off.x);
  const y = round2(around.y + off.x * Math.sin(turn) + off.y * Math.cos(turn) - off.y);
  return updateNodeAt(slide, path, () => ({
    ...node,
    style: patchStyle(node.style, frameStyle(path, { x, y, w: inner.w, h: inner.h })),
    children: node.children.map((child, i) => rehost(child, [...path, i], members[i]!, frame, inner)),
  }));
}

/**
 * Brings the frame of the group at `path` back to just around its members,
 * after they were grouped or one was moved, resized or removed, and then
 * the frames of the groups it is in where they no longer fit. A group with
 * a background or border of its own keeps the size that has.
 */
export function refitGroup(slide: Slide, path: NodePath, drawn?: DrawnRect): Slide {
  let next = slide;
  for (let depth = path.length; depth > 0; depth -= 1) {
    const at = path.slice(0, depth);
    const found = framed(next, at, drawn);
    if (!found || boxPaints(found.node.style)) continue;
    const { frame } = found;
    const around = boundsOf(found.members)!;
    const fits = !around.x && !around.y && around.w === Math.ceil(frame.w) && around.h === Math.ceil(frame.h);
    if (depth === path.length || !fits) next = fitted(next, at, found);
  }
  return next;
}

/** Lets the group at `path` cover its whole host with its members where they are, so that they keep their places once it is taken away. */
export function spreadGroup(slide: Slide, path: NodePath, drawn?: DrawnRect): Slide {
  const found = framed(slide, path, drawn);
  if (!found || !isPinned(found.node)) return slide;
  const { node, frame, members } = found;
  const host = hostBox(slide, path.slice(0, -1), drawn);
  return updateNodeAt(slide, path, () => ({
    ...node,
    style: patchStyle(node.style, frameStyle(path, { x: 0, y: 0, w: host.w, h: host.h })),
    children: node.children.map((child, i) => rehost(child, [...path, i], members[i]!, frame, { x: -frame.x, y: -frame.y })),
  }));
}

/** Refits the groups that hold the nodes at `paths`. */
export function refitAround(slide: Slide, paths: readonly NodePath[], drawn?: DrawnRect): Slide {
  const groups = new Map(paths.map((path) => [pathKey(path.slice(0, -1)), path.slice(0, -1)]));
  return [...groups.values()].reduce((next, group) => refitGroup(next, group, drawn), slide);
}

/** Where the node at `path` was before the nodes at `gone` were taken out. */
function beforeRemoval(gone: readonly NodePath[], path: NodePath): NodePath {
  const at: number[] = [];
  for (const index of path) {
    const missing = gone.filter((p) => samePath(p.slice(0, -1), at)).map((p) => p.at(-1)!).sort((a, b) => a - b);
    at.push(missing.reduce((i, place) => (place <= i ? i + 1 : i), index));
  }
  return at;
}

/** Where the node at `path` was before the siblings at `taken`, in document order, became the group at `group`. */
export function beforeGrouping(taken: readonly NodePath[], group: NodePath, path: NodePath): NodePath {
  const member = path.length > group.length && samePath(path.slice(0, group.length), group) ? taken[path[group.length]!] : undefined;
  return member ? [...member, ...path.slice(group.length + 1)] : beforeRemoval(taken.slice(1), path);
}

/** Takes the nodes at `paths` out and refits the groups they were in. */
export function removeMembers(slide: Slide, paths: readonly NodePath[], drawn?: DrawnRect): Slide {
  const gone = paths.filter((path) => !paths.some((other) => other.length < path.length && samePath(other, path.slice(0, other.length))));
  const after = (path: NodePath): NodePath =>
    path.map((index, depth) => index - gone.filter((p) => p.length === depth + 1 && samePath(p.slice(0, -1), path.slice(0, depth)) && p[depth]! < index).length);
  return refitAround(removeNodes(slide, gone), gone.map((path) => [...after(path.slice(0, -1)), 0]), drawn && ((path) => drawn(beforeRemoval(gone, path))));
}
