/**
 * Members of a row, column or grid when the box around several elements is
 * dragged. They stay where the flow puts them and only their own size
 * changes, as long as that leaves the sides away from the pointer in place;
 * otherwise they leave their containers, and nothing else on the slide moves.
 */

import {
  isAncestorPath,
  isTextual,
  nodeAt,
  patchNodeStyle,
  pathKey,
  pxValue,
  samePath,
  type NodePath,
  type Rect,
  type Slide,
} from '@openartifactsai/slides-core';
import { shiftPaths, unionRect, uprightBounds, type Handle } from '../components/stage/geometry.ts';
import type { ResizeMember } from './multi-resize.ts';

/**
 * How a flow element breaks out of its container when a resize would move
 * it: the element and the siblings its leaving would move are pinned where
 * they are, and the container keeps its size, so nothing else on the slide
 * moves.
 */
export interface FlowBreakout {
  /** The container's path (empty for the slide itself). */
  container: NodePath;
  /** The container's size, kept once its children leave (null for the slide). */
  size: { w: number; h: number } | null;
  /** The siblings the element's leaving would move, where they are now. */
  pushed: { path: NodePath; rect: Rect }[];
}

/** Pins elements on the slide at `rects`; the first `pushed` of them under the rest. */
export type Pin = (slide: Slide, paths: readonly NodePath[], rects: readonly Rect[], pushed?: number) => { slide: Slide; paths: NodePath[] };

/** The slide with some elements out of the flow, and where the elements asked about are now. */
export interface LeftFlow {
  slide: Slide;
  items: ResizeMember[];
  paths: NodePath[];
}

/** Takes the members that have a plan out of the flow, with `paths` followed to their new places. */
export function leaveFlow(slide: Slide, items: readonly ResizeMember[], paths: readonly NodePath[], plans: ReadonlyMap<string, FlowBreakout>, pin: Pin): LeftFlow {
  const leaving = items.filter(({ path }) => plans.has(pathKey(path)));
  const containers = new Map<string, FlowBreakout & { members: ResizeMember[] }>();
  for (const member of leaving) {
    const plan = plans.get(pathKey(member.path))!;
    const key = pathKey(plan.container);
    const known = containers.get(key) ?? { ...plan, pushed: [], members: [] };
    const more = plan.pushed.filter(({ path }) => ![...leaving, ...known.pushed].some((other) => samePath(other.path, path)));
    containers.set(key, { ...known, pushed: [...known.pushed, ...more], members: [...known.members, member] });
  }
  const groups = [...containers.values()].sort((a, b) => b.container.length - a.container.length);

  const now = new Map<string, NodePath>();
  for (const path of [...items.map((item) => item.path), ...paths, ...groups.flatMap(({ container, pushed }) => [container, ...pushed.map((p) => p.path)])]) now.set(pathKey(path), path);
  const at = (path: NodePath): NodePath => now.get(pathKey(path))!;
  let next = slide;
  for (const { container, size, pushed, members } of groups) {
    if (size) next = patchNodeStyle(next, at(container), { width: pxValue(size.w), height: pxValue(size.h) });
    const out = [...pushed, ...members].map(({ path }) => at(path));
    const pinned = pin(next, out, [...pushed, ...members].map(({ rect }) => rect), pushed.length);
    next = pinned.slide;
    const under = pinned.paths[0]![0]! < next.children.length - out.length ? pinned.paths[0]![0]! : null;
    for (const [key, path] of now) {
      const own = out.findIndex((gone) => samePath(gone, path) || isAncestorPath(gone, path));
      if (own >= 0) {
        now.set(key, [...pinned.paths[own]!, ...path.slice(out[own]!.length)]);
        continue;
      }
      const [first = 0, ...rest] = shiftPaths([path], out)[0]!;
      now.set(key, path.length ? [under !== null && first >= under ? first + pushed.length : first, ...rest] : path);
    }
  }
  for (const { path } of leaving) {
    const before = nodeAt(slide, path)!;
    // The height of a table, and of text without one, is up to what is inside.
    if (before.kind === 'table' || (isTextual(before) && !before.style.height)) next = patchNodeStyle(next, at(path), { height: undefined });
  }
  return {
    slide: next,
    items: items.map((item) => (leaving.includes(item) ? { path: at(item.path), rect: item.rect } : { ...item, path: at(item.path) })),
    paths: paths.map(at),
  };
}

/** Whether the flow left the sides a drag of `handle` does not move where they were: of all the members together, and of those in each container within it. */
export function flowStays(before: readonly ResizeMember[], after: readonly ResizeMember[], handle: Handle, tolerance = 1): boolean {
  const kept = (was: number, wasSize: number, is: number, size: number, h: number): boolean => h === 0 || Math.abs(h < 0 ? is + size - was - wasSize : is - was) <= tolerance;
  const aligned = (was: Rect | null, is: Rect | null): boolean => !was || !is || (kept(was.x, was.w, is.x, is.w, handle.hx) && kept(was.y, was.h, is.y, is.h, handle.hy));
  const around = (members: readonly ResizeMember[]): Rect | null => unionRect(members.map(({ rect, rotation = 0 }) => uprightBounds({ ...rect, rotation })));
  if (!aligned(around(before), around(after))) return false;
  const containers = new Set(before.filter(({ host }) => host).map(({ path }) => pathKey(path.slice(0, -1))));
  return [...containers].every((container) => {
    // Counted from the side of the container that a drag of this handle leaves alone.
    const within = (members: readonly ResizeMember[]): Rect | null => {
      const own = members.filter(({ path }) => pathKey(path.slice(0, -1)) === container);
      const box = around(own);
      const host = own[0]?.host;
      return box && host ? { ...box, x: box.x - host.x - (handle.hx < 0 ? host.w : 0), y: box.y - host.y - (handle.hy < 0 ? host.h : 0) } : null;
    };
    return aligned(within(before), within(after));
  });
}
