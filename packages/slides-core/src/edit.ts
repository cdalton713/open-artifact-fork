/**
 * Immutable edits of a slide.
 *
 * Every function takes a slide (or node) and returns a new one; nothing is
 * mutated in place, so the editor's store can keep old slides for undo and
 * compare by reference. Paths are child-index paths from the section
 * (`[]` is the section itself, see ids.ts).
 */

import { cellPictures } from './cell-pictures.ts';
import { chartCellCount } from './charts/markup.ts';
import { connectorBounds, stretchConnector } from './connectors.ts';
import { INHERITED_TEXT_PROPERTIES } from './css/properties.ts';
import { formatTransform, parseTransform } from './css/values.ts';
import { isValidId, nodeAt, slideElementIds, type NodePath } from './ids.ts';
import { unlockedCopy } from './locks.ts';
import {
  boxPaints,
  isPinned,
  isUnder,
  isSpacer,
  editTextSubject,
  labelProperty,
  textSubject,
  type BoxNode,
  type ConnectorNode,
  type Coord,
  type Crop,
  type ImageNode,
  type SvgNode,
  type ListNode,
  type Marks,
  type Run,
  type Slide,
  type SlideNode,
  type StyleMap,
  type TableCell,
  type TableNode,
  type TableRow,
  type TextBoxNode,
  type TextDirection,
  type TextNode,
  type VideoSpec,
} from './model.ts';
import type { VideoLink } from '@openartifactsai/protocol/video-links';
import { hasPickedHighlight, highlightInInk } from './highlight.ts';
import { dropLineLook } from './line-looks.ts';
import { isBulletMarker, numberMarker } from './list-markers.ts';
import { cleanMarks, cutText, hasMark, normalizeRuns, plainRuns, withMark, withUnderline } from './text.ts';
import { collapseSides, paddingSides, px } from './css/values.ts';
import { isAllBold, setNodeBold } from './weight-marks.ts';
import { LIMITS, SLIDE_HEIGHT, SLIDE_WIDTH, TEXT_DEFAULTS } from './limits.ts';
import { removeTableLines, reorderTableLines, tableLineCount, withWidthAdded } from './table-lines.ts';
import { buildTableSpanGrid, visualBoxOfCell } from './table-spans.ts';
import { FARTHEST, SLIDE_ROOM, pinnedSpan, plainPx, type Room } from './off-slide.ts';
import { sharedMotion, takenInto, takenOutOf, withoutMotion } from './timing.ts';

/** A style change: a value sets, `undefined` removes. */
export type StylePatch = { [K in keyof StyleMap]?: string | undefined };

/** A box on the canvas in slide pixels. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/* -------------------------------------------------------------------------- */
/* Styles                                                                      */
/* -------------------------------------------------------------------------- */

/** Applies a patch to a style map (`undefined` removes the property). */
export function patchStyle(style: StyleMap, patch: StylePatch): StyleMap {
  const next: StyleMap = { ...style };
  for (const [key, value] of Object.entries(patch) as [keyof StyleMap, string | undefined][]) {
    if (value === undefined || value === '') delete next[key];
    else next[key] = value;
  }
  return next;
}

/** Rounds to at most two decimals, the precision the files keep. */
export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** `12px` from a number. */
export function pxValue(value: number): string {
  return `${round2(value)}px`;
}

/* -------------------------------------------------------------------------- */
/* Tree                                                                        */
/* -------------------------------------------------------------------------- */

/** The children array a node holds (`box`), or undefined. */
function childrenOf(node: SlideNode): SlideNode[] | undefined {
  return node.kind === 'box' ? node.children : undefined;
}

/** Rebuilds the child list at `parent` with `fn`. `[]` is the section. */
export function updateChildren(slide: Slide, parent: NodePath, fn: (children: SlideNode[]) => SlideNode[]): Slide {
  if (parent.length === 0) return { ...slide, children: fn(slide.children) };
  return updateNodeAt(slide, parent, (node) => {
    const children = childrenOf(node);
    if (!children) return node;
    return { ...(node as BoxNode), children: fn(children) };
  });
}

/** Replaces the node at `path` with `fn(node)`. Unknown paths return the slide unchanged. */
export function updateNodeAt(slide: Slide, path: NodePath, fn: (node: SlideNode) => SlideNode): Slide {
  if (path.length === 0) return slide;
  const walk = (children: SlideNode[], depth: number): SlideNode[] | null => {
    const index = path[depth]!;
    const node = children[index];
    if (!node) return null;
    let next: SlideNode;
    if (depth === path.length - 1) {
      next = fn(node);
      if (next === node) return null;
    } else {
      const inner = childrenOf(node);
      if (!inner) return null;
      const updated = walk(inner, depth + 1);
      if (!updated) return null;
      next = { ...(node as BoxNode), children: updated };
    }
    const copy = children.slice();
    copy[index] = next;
    return copy;
  };
  const children = walk(slide.children, 0);
  return children ? { ...slide, children } : slide;
}

/** Replaces the node at `path`. */
export function replaceNodeAt(slide: Slide, path: NodePath, node: SlideNode): Slide {
  return updateNodeAt(slide, path, () => node);
}

/** Inserts nodes into `parent` at `index` (clamped). */
export function insertNodes(slide: Slide, parent: NodePath, index: number, nodes: readonly SlideNode[]): Slide {
  return updateChildren(slide, parent, (children) => {
    const at = Math.max(0, Math.min(children.length, index));
    return [...children.slice(0, at), ...nodes, ...children.slice(at)];
  });
}

/** Removes the nodes at `paths` (any order, any depth; descendants of removed nodes are ignored). */
export function removeNodes(slide: Slide, paths: readonly NodePath[]): Slide {
  const sorted = [...paths].filter((p) => p.length > 0).sort(comparePathsDesc);
  let next = slide;
  for (const path of sorted) {
    if (sorted.some((other) => other !== path && other.length < path.length && other.every((n, i) => path[i] === n))) continue;
    const parent = path.slice(0, -1);
    const index = path[path.length - 1]!;
    next = updateChildren(next, parent, (children) => children.filter((_, i) => i !== index));
  }
  return next;
}

/** Orders paths so later siblings and deeper nodes come first (safe removal order). */
export function comparePathsDesc(a: NodePath, b: NodePath): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) if (a[i] !== b[i]) return b[i]! - a[i]!;
  return b.length - a.length;
}

/** Orders paths in document order. */
export function comparePaths(a: NodePath, b: NodePath): number {
  return -comparePathsDesc(a, b);
}

/**
 * Moves the node at `from` into `parent` at `index` (the index counts the
 * parent's children before the move). Returns the slide and the new path.
 */
export function moveNode(slide: Slide, from: NodePath, parent: NodePath, index: number): { slide: Slide; path: NodePath } {
  const node = nodeAt(slide, from);
  if (!node || from.length === 0) return { slide, path: from };
  if (parent.length >= from.length && from.every((n, i) => parent[i] === n)) return { slide, path: from };
  const fromParent = from.slice(0, -1);
  const fromIndex = from[from.length - 1]!;
  let at = index;
  // Removing first shifts later siblings (and the target, if it sits after the source).
  const adjusted = parent.slice();
  if (fromParent.length <= adjusted.length && fromParent.every((n, i) => adjusted[i] === n)) {
    const depth = fromParent.length;
    if (depth === adjusted.length) {
      if (fromIndex < at) at -= 1;
    } else if (adjusted[depth]! > fromIndex) adjusted[depth] = adjusted[depth]! - 1;
  }
  let next = removeNodes(slide, [from]);
  next = insertNodes(next, adjusted, at, [node]);
  const siblings = adjusted.length === 0 ? next.children : (nodeAt(next, adjusted) as BoxNode | undefined)?.children ?? [];
  return { slide: next, path: [...adjusted, Math.max(0, Math.min(siblings.length - 1, at))] };
}

/** Where z-order moves a node among its siblings. */
export type ZMove = 'front' | 'back' | 'forward' | 'backward';

/**
 * Changes paint order. Paint order is source order, so this moves the node
 * among its siblings; only pinned siblings are stepped over by
 * `forward`/`backward` (flow siblings keep their reading order). What lies
 * beneath the others is ordered among itself and stays there.
 */
export function reorderNode(slide: Slide, path: NodePath, move: ZMove): { slide: Slide; path: NodePath } {
  if (path.length === 0) return { slide, path };
  const parent = path.slice(0, -1);
  const index = path[path.length - 1]!;
  const siblings = parent.length === 0 ? slide.children : (nodeAt(slide, parent) as BoxNode | undefined)?.children;
  if (!siblings?.[index]) return { slide, path };
  let target = index;
  const under = isUnder(siblings[index]);
  const pinned = (i: number): boolean => isPinned(siblings[i]!) && isUnder(siblings[i]!) === under;
  switch (move) {
    case 'front':
      target = siblings.findLastIndex((node) => isUnder(node) === under);
      break;
    case 'back':
      target = siblings.findIndex((node) => isUnder(node) === under);
      break;
    case 'forward':
      for (let i = index + 1; i < siblings.length; i += 1) if (pinned(i)) { target = i; break; }
      break;
    case 'backward':
      for (let i = index - 1; i >= 0; i -= 1) if (pinned(i)) { target = i; break; }
      break;
  }
  if (target === index) return { slide, path };
  const next = updateChildren(slide, parent, (children) => {
    const copy = children.slice();
    const [node] = copy.splice(index, 1);
    copy.splice(target, 0, node!);
    return copy;
  });
  return { slide: next, path: [...parent, target] };
}

/** A node set beneath its siblings, or back among them. */
function layered(node: SlideNode, under: boolean): SlideNode {
  if (under) return { ...node, under };
  const { under: _, ...rest } = node;
  return rest;
}

/** The box of a node as drawn, in its host's coordinates, for one whose style does not say it in px. */
export type Measured = (path: NodePath) => Rect | null;

/** The boxes around the node at `path`, innermost first. */
export function boxesAround(slide: Slide, path: NodePath): SlideNode[] {
  return path.slice(1).map((_, i) => nodeAt(slide, path.slice(0, path.length - 1 - i))!);
}

/** True when a box is more than a way to lay out its children: it paints, turns, styles the text in it, or has a name. */
function standsForItself(node: BoxNode): boolean {
  const { style } = node;
  return INHERITED_TEXT_PROPERTIES.some((name) => style[name]) || Boolean(
    boxPaints(style) || style.transform || style.opacity || style.filter ||
    node.id || node.artifact || node.diagram || node.locked || node.notShown,
  );
}

/** True for a manual group that only holds its pinned members together: grouping it again takes them in its place. */
export function isLooseGroup(node: SlideNode): node is BoxNode {
  return node.kind === 'box' && Boolean(node.group) && isPinned(node) && node.children.length > 0 && node.children.every(isPinned) && !standsForItself(node);
}

/** Whether a group is only as large as its members, wherever those go: one that holds them together, or a diagram that paints nothing itself. */
function fitsItsMembers(node: SlideNode): node is BoxNode {
  const loose: boolean = isLooseGroup(node);
  return loose || (node.kind === 'box' && Boolean(node.group && node.diagram) && isPinned(node) && !node.style.transform && !boxPaints(node.style) && node.children.length > 0 && node.children.every(isPinned));
}

/**
 * Wraps sibling nodes in a new box at the first one's place. Returns the
 * slide and the box's path. Pinned members keep their offsets relative to
 * the box, which is pinned at their bounding rect when every member is.
 * An animation all members share becomes the group's.
 */
export function groupNodes(
  slide: Slide,
  paths: readonly NodePath[],
  options: { group?: boolean; style?: StyleMap; measured?: Measured } = {},
): { slide: Slide; path: NodePath } | null {
  if (paths.length === 0) return null;
  const parent = paths[0]!.slice(0, -1);
  if (!paths.every((p) => p.length === parent.length + 1 && parent.every((n, i) => p[i] === n))) return null;
  const indices = [...new Set(paths.map((p) => p[p.length - 1]!))].sort((a, b) => a - b);
  const siblings = parent.length === 0 ? slide.children : (nodeAt(slide, parent) as BoxNode | undefined)?.children;
  if (!siblings) return null;
  const picked = indices.map((i) => siblings[i]).filter((n): n is SlideNode => Boolean(n));
  if (picked.length !== indices.length) return null;
  const motion = sharedMotion(picked);
  const host = parent.length ? pinnedRectOf(nodeAt(slide, parent)!) : null;
  const entries = picked.flatMap((node, i) => {
    const path = [...parent, indices[i]!];
    const still = motion ? withoutMotion(node) : node;
    const corner = pinnedCorner(node);
    if (!options.group || !isLooseGroup(node) || !corner) return [{ node: motion ? still : takenInto(still), path, at: { x: 0, y: 0 }, within: host }];
    return node.children.map((child, k) => ({ node: takenOutOf(child, [still]), path: [...path, k], at: corner, within: pinnedRectOf(node) }));
  });
  let members = entries.map((entry) => entry.node);
  let style: StyleMap = options.style ?? {};
  if (members.every(isPinned)) {
    const rects = entries.map(({ node, path, at, within }) => {
      const r = node.kind === 'connector' ? connectorBounds(node, within?.w, within?.h) : (pinnedRectOf(node) ?? options.measured?.(path) ?? null);
      return r && { ...r, x: r.x + at.x, y: r.y + at.y };
    });
    if (rects.every((r): r is Rect => r !== null)) {
      const left = Math.min(...rects.map((r) => r.x));
      const top = Math.min(...rects.map((r) => r.y));
      const right = Math.max(...rects.map((r) => r.x + r.w));
      const bottom = Math.max(...rects.map((r) => r.y + r.h));
      // A pinned box is the containing block of its pinned members, so their
      // offsets become relative to the box's corner.
      style = { ...style, position: 'absolute', left: pxValue(left), top: pxValue(top), width: pxValue(Math.max(1, right - left)), height: pxValue(Math.max(1, bottom - top)) };
      members = entries.map(({ node, at, within }, i) => {
        if (node.kind === 'connector') return translateConnector(node, at.x - left, at.y - top, within?.w, within?.h, true);
        return placedAt(node, rects[i]!, rects[i]!.x - left, rects[i]!.y - top);
      });
    }
  }
  const under = members.every(isUnder);
  const box: BoxNode = { kind: 'box', style, children: under ? members.map((node) => layered(node, false)) : members, ...(options.group ? { group: true } : {}), ...(under ? { under } : {}), ...motion };
  const first = indices[0]!;
  const next = updateChildren(slide, parent, (children) => {
    const kept = children.filter((_, i) => !indices.includes(i));
    kept.splice(first, 0, box);
    return kept;
  });
  return { slide: next, path: [...parent, first] };
}

/**
 * Replaces a box with its children, which take on its animation and link.
 * Pinned children of a pinned box are moved back into the parent's coordinates.
 */
export function ungroupNode(slide: Slide, path: NodePath, measured?: Measured): { slide: Slide; paths: NodePath[] } {
  const node = nodeAt(slide, path);
  if (!node || node.kind !== 'box' || path.length === 0) return { slide, paths: [] };
  const parent = path.slice(0, -1);
  const index = path[path.length - 1]!;
  const corner = pinnedCorner(node) ?? (isPinned(node) ? measured?.(path) : null);
  const size = pinnedRectOf(node) ?? measured?.(path);
  const children = node.children.map((child, i) => {
    const freed = takenOutOf(isUnder(node) ? layered(child, true) : child, [node]);
    if (!corner || !isPinned(freed)) return freed;
    if (freed.kind === 'connector') return translateConnector(freed, corner.x, corner.y, size?.w, size?.h, true);
    const from = pinnedCorner(freed) ?? measured?.([...path, i]);
    return from ? placedAt(freed, measured?.([...path, i]), from.x + corner.x, from.y + corner.y) : freed;
  });
  const next = updateChildren(slide, parent, (list) => [...list.slice(0, index), ...children, ...list.slice(index + 1)]);
  return { slide: next, paths: children.map((_, i) => [...parent, index + i]) };
}

/** True for a box with nothing in it that still says something: a link, an animation, a name. */
export function isMeaningfulShell(node: SlideNode): boolean {
  return node.kind === 'box' && node.children.length === 0 && (standsForItself(node) || Boolean(node.link || node.buildIn || node.buildOut || (node.timing && node.timing !== 'none')));
}

/** Where the node now at `path` was before the nodes at `gone` were removed. */
function pathBefore(path: NodePath, gone: readonly NodePath[]): NodePath {
  const before: number[] = [];
  path.forEach((index, depth) => {
    const taken = gone.filter((g) => g.length === depth + 1 && before.every((n, i) => g[i] === n)).map((g) => g[depth]!);
    let at = index;
    for (const other of taken.sort((a, b) => a - b)) if (other <= at) at += 1;
    before.push(at);
  });
  return before;
}

/**
 * Tidies the boxes elements were just taken out of (`paths` are where the
 * elements were). A box with nothing left goes, and so do the boxes that
 * only held it. A box on the slide left with one object gives its place to
 * that object, where `measured` finds it (asked with paths from before the
 * elements left). Returns the paths of the boxes that went.
 */
export function tidyLeftBoxes(slide: Slide, paths: readonly NodePath[], measured: Measured): { slide: Slide; removed: NodePath[] } {
  const boxes = new Map<string, NodePath>();
  for (const path of paths) for (let depth = path.length - 1; depth > 0; depth -= 1) boxes.set(path.slice(0, depth).join('.'), path.slice(0, depth));
  const removed: NodePath[] = [];
  let next = slide;
  for (const path of [...boxes.values()].sort(comparePathsDesc)) {
    const box = nodeAt(next, path);
    if (box?.kind !== 'box' || standsForItself(box)) continue;
    if (box.children.length === 0) {
      if (isMeaningfulShell(box)) continue;
      next = removeNodes(next, [path]);
      removed.push(path);
      continue;
    }
    const shown = box.children.flatMap((child, i) => (isSpacer(child) ? [] : [i]));
    const alone = next.children.every((child, i) => i === path[0] || isPinned(child));
    if (path.length !== 1 || shown.length !== 1 || (!isPinned(box) && !alone)) continue;
    const rect = measured(pathBefore([path[0]!, shown[0]!], [...paths, ...removed]));
    if (!rect) continue;
    const only = takenOutOf(box.children[shown[0]!]!, [box]);
    next = updateNodeAt(next, path, () => pinNode(withoutShift(only), rect));
  }
  return { slide: next, removed };
}

/** Sets or clears `data-group` on a box. */
export function setGroup(slide: Slide, path: NodePath, group: boolean): Slide {
  return updateNodeAt(slide, path, (node) => {
    if (node.kind !== 'box') return node;
    const next: BoxNode = { ...node };
    if (group) next.group = true;
    else delete next.group;
    return next;
  });
}

/* -------------------------------------------------------------------------- */
/* Copies                                                                      */
/* -------------------------------------------------------------------------- */

/** A deep copy of a node with element ids renamed to stay unique among `taken` (which is updated). */
export function cloneNode<T extends SlideNode>(node: T, taken: Set<string>): T {
  return cloneSelection([node], taken)[0]! as T;
}

/** Copy all siblings in two passes so a connector may precede its targets. */
export function cloneSelection(nodes: readonly SlideNode[], taken: Set<string>, keepExternal = true): SlideNode[] {
  const copies = nodes.map((node) => structuredClone(node));
  const ids = new Map<string, string>();
  const edges: ConnectorNode[] = [];
  const walk = (node: SlideNode): void => {
    if (node.id) {
      const old = node.id;
      node.id = uniqueId(old, taken);
      ids.set(old, node.id);
      taken.add(node.id);
    }
    if (node.kind === 'box') node.children.forEach(walk);
    if (node.kind === 'connector') edges.push(node);
  };
  copies.forEach(walk);
  for (const edge of edges) {
    for (const key of ['startTarget', 'endTarget'] as const) {
      const target = edge[key];
      if (!target) continue;
      const id = ids.get(target.id);
      if (id) target.id = id;
      else if (!keepExternal) delete edge[key];
    }
  }
  return copies;
}

/** Change just the absolute part of an offset, keeping the relationship to its host. Only on the slide itself (`free`) is a plain negative offset kept. */
function adjustedOffset(value: string, delta: number, free = false): string {
  const mixed = /^calc\(([-\d.]+%) ([+-]) ([\d.]+)px\)$/.exec(value);
  const percent = mixed?.[1] ?? (value.endsWith('%') ? value : undefined);
  const before = mixed ? Number(mixed[3]) * (mixed[2] === '-' ? -1 : 1) : percent ? 0 : parseFloat(value);
  if (!Number.isFinite(before)) return value;
  const shift = round2(before + delta);
  if (!percent && (free || shift >= 0)) return pxValue(shift);
  if (shift === 0) return percent ?? '0px';
  return `calc(${percent ?? '0%'} ${shift < 0 ? '-' : '+'} ${pxValue(Math.abs(shift))})`;
}

/** A pinned heading can have an automatic height or be anchored to its far edge.
 * Keep both edges of a stretched layer in step so its size stays the same. */
export function nudgeLayer(node: SlideNode, dx: number, dy: number, origin?: Pick<Rect, 'x' | 'y'>, free = false): SlideNode {
  if (!isPinned(node) || node.kind === 'connector' || !(dx || dy)) return node;
  const style = { ...node.style };
  function shift(start: 'left' | 'top', end: 'right' | 'bottom', delta: number, fallback = 0): void {
    if (!delta) return;
    const a = style[start];
    const b = style[end];
    if (a && a !== 'auto') style[start] = adjustedOffset(a, delta, free);
    if (b && b !== 'auto') style[end] = adjustedOffset(b, -delta, free);
    else if (!a || a === 'auto') style[start] = adjustedOffset(pxValue(fallback), delta, free);
  }
  shift('left', 'right', dx, origin?.x);
  shift('top', 'bottom', dy, origin?.y);
  return { ...node, style };
}

/** The stroke width of a connector that sets none, in px. */
export const CONNECTOR_WIDTH = 2;

/** Below this many stroke widths an arrowhead no longer gets smaller as its line thickens. */
const LEAST_HEAD = 4;

/** A connector drawn at another stroke width: a thicker line keeps the size of the arrowheads it was given. */
export function connectorAtWidth(node: ConnectorNode, width: number): ConnectorNode {
  const next: ConnectorNode = { ...node, style: patchStyle(node.style, { 'border-width': pxValue(width) }) };
  const before = parseFloat(node.style['border-width'] ?? '') || CONNECTOR_WIDTH;
  if (!node.headSize || width <= before) return next;
  const kept = (size: number): number => (size > LEAST_HEAD ? Math.max(LEAST_HEAD, round2((size * before) / width)) : size);
  next.headSize = { width: kept(node.headSize.width), length: kept(node.headSize.length) };
  return next;
}

/** Translate free endpoints. An endpoint fixed to a target follows that target instead. */
export function translateConnector(node: ConnectorNode, dx: number, dy: number, w = SLIDE_WIDTH, h = SLIDE_HEIGHT, copy = false): ConnectorNode {
  const p = node.points;
  if (!p || (!copy && ((!dx && !dy) || (node.startTarget && node.endTarget)))) return node;
  const move = (n: Coord, delta: number, dimension: number): Coord =>
    !delta && !copy ? n : { value: round2((n.unit === '%' ? dimension * n.value / 100 : n.value) + delta), unit: 'px' };
  const first = copy || !node.startTarget;
  const last = copy || !node.endTarget;
  return { ...node, points: {
    x1: first ? move(p.x1, dx, w) : p.x1, y1: first ? move(p.y1, dy, h) : p.y1,
    x2: last ? move(p.x2, dx, w) : p.x2, y2: last ? move(p.y2, dy, h) : p.y2,
  } };
}

/** `base`, or `base-2`, `base-3`, … — the first not in `taken`. */
export function uniqueId(base: string, taken: ReadonlySet<string>): string {
  const stem = base.replace(/-\d+$/, '').slice(0, 56) || 'e';
  if (!taken.has(base) && isValidId(base)) return base;
  for (let n = 2; ; n += 1) {
    const id = `${stem}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/**
 * Duplicates sibling nodes right after the last of them (pinned copies are
 * nudged by `nudge` px). Copies come without locks. Returns the slide and
 * the copies' paths.
 */
export function duplicateNodes(slide: Slide, paths: readonly NodePath[], nudge = 24): { slide: Slide; paths: NodePath[] } {
  const sorted = [...paths].sort(comparePaths);
  if (sorted.length === 0) return { slide, paths: [] };
  const parent = sorted[0]!.slice(0, -1);
  if (!sorted.every((p) => p.length === parent.length + 1 && parent.every((n, i) => p[i] === n))) return { slide, paths: [] };
  const taken = slideElementIds(slide);
  const originals = sorted.map((p) => nodeAt(slide, p)).filter((n): n is SlideNode => Boolean(n));
  const copies = cloneSelection(originals.map((n) => unlockedCopy(n)), taken, false)
    .map((copy) => {
      if (copy.kind === 'connector') return translateConnector(copy, nudge, nudge, undefined, undefined, true);
      return nudgeLayer(copy, nudge, nudge);
    });
  const after = sorted[sorted.length - 1]![parent.length]! + 1;
  return { slide: insertNodes(slide, parent, after, copies), paths: copies.map((_, i) => [...parent, after + i]) };
}

/** A deep copy of a slide under a new id (element ids are per slide, so they stay). */
export function duplicateSlide(slide: Slide, id: string): Slide {
  const copy = structuredClone(slide);
  copy.id = id;
  delete copy.section;
  return copy;
}

/* -------------------------------------------------------------------------- */
/* Geometry                                                                    */
/* -------------------------------------------------------------------------- */

/** The rect of a pinned node when its offsets and size are plain px; one held by its right or bottom edge needs the `room` it stands in. */
export function pinnedRectOf(node: SlideNode, room?: Room): Rect | null {
  const across = pinnedSpan(node.style, 'x', room?.w);
  const down = pinnedSpan(node.style, 'y', room?.h);
  if (across.start === undefined || down.start === undefined || across.size === undefined || down.size === undefined) return null;
  return { x: across.start, y: down.start, w: across.size, h: down.size };
}

/** The size of what holds the node at `path`, when the deck says it in px. */
export function roomOf(slide: Slide, path: NodePath): Room | undefined {
  if (path.length <= 1) return SLIDE_ROOM;
  const host = path.slice(0, -1);
  return pinnedRectOf(nodeAt(slide, host)!, roomOf(slide, host)) ?? undefined;
}

/** The rect of the pinned node at `path`, as `pinnedRectOf` reads it in its own host. */
export function placedRect(slide: Slide, path: NodePath): Rect | null {
  const node = nodeAt(slide, path);
  return node ? pinnedRectOf(node, roomOf(slide, path)) : null;
}

/** Whether a node may hang past, or lie beyond, the slide's edges: anything directly on it but a line tied to something. */
export function mayRestOffSlide(node: SlideNode, path: NodePath): boolean {
  return path.length === 1 && !(node.kind === 'connector' && (node.startTarget || node.endTarget));
}

/** Where a pinned node's top left corner is, when its style says so in px. */
function pinnedCorner(node: SlideNode): { x: number; y: number } | null {
  return pinnedRectOf({ ...node, style: { ...node.style, width: '0', height: '0' } } as SlideNode);
}

/** `node` at another corner; an edge its style ties to the right or bottom gives way, with `drawn` for the size that came from it. */
function placedAt(node: SlideNode, drawn: Rect | null | undefined, x: number, y: number): SlideNode {
  const { left, right, top, bottom, width, height } = node.style;
  return {
    ...node,
    style: patchStyle(node.style, {
      left: pxValue(x),
      top: pxValue(y),
      right: undefined,
      bottom: undefined,
      ...(left && right && !width && drawn ? { width: pxValue(drawn.w) } : {}),
      ...(top && bottom && !height && drawn ? { height: pxValue(drawn.h) } : {}),
    }),
  } as SlideNode;
}

/** A layer as large as its words, at its place in a host `sx` by `sy` as large. */
function scaledOffsets(node: SlideNode, sx: number, sy: number): SlideNode {
  const patch: StylePatch = {};
  for (const [edge, by] of [['left', sx], ['right', sx], ['top', sy], ['bottom', sy]] as const) {
    const px = plainPx(node.style[edge]);
    if (px) patch[edge] = adjustedOffset(node.style[edge]!, px * (by - 1));
  }
  return { ...node, style: patchStyle(node.style, patch) } as SlideNode;
}

/** Stretch a manually grouped set of pinned layers; flow groups still lay themselves out. */
function resizeGroup(node: BoxNode, w: number, h: number): BoxNode {
  const old = pinnedRectOf(node);
  if (!node.group || !old?.w || !old.h || !node.children.every(isPinned) || (old.w === w && old.h === h)) return node;
  if (isPictureGroup(node)) return rescalePictureGroup(node, old, { w, h });
  const sx = w / old.w;
  const sy = h / old.h;
  const children = node.children.map((child) => {
    if (child.kind === 'connector') return stretchConnector(child, old.w, old.h, sx, sy);
    return child.style.width || child.style.height || pinnedRectOf(child) ? stretchLayer(child, sx, sy) : scaledOffsets(child, sx, sy);
  });
  return { ...node, children };
}

/** An offset inside another box as the format keeps it: a plain negative one is read as 0 there. */
export function innerOffset(px: number): string {
  return px < 0 ? `calc(0% - ${pxValue(-px)})` : pxValue(px);
}

/** A length in px or percent, with the px of an {@link innerOffset} as a plain length. */
function readLength(value: string | undefined): { number: number; percent: boolean } | undefined {
  const m = /^([+-]?[\d.]+)(px|%)?$/.exec((value ?? '').replace(/^calc\(0% ([+-]) ([\d.]+px)\)$/, '$1$2'));
  return m ? { number: Number(m[1]), percent: m[2] === '%' } : undefined;
}

/** A pinned layer with its px offsets and size scaled; percentages follow the group by themselves. */
function stretchLayer(node: SlideNode, sx: number, sy: number, move = (at: number, _side: 'w' | 'h', k: number): number => at * k): SlideNode {
  const patch: StylePatch = {};
  for (const [key, side] of [['left', 'w'], ['right', 'w'], ['width', 'w'], ['top', 'h'], ['bottom', 'h'], ['height', 'h']] as const) {
    const length = readLength(node.style[key]);
    if (!length || length.percent) continue;
    const k = side === 'w' ? sx : sy;
    patch[key] = key === 'width' || key === 'height' ? pxValue(round2(Math.max(1, length.number * k))) : innerOffset(round2(move(length.number, side, k)));
  }
  const style = patchStyle(node.style, patch);
  const size = pinnedRectOf({ ...node, style });
  return { ...(node.kind === 'box' && size ? resizeGroup(node, size.w, size.h) : node), style } as SlideNode;
}

/** The rect of a pinned node in a `w` × `h` host, from any pair of offsets and sizes that settles it. */
export function pinnedRectIn(node: SlideNode, w: number, h: number): Rect | null {
  const axis = (start: string | undefined, size: string | undefined, end: string | undefined, host: number): [number, number] | null => {
    const read = (value: string | undefined): number | undefined => {
      const length = readLength(value);
      return length && (length.percent ? (length.number * host) / 100 : length.number);
    };
    const [a, b] = [read(start), read(end)];
    const length = read(size) ?? (a !== undefined && b !== undefined ? host - a - b : undefined);
    if (length === undefined || (a === undefined && b === undefined)) return null;
    return [a ?? host - b! - length, length];
  };
  const { left, right, width, top, bottom, height } = node.style;
  const x = axis(left, width, right, w);
  const y = axis(top, height, bottom, h);
  return x && y ? { x: round2(x[0]), y: round2(y[0]), w: round2(x[1]), h: round2(y[1]) } : null;
}

/** True for a drawing with its labels laid over it: a group whose first layer is a picture filling it. */
export function isPictureGroup(node: SlideNode): boolean {
  const picture = node.kind === 'box' && node.group && isPinned(node) && node.children.every(isPinned) ? node.children[0] : undefined;
  const frame = picture && pinnedRectOf(node);
  if (!frame || (node as BoxNode).children.length < 2 || (picture.kind !== 'image' && picture.kind !== 'svg')) return false;
  const rect = pinnedRectIn(picture, frame.w, frame.h);
  return rect !== null && [rect.x, rect.y, rect.w - frame.w, rect.h - frame.h].every((n) => Math.abs(n) <= 1);
}

/** The shape (w ÷ h) a drawing keeps inside its frame, or undefined for a picture that fills it or is not a drawing. */
function drawingRatio(picture: SlideNode): number | undefined {
  let markup = '';
  if (picture.kind === 'svg') {
    markup = picture.markup;
    if (/\spreserveAspectRatio\s*=\s*["']\s*(none|\S+\s+slice)/i.test(markup)) return undefined;
  } else if (picture.kind === 'image' && picture.style['object-fit'] === 'contain') {
    const data = /^data:image\/svg\+xml([^,]*),(.*)$/is.exec(picture.src ?? '');
    if (!data) return undefined;
    try {
      markup = data[1]!.toLowerCase().endsWith(';base64') ? atob(data[2]!) : decodeURIComponent(data[2]!);
    } catch {
      return undefined;
    }
  }
  const box = /\sviewBox\s*=\s*["']([^"']+)/.exec(markup)?.[1]!.trim().split(/[\s,]+/).map(Number);
  return box && box[2]! > 0 && box[3]! > 0 ? box[2]! / box[3]! : undefined;
}

/**
 * The layers of a drawing with its labels when the group goes from one size
 * to another. A drawing that keeps its shape stays in the middle of the
 * group, so the labels scale by its one factor about the middle; over any
 * other picture they stretch with each axis.
 */
export function rescalePictureGroup(group: BoxNode, from: { w: number; h: number }, to: { w: number; h: number }): BoxNode {
  if (!(from.w > 0 && from.h > 0)) return group;
  const [picture, ...labels] = group.children;
  const ratio = picture && drawingRatio(picture);
  const fitted = (box: { w: number; h: number }): number => (ratio ? Math.min(box.w / ratio, box.h) : 1);
  const k = fitted(to) / fitted(from);
  const [sx, sy] = ratio ? [k, k] : [to.w / from.w, to.h / from.h];
  const place = (at: number, side: 'w' | 'h', factor: number): number => (ratio ? Math.max(0, to[side] / 2 + (at - from[side] / 2) * factor) : at * factor);
  const shift = { x: to.w / 2 - (from.w / 2) * sx, y: to.h / 2 - (from.h / 2) * sy };
  return { ...group, children: [
    ...(picture ? [stretchLayer(picture, to.w / from.w, to.h / from.h)] : []),
    ...labels.map((label) => (label.kind === 'connector' ? stretchConnector(label, from.w, from.h, sx, sy, shift) : stretchLayer(label, sx, sy, place))),
  ] };
}

/** Pins a node at a rect (position:absolute with px offsets and size). */
export function pinNode(node: SlideNode, rect: Rect, resizeChildren = true): SlideNode {
  if (resizeChildren && node.kind === 'box') node = resizeGroup(node, Math.max(1, rect.w), Math.max(1, rect.h));
  return {
    ...node,
    style: patchStyle(node.style, {
      position: 'absolute',
      left: pxValue(rect.x),
      top: pxValue(rect.y),
      width: pxValue(Math.max(1, rect.w)),
      height: pxValue(Math.max(1, rect.h)),
      right: undefined,
      bottom: undefined,
      'align-self': undefined,
      flex: undefined,
    }),
  } as SlideNode;
}

/** How each axis names a node's near edge, far edge and length. */
const EDGES = { x: ['left', 'right', 'width'], y: ['top', 'bottom', 'height'] } as const;

/** `next`, pinned at `rect`, held by the same edges as `node` was, with percentages kept as percentages. */
function heldAsBefore(node: SlideNode, next: SlideNode, rect: Rect, room: Room, free: boolean): SlideNode {
  const patch: StylePatch = {};
  const place = (edge: 'left' | 'right' | 'top' | 'bottom', px: number, long: number): void => {
    const was = node.style[edge]!;
    const percent = was === '0' ? 0 : was.includes('%') ? parseFloat(was.replace('calc(', '')) : 0;
    if (percent && was.endsWith('%')) patch[edge] = `${Math.round((px / long) * 1e5) / 1e3}%`;
    else patch[edge] = adjustedOffset(percent ? `${percent}%` : '0px', px - (percent * long) / 100, free);
  };
  for (const [axis, start, size, long] of [['x', rect.x, rect.w, room.w], ['y', rect.y, rect.h, room.h]] as const) {
    const [near, far, length] = EDGES[axis];
    const byNear = Boolean(node.style[near]) && node.style[near] !== 'auto';
    const byFar = Boolean(node.style[far]) && node.style[far] !== 'auto';
    if (byNear) place(near, start, long);
    else if (byFar) patch[near] = undefined;
    if (byFar) place(far, long - start - size, long);
    if (byNear && byFar && !node.style[length]) patch[length] = undefined;
  }
  return { ...next, style: patchStyle(next.style, patch) } as SlideNode;
}

/** Moves a pinned node to `rect` (the node keeps its other style). Without a `room` for a host that sizes itself, it is placed in px. */
export function setNodeRect(slide: Slide, path: NodePath, rect: Rect, room = roomOf(slide, path)): Slide {
  const holder = path.length > 1 ? nodeAt(slide, path.slice(0, -1)) : undefined;
  // The frame of a group follows its members, also up and to the left.
  const least = holder?.kind === 'box' && holder.group ? -FARTHEST : 0;
  return updateNodeAt(slide, path, (node) => {
    const free = mayRestOffSlide(node, path);
    const start = (at: number): number => Math.max(free ? -FARTHEST : least, free ? Math.min(FARTHEST, at) : at);
    const to = { x: start(rect.x), y: start(rect.y), w: Math.max(1, rect.w), h: Math.max(1, rect.h) };
    const next = pinNode(node, to);
    return room && isPinned(node) ? heldAsBefore(node, next, to, room, free) : next;
  });
}

/** How far of `delta` something from `from` to `to` can go without passing `low` or `high`; one already past an edge may only come back. */
function within(delta: number, from: number, to: number, low: number, high: number): number {
  return delta < 0 ? Math.max(delta, Math.min(0, low - from)) : Math.min(delta, Math.max(0, high - to));
}

/** An axis on which a node sizes itself says it lies past the near edge by its far one; back in sight it is held by the near edge again. */
function heldInSight(was: StyleMap, axis: 'x' | 'y', start: number, size: number, long: number): StylePatch {
  const [near, far, length] = EDGES[axis];
  if (was[length] && was[length] !== 'auto') return {};
  if (start + size <= 0) return !was[far] && plainPx(was[near]) !== undefined ? { [near]: undefined, [far]: pxValue(long - start - size) } : {};
  return !was[near] && (plainPx(was[far]) ?? 0) >= long ? { [near]: pxValue(start), [far]: undefined } : {};
}

/**
 * Moves the pinned node or free line at `path` by (dx, dy), keeping what its
 * offsets are measured from. `drawn` is its box in its host, for one that
 * sizes itself. What may not leave the slide stops at the edge.
 */
export function moveLayer(slide: Slide, path: NodePath, dx: number, dy: number, drawn?: Rect | null, room = roomOf(slide, path)): Slide {
  return updateNodeAt(slide, path, (node) => {
    const free = mayRestOffSlide(node, path);
    if (node.kind === 'connector' && node.points) {
      const { w, h } = room ?? SLIDE_ROOM;
      const { x1, y1, x2, y2 } = node.points;
      const px = (at: Coord, long: number): number => (at.unit === '%' ? (at.value * long) / 100 : at.value);
      const ends = (a: Coord, b: Coord, long: number): number[] =>
        [...(node.startTarget ? [] : [px(a, long)]), ...(node.endTarget ? [] : [px(b, long)])];
      const step = (delta: number, at: number[], long: number): number => {
        const [low, high] = free ? [-FARTHEST, FARTHEST] : [0, path.length === 1 ? long : Infinity];
        return at.length ? within(delta, Math.min(...at), Math.max(...at), low, high) : 0;
      };
      return translateConnector(node, step(dx, ends(x1, x2, w), w), step(dy, ends(y1, y2, h), h), w, h);
    }
    const at = pinnedRectOf(node, room) ?? drawn;
    if (!at) return nudgeLayer(node, dx, dy, undefined, free);
    const [low, high] = free ? [-FARTHEST, FARTHEST] : [0, Infinity];
    const right = within(dx, at.x, at.x, low, high);
    const down = within(dy, at.y, at.y, low, high);
    const next = nudgeLayer(node, right, down, at, free);
    if (!free || node.style.transform) return next;
    return { ...next, style: patchStyle(next.style, {
      ...heldInSight(node.style, 'x', at.x + right, at.w, SLIDE_WIDTH),
      ...heldInSight(node.style, 'y', at.y + down, at.h, SLIDE_HEIGHT),
    }) } as SlideNode;
  });
}

/** A node without the `translate` in its style, to be placed where it was drawn with it. */
export function withoutShift(node: SlideNode): SlideNode {
  const read = parseTransform(node.style.transform ?? 'none');
  if (!read.ok || (read.value.translateX === undefined && read.value.translateY === undefined)) return node;
  const rest = formatTransform({ ...read.value, translateX: undefined, translateY: undefined });
  return { ...node, style: patchStyle(node.style, { transform: rest || undefined }) } as SlideNode;
}

/**
 * Moves a member of a group that only holds its members together: the group
 * grows or shrinks to go on fitting them, wherever the member ends up.
 * Undefined for any other node.
 */
export function moveMember(slide: Slide, path: NodePath, dx: number, dy: number, measured: Measured): Slide | undefined {
  const at = path.slice(0, -1);
  const group = nodeAt(slide, at);
  if (at.length !== 1 || !group || !fitsItsMembers(group) || group.style.width === undefined || group.style.height === undefined) return undefined;
  const corner = pinnedCorner(group);
  const room = roomOf(slide, path);
  const index = path[1]!;
  const rects = group.children.map((child, i) => {
    const start = child.kind === 'connector' ? connectorBounds(child, room?.w, room?.h) : pinnedCorner(child);
    const size = child.kind === 'connector' ? connectorBounds(child, room?.w, room?.h) : (pinnedRectOf(child) ?? measured([...at, i]));
    if (!start || !size) return null;
    return { x: start.x + (i === index ? dx : 0), y: start.y + (i === index ? dy : 0), w: size.w, h: size.h };
  });
  if (!corner || !rects.every((r): r is Rect => r !== null)) return undefined;
  const left = Math.floor(Math.min(...rects.map((r) => r.x)));
  const top = Math.floor(Math.min(...rects.map((r) => r.y)));
  const w = Math.ceil(Math.max(...rects.map((r) => r.x + r.w)) - left);
  const h = Math.ceil(Math.max(...rects.map((r) => r.y + r.h)) - top);
  const children = group.children.map((child, i) => {
    const across = (i === index ? dx : 0) - left;
    const down = (i === index ? dy : 0) - top;
    return child.kind === 'connector' ? translateConnector(child, across, down, room?.w, room?.h, true) : nudgeLayer(child, across, down);
  });
  return replaceNodeAt(slide, at, { ...pinNode(group, { x: corner.x + left, y: corner.y + top, w, h }, false), children } as SlideNode);
}

/** Returns a node to the flow: drops `position` and its offsets. */
export function unpinNode(node: SlideNode): SlideNode {
  return {
    ...node,
    style: patchStyle(node.style, { position: undefined, left: undefined, top: undefined, right: undefined, bottom: undefined }),
  } as SlideNode;
}

/** Sets the rotation of a node in degrees (0 removes it). */
export function setRotation(slide: Slide, path: NodePath, degrees: number): Slide {
  const normalized = round2(((degrees % 360) + 540) % 360 - 180);
  return patchNodeStyle(slide, path, { transform: normalized === 0 ? undefined : `rotate(${normalized}deg)` });
}

/** The rotation of a node in degrees. */
export function rotationOf(node: SlideNode): number {
  const m = /rotate\((-?[\d.]+)deg\)/.exec(node.style.transform ?? '');
  return m ? Number(m[1]) : 0;
}

/** Patches the style of the node at `path` (`[]` patches the section). */
export function patchNodeStyle(slide: Slide, path: NodePath, patch: StylePatch): Slide {
  if (path.length === 0) return { ...slide, style: patchStyle(slide.style, patch) };
  return updateNodeAt(slide, path, (node) => {
    if (node.kind === 'box' && node.group && (patch.width || patch.height)) {
      const size = pinnedRectOf({ ...node, style: patchStyle(node.style, patch) });
      if (size) node = resizeGroup(node, size.w, size.h);
    }
    if (node.kind !== 'shape' || !node.label) return withHighlightsInInk(withoutLineLooks({ ...node, style: patchStyle(node.style, patch) } as SlideNode, patch), patch.color);
    const ink: StylePatch = {};
    const face: StylePatch = {};
    for (const key of Object.keys(patch) as (keyof StyleMap)[]) {
      if (labelProperty(key) || (key === 'background' && 'background-clip' in patch)) ink[key] = key === 'text-align' && patch[key] === undefined ? 'left' : patch[key];
      else face[key] = patch[key];
    }
    return { ...node, style: patchStyle(node.style, face), label: withHighlightsInInk(withoutLineLooks({ ...node.label, style: patchStyle(node.label.style, ink) }, ink), ink.color) };
  });
}

/** The words the Highlight command put on a highlighter take a color given to their whole text; in a table, those in cells without one. */
function withHighlightsInInk<N extends SlideNode>(node: N, ink: string | undefined): N {
  if (!ink || node.kind === 'box' || !allRuns(node).some((run) => hasPickedHighlight(run.marks))) return node;
  const follow = (runs: Run[]): Run[] => runs.map((run) => (hasPickedHighlight(run.marks) ? { ...run, marks: highlightInInk(run.marks, ink) } : run));
  if (node.kind !== 'table') return mapRuns(node, follow) as N;
  return { ...node, rows: node.rows.map((row) => (row.style.color ? row : { ...row, cells: row.cells.map((cell) => (cell.style.color ? cell : { ...cell, runs: normalizeRuns(follow(cell.runs)) })) })) };
}

/** A line height or an alignment given to a whole text goes over the ones its lines had of their own. */
function withoutLineLooks<N extends SlideNode>(node: N, patch: StylePatch): N {
  let next: SlideNode = node;
  for (const [property, look] of [['line-height', 'line'], ['text-align', 'align']] as const) {
    if (!(property in patch)) continue;
    if (next.kind === 'text' || next.kind === 'list') next = dropLineLook(next, look);
    else if (next.kind === 'textbox') next = dropLineLook({ ...next, blocks: next.blocks.map((block) => dropLineLook(block, look)) }, look);
    else if (next.kind === 'table') next = { ...next, rows: next.rows.map((row) => ({ ...row, cells: row.cells.map((cell) => dropLineLook(cell, look)) })) };
  }
  return next as N;
}

/* -------------------------------------------------------------------------- */
/* Slide fields                                                                */
/* -------------------------------------------------------------------------- */

/** Sets the speaker notes. */
export function setNotes(slide: Slide, notes: string): Slide {
  return { ...slide, notes: notes.slice(0, LIMITS.notes) };
}

/** Hides or shows a slide when presenting. */
export function setHidden(slide: Slide, hidden: boolean): Slide {
  return { ...slide, hidden };
}

/** Sets the transition into the slide. */
export function setTransition(slide: Slide, transition: Slide['transition']): Slide {
  const next = { ...slide };
  if (transition) next.transition = transition;
  else delete next.transition;
  return next;
}

/* -------------------------------------------------------------------------- */
/* Text                                                                        */
/* -------------------------------------------------------------------------- */

/** Maps every run array a node holds (text, list items, text box blocks, table cells). */
export function mapRuns(node: SlideNode, fn: (runs: Run[]) => Run[]): SlideNode {
  switch (node.kind) {
    case 'shape':
      return editTextSubject(node, (label) => mapRuns(label, fn));
    case 'text':
      return { ...node, runs: normalizeRuns(fn(node.runs)) };
    case 'list':
      return { ...node, items: node.items.map((item) => ({ ...item, runs: normalizeRuns(fn(item.runs)) })) };
    case 'textbox':
      return { ...node, blocks: node.blocks.map((block) => mapRuns(block, fn) as TextNode | ListNode) };
    case 'table':
      return { ...node, rows: node.rows.map((row) => ({ ...row, cells: row.cells.map((cell) => ({ ...cell, runs: normalizeRuns(fn(cell.runs)) })) })) };
    case 'box':
      return { ...node, children: node.children.map((child) => mapRuns(child, fn)) };
    default:
      return node;
  }
}

/** Paragraphs, list items and cells, in the same order as mapRuns. */
export function runGroups(node: SlideNode): Run[][] {
  switch (node.kind) {
    case 'text':
      return [node.runs];
    case 'shape':
      return node.label ? runGroups(node.label) : [];
    case 'list':
      return node.items.map((item) => item.runs);
    case 'textbox':
      return node.blocks.flatMap(runGroups);
    case 'table':
      return node.rows.flatMap((row) => row.cells.map((cell) => cell.runs));
    case 'box':
      return node.children.flatMap(runGroups);
    default:
      return [];
  }
}

/** Every run of a node in reading order. */
export function allRuns(node: SlideNode): Run[] {
  return runGroups(node).flat();
}

/** True when every non-empty run of the node has the mark; for bold, when all of it is drawn bold. */
export function nodeHasMark(node: SlideNode, key: 'b' | 'i' | 'u' | 'sup' | 'sub'): boolean {
  if (key === 'u' && ownDecoration(node).includes('underline')) return true;
  if (key === 'b' && node.kind !== 'table') return isAllBold(node);
  const runs = allRuns(node).filter((run) => run.text.trim() !== '');
  return runs.length > 0 && runs.every((run) => hasMark(run.marks, key));
}

/** Sets or clears a mark on all of a node's text. */
export function setNodeMark<K extends keyof Marks>(node: SlideNode, key: K, value: Marks[K] | undefined): SlideNode {
  return mapRuns(node, (runs) =>
    runs.map((run) => {
      const clean = cleanMarks(withMark(run.marks, key, value));
      return clean ? { text: run.text, marks: clean } : { text: run.text };
    }),
  );
}

function ownDecoration(node: SlideNode): string {
  return textSubject(node).style['text-decoration'] ?? '';
}

/** Clears every underline of a node's text, its links' own lines included. */
export function clearUnderline(node: SlideNode): SlideNode {
  const words = mapRuns(node, (runs) => normalizeRuns(runs.map((run) => ({ text: run.text, marks: withUnderline(run.marks, false) }))));
  return editTextSubject(words, (text) => (ownDecoration(text).includes('underline') ? { ...text, style: patchStyle(text.style, { 'text-decoration': undefined }) } : text));
}

/** Toggles bold, italic, underline, superscript, or subscript on all of a node's text. */
export function toggleNodeMark(node: SlideNode, key: 'b' | 'i' | 'u' | 'sup' | 'sub'): SlideNode {
  const active = nodeHasMark(node, key);
  if (key === 'u') {
    if (active) return clearUnderline(node);
    return mapRuns(node, (runs) => normalizeRuns(runs.map((run) => ({ text: run.text, marks: withUnderline(run.marks, true) }))));
  }
  if (key === 'b' && node.kind !== 'table') return setNodeBold(node, !active);
  let next = setNodeMark(node, key, active ? undefined : true);
  if (!active && key === 'sup') next = setNodeMark(next, 'sub', undefined);
  else if (!active && key === 'sub') next = setNodeMark(next, 'sup', undefined);
  return next;
}

/** The link every run of the node shares, if any. */
export function nodeUniformLink(node: SlideNode): string | undefined {
  const runs = allRuns(node).filter((run) => run.text !== '');
  const first = runs[0]?.marks?.href;
  return first !== undefined && runs.every((run) => run.marks?.href === first) ? first : undefined;
}

/** Replaces the text of a text node, list item or table cell (marks of the first run kept). */
export function setPlainText(node: SlideNode, text: string): SlideNode {
  const marks = allRuns(node)[0]?.marks;
  const runs = (value: string): Run[] => normalizeRuns(marks ? [{ text: value, marks }] : plainRuns(value));
  switch (node.kind) {
    case 'shape':
      return editTextSubject(node, (label) => setPlainText(label, text));
    case 'text':
      return { ...node, runs: runs(text) };
    case 'list':
      return { ...node, items: text.split('\n').map((line, i) => ({ ...node.items[i], runs: runs(line) })) };
    case 'textbox': {
      const first = node.blocks[0];
      const block: TextNode = first && first.kind === 'text' ? { ...first, runs: runs(text) } : { kind: 'text', tag: 'p', style: {}, runs: runs(text) };
      return { ...node, blocks: [block] };
    }
    default:
      return node;
  }
}

/** Sets the runs of a text node (or the block at `block` of a text box). */
export function setRuns(slide: Slide, path: NodePath, runs: readonly Run[], block?: number, item?: number): Slide {
  const clean = normalizeRuns(runs);
  return updateNodeAt(slide, path, (node) => {
    if (node.kind === 'shape') return editTextSubject(node, (label) => {
      if (label.kind === 'text') return { ...label, runs: clean };
      if (label.kind === 'list' && item !== undefined) return { ...label, items: label.items.map((it, i) => i === item ? { ...it, runs: clean } : it) };
      return label;
    });
    if (node.kind === 'text') return { ...node, runs: clean };
    if (node.kind === 'list' && item !== undefined) return { ...node, items: node.items.map((it, i) => (i === item ? { ...it, runs: clean } : it)) };
    if (node.kind === 'textbox' && block !== undefined) {
      return {
        ...node,
        blocks: node.blocks.map((b, i) => {
          if (i !== block) return b;
          if (b.kind === 'text') return { ...b, runs: clean };
          if (item !== undefined) return { ...b, items: b.items.map((it, j) => (j === item ? { ...it, runs: clean } : it)) };
          return b;
        }),
      };
    }
    return node;
  });
}

/** Turns a text node into a list (or back), keeping its lines. `dir` is the slide's text direction. */
export function changeList(node: SlideNode, kind: 'ul' | 'ol' | null, dir: TextDirection = 'ltr'): SlideNode {
  return editTextSubject(node, (text) => text.kind === 'text' || text.kind === 'list' ? setListKind(text, kind, dir) : text);
}

export function setListKind(node: TextNode | ListNode, kind: 'ul' | 'ol' | null, dir: TextDirection = 'ltr'): TextNode | ListNode {
  const next = convertLines(node, kind);
  return next.kind === node.kind ? next : keepTextPlace(node, next, dir);
}

/** The room a list keeps for its markers at the start of its lines, in em, where it declares no padding. */
const LIST_GUTTER_EM = 1.25;
/** What opening a list adds to a start padding, and the most that padding can grow to. */
const LIST_GUTTER = 40;
const LIST_GUTTER_MOST = 256;

/**
 * A text box that becomes a list, or stops being one, starts its lines elsewhere. Tab stops count from that start, so
 * they move back by as much; a box centred between two equal paddings takes the markers into its start padding.
 */
function keepTextPlace(before: TextNode | ListNode, after: TextNode | ListNode, dir: TextDirection): TextNode | ListNode {
  const rtl = (before.kind === 'text' && before.dir ? before.dir : dir) === 'rtl';
  const [start, end] = rtl ? [1, 3] : [3, 1];
  const next = { ...after };
  const padding = before.style.padding;
  if (padding !== undefined && before.style['align-content'] !== undefined) {
    const sides = paddingSides(padding);
    const far = sides[end]!;
    const opens = after.kind === 'list';
    if (sides[start] === (opens ? far : far + LIST_GUTTER)) {
      sides[start] = opens ? Math.min(LIST_GUTTER_MOST, far + LIST_GUTTER) : far;
      const [top, right, bottom, left] = sides;
      next.style = { ...after.style, padding: collapseSides([px(top), px(right), px(bottom), px(left)]) };
    }
  }
  if (after.tabs) {
    const gutter = (text: TextNode | ListNode): number => {
      if (text.style.padding !== undefined) return paddingSides(text.style.padding)[start]!;
      return text.kind === 'list' ? LIST_GUTTER_EM * (parseFloat(text.style['font-size'] ?? '') || TEXT_DEFAULTS.p.fontSize) : 0;
    };
    const moved = gutter(next) - gutter(before);
    next.tabs = after.tabs.map((stop) => ({ ...stop, at: Math.max(0, stop.at - moved) }));
  }
  return next;
}

function convertLines(node: TextNode | ListNode, kind: 'ul' | 'ol' | null): TextNode | ListNode {
  if (node.kind === 'list') {
    if (kind) return node.tag === kind ? node : retagList(node, kind);
    const runs: Run[] = [];
    node.items.forEach((item, i) => {
      if (i > 0) runs.push({ text: '\n' });
      runs.push(...item.runs);
    });
    const { items: _items, tag: _tag, start: _start, reversed: _reversed, levels: _levels, itemMargin: _itemMargin, levelTags: _tags, levelMarkerKinds: _kinds, levelMargins: _margins, markerColors: _colors, markerFonts: _fonts, ...rest } = node;
    return { ...rest, style: withoutMarkers(rest.style), kind: 'text', tag: 'p', runs: normalizeRuns(runs) };
  }
  if (!kind) return node;
  const lines: Run[][] = [[]];
  for (const run of node.runs) {
    const parts = run.text.split('\n');
    parts.forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part) lines[lines.length - 1]!.push(run.marks ? { text: part, marks: run.marks } : { text: part });
    });
  }
  const { runs: _runs, tag: _tag, ...rest } = node;
  return { ...rest, kind: 'list', tag: kind, items: lines.map((line) => ({ runs: normalizeRuns(line) })) };
}

function withoutMarkers(style: StyleMap): StyleMap {
  const { 'list-style-type': _type, 'list-style-position': _position, ...rest } = style;
  return rest;
}

/** A marker kept across a change of list kind: text and none stay, the other kind's keywords go. */
function keptMarkers(style: StyleMap, kind: 'ul' | 'ol'): StyleMap {
  const type = style['list-style-type'];
  if (type === undefined || !(kind === 'ul' ? numberMarker(type) : isBulletMarker(type))) return style;
  const { 'list-style-type': _type, ...rest } = style;
  return rest;
}

function retagList(node: ListNode, kind: 'ul' | 'ol'): ListNode {
  const { start: _start, reversed: _reversed, levels, levelTags: _tags, levelMarkerKinds: _kinds, items, ...rest } = node;
  const next: ListNode = { ...rest, tag: kind, items: items.map(({ tag: _tag, ...item }) => item), style: keptMarkers(node.style, kind) };
  if (kind === 'ol') {
    if (node.start !== undefined) next.start = node.start;
    if (node.reversed) next.reversed = true;
  }
  const kept = Object.entries(levels ?? {})
    .map(([level, look]) => [level, keptMarkers(look, kind)] as const)
    .filter(([, look]) => Object.keys(look).length > 0);
  if (kept.length) next.levels = Object.fromEntries(kept);
  return next;
}

/** Changes a text node's tag (h1/h2/h3/p) and replaces its type declarations. */
export function setTextTag(node: TextNode, tag: TextNode['tag'], declarations: StyleMap): TextNode {
  const style = patchStyle(node.style, {
    'font-size': undefined,
    'font-weight': undefined,
    'line-height': undefined,
    'text-transform': undefined,
    'letter-spacing': undefined,
    ...declarations,
  });
  return { ...node, tag, style };
}

/* -------------------------------------------------------------------------- */
/* Tables                                                                      */
/* -------------------------------------------------------------------------- */

/** An empty cell like `like` (same tag and style). */
function emptyCell(like: TableCell | undefined, tag: TableCell['tag'] = 'td'): TableCell {
  return { tag: like?.tag ?? tag, runs: [], style: like ? { ...like.style } : {} };
}

/** Number of columns (the widest row). */
export function tableColumns(table: TableNode): number {
  return table.rows.reduce((max, row) => Math.max(max, row.cells.length), 0);
}

/** Sets the text of one cell. */
export function setCellRuns(table: TableNode, row: number, col: number, runs: readonly Run[]): TableNode {
  return {
    ...table,
    rows: table.rows.map((r, i) => (i !== row ? r : { ...r, cells: r.cells.map((c, j) => (j !== col ? c : { ...c, runs: normalizeRuns(runs) })) })),
  };
}

/** Patches the style of cells (`cells` = [row, col] pairs). */
export function patchCellStyle(table: TableNode, cells: readonly (readonly [number, number])[], patch: StylePatch): TableNode {
  const hit = new Set(cells.map(([r, c]) => `${r}:${c}`));
  return {
    ...table,
    rows: table.rows.map((row, r) => ({
      ...row,
      cells: row.cells.map((cell, c) => (hit.has(`${r}:${c}`) ? { ...cell, style: patchStyle(cell.style, patch) } : cell)),
    })),
  };
}

/** Inserts a row at `at`, styled like its neighbor (a body row when the neighbor is the header). */
export function insertTableRow(table: TableNode, at: number): TableNode {
  if (table.rows.length >= LIMITS.tableRows) return table;
  const index = Math.max(0, Math.min(table.rows.length, at));
  const like = table.rows[Math.min(index, table.rows.length - 1)] ?? table.rows[index - 1];
  const bodyLike = like && like.cells.every((c) => c.tag === 'th') ? table.rows.find((r) => r.cells.some((c) => c.tag === 'td')) ?? like : like;
  const grid = buildTableSpanGrid(table);
  const slots = bodyLike ? grid.slots[table.rows.indexOf(bodyLike)] : undefined;
  const row: TableRow = {
    style: bodyLike ? { ...bodyLike.style } : {},
    cells: Array.from({ length: Math.max(1, grid.cols) }, (_, c) => {
      const slot = slots?.[c];
      const cell = emptyCell(slot && table.rows[slot.ownerRow]?.cells[slot.ownerCol]);
      if (index > 0 && cell.tag === 'th' && !bodyLike?.cells.every((x) => x.tag === 'th')) cell.tag = 'td';
      if (index > 0 && bodyLike?.cells.every((x) => x.tag === 'th')) cell.tag = 'td';
      return cell;
    }),
  };
  const rows = table.rows.slice();
  rows.splice(index, 0, row);
  return { ...table, rows };
}

/** Removes a row (the last row stays). */
export function removeTableRow(table: TableNode, row: number): TableNode {
  return removeTableLines(table, 'row', [row]);
}

/** Inserts a column at `at`, each cell styled like its row neighbor and as wide as the columns are on average. */
export function insertTableColumn(table: TableNode, at: number, headerLabel = ''): TableNode {
  const grid = buildTableSpanGrid(table);
  if (grid.cols >= LIMITS.tableColumns) return table;
  const column = Math.max(0, Math.min(grid.cols, at));
  return {
    ...withWidthAdded(table, column),
    rows: table.rows.map((row, r) => {
      const slots = grid.slots[r] ?? [];
      const index = slots.filter((slot, c) => slot?.origin && c < column).length;
      const slot = slots[column];
      const like = (slot && table.rows[slot.ownerRow]?.cells[slot.ownerCol]) ?? row.cells.at(-1);
      const cell = emptyCell(like);
      if (cell.tag === 'th' && headerLabel) cell.runs = plainRuns(headerLabel);
      const cells = row.cells.slice();
      cells.splice(index, 0, cell);
      return { ...row, cells };
    }),
  };
}

/** Removes a column (the last column stays). */
export function removeTableColumn(table: TableNode, col: number): TableNode {
  return removeTableLines(table, 'column', [col]);
}

/** Resizes a table to `rows` × `cols`, adding empty cells or dropping trailing ones. */
export function resizeTable(table: TableNode, rows: number, cols: number): TableNode {
  const r = Math.max(1, Math.min(LIMITS.tableRows, Math.floor(rows)));
  const c = Math.max(1, Math.min(LIMITS.tableColumns, Math.floor(cols)));
  const past = (count: number, keep: number): number[] => Array.from({ length: Math.max(0, count - keep) }, (_, i) => keep + i);
  let next = table;
  while (next.rows.length < r) next = insertTableRow(next, next.rows.length);
  if (next.rows.length > r) next = removeTableLines(next, 'row', past(next.rows.length, r));
  let columns = tableLineCount(next, 'column');
  if (columns > c) next = removeTableLines(next, 'column', past(columns, c));
  for (; columns < c; columns++) next = insertTableColumn(next, columns);
  return next;
}

/** A row or column move in a table: which line, from where, to where. */
export interface TableLineMove {
  axis: 'row' | 'column';
  from: number;
  to: number;
}

/** The moves a cell menu offers. */
export const TABLE_MOVES = ['up', 'down', 'left', 'right'] as const;
export type TableMove = (typeof TABLE_MOVES)[number];

/**
 * Where moving the line of `cell` one step goes, or undefined when it cannot:
 * past an edge, or a body row into the header row. A merged cell moves whole:
 * the line beside it goes to its other side.
 */
export function tableLineMove(table: TableNode, cell: readonly [number, number], move: TableMove): TableLineMove | undefined {
  const grid = buildTableSpanGrid(table);
  const box = visualBoxOfCell(grid, cell[0], cell[1]) ?? { row: cell[0], col: cell[1], rowspan: 1, colspan: 1 };
  const vertical = move === 'up' || move === 'down';
  const start = vertical ? box.row : box.col;
  const size = vertical ? box.rowspan : box.colspan;
  const back = move === 'up' || move === 'left';
  const beside = back ? start - 1 : start + size;
  const first = vertical && hasHeaderRow(table) ? 1 : 0;
  if (Math.min(start, beside) < first || beside >= (vertical ? grid.rows : grid.cols)) return undefined;
  const axis = vertical ? 'row' : 'column';
  if (size === 1) return { axis, from: start, to: beside };
  return { axis, from: beside, to: back ? start + size - 1 : start };
}

/** Moves a row or a column from one place to another, its cells and their styles with it. */
export function moveTableLine(table: TableNode, line: TableLineMove): TableNode {
  return reorderTableLines(table, line.axis, [[line.from, line.to]]);
}

/** Where a line at `index` ends up after `line` moved. */
export function indexAfterMove(index: number, line: TableLineMove): number {
  if (index === line.from) return line.to;
  if (line.from < index && index <= line.to) return index - 1;
  if (line.to <= index && index < line.from) return index + 1;
  return index;
}

/**
 * The one-step moves that bring `lines` together at the edge `edge` (the edge
 * before line `edge`), applied in order: the lines before it close up from
 * below, the lines after it from above.
 */
export function gatherMoves(lines: readonly number[], edge: number): [number, number][] {
  const sorted = [...lines].sort((a, b) => a - b);
  const before = sorted.filter((line) => line < edge).reverse();
  const after = sorted.filter((line) => line >= edge);
  return [
    ...before.map((line, i): [number, number] => [line, edge - 1 - i]),
    ...after.map((line, i): [number, number] => [line, edge + i]),
  ].filter(([from, to]) => from !== to);
}

/** Makes the first row a header row (`th`) or a body row (`td`). */
export function setHeaderRow(table: TableNode, header: boolean): TableNode {
  const first = table.rows[0];
  if (!first) return table;
  const tag = header ? 'th' : 'td';
  return { ...table, rows: [{ ...first, cells: first.cells.map((cell) => ({ ...cell, tag })) }, ...table.rows.slice(1)] };
}

/** True when the first row is all `th`. */
export function hasHeaderRow(table: TableNode): boolean {
  const first = table.rows[0];
  return Boolean(first && first.cells.length > 0 && first.cells.every((cell) => cell.tag === 'th'));
}

/** Sets the text alignment of one column. */
export function setColumnAlign(table: TableNode, col: number, align: 'left' | 'center' | 'right' | undefined): TableNode {
  const cells: [number, number][] = table.rows.map((_, r) => [r, col]);
  return patchCellStyle(table, cells, { 'text-align': align === 'left' ? undefined : align });
}

/** Table and chart cells of a slide (deck limit). */
export function countSlideCells(slide: Slide): number {
  let count = 0;
  const visit = (nodes: readonly SlideNode[]): void => {
    for (const node of nodes) {
      if (node.kind === 'table') count += node.rows.reduce((n, row) => row.cells.reduce((m, cell) => m + 1 + cellPictures(cell).length, n), 0);
      else if (node.kind === 'chart') count += chartCellCount(node.chart);
      else if (node.kind === 'box') visit(node.children);
    }
  };
  visit(slide.children);
  return count;
}

/** Embeds on a slide (per-slide limit). */
export function countSlideEmbeds(slide: Slide): number {
  let count = 0;
  const visit = (nodes: readonly SlideNode[]): void => {
    for (const node of nodes) {
      if (node.kind === 'embed') count += 1;
      else if (node.kind === 'box') visit(node.children);
    }
  };
  visit(slide.children);
  return count;
}

/* -------------------------------------------------------------------------- */
/* Pictures and clips                                                          */
/* -------------------------------------------------------------------------- */

/** Sets the picture of an image frame (clears any crop when the picture changes). */
export function setImageSource(node: ImageNode, src: string | undefined, alt?: string): ImageNode {
  const next = src === node.src || node.video ? { ...node } : forNewPicture(node);
  if (src !== node.src) {
    delete next.crop;
    if (src) {
      delete next.notShown;
      delete next.unloaded;
    }
    if (next.video?.still) {
      next.video = { ...next.video };
      delete next.video.still;
    }
  }
  if (src) next.src = src;
  else delete next.src;
  if (alt !== undefined) {
    if (alt) next.alt = cutText(alt, LIMITS.alt);
    else delete next.alt;
  }
  return next;
}

/** Endings of picture and clip files. */
const MEDIA_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'jfif', 'pjpg', 'pjpeg', 'pjp', 'gif', 'webp', 'avif', 'apng', 'svg', 'heic', 'heif', 'bmp', 'ico', 'tif', 'tiff', 'jxl', 'mp4', 'm4v', 'webm', 'mov']);
const endsInMediaExtension = (text: string): boolean => {
  const dot = text.lastIndexOf('.');
  return dot >= 0 && MEDIA_EXTENSIONS.has(text.slice(dot + 1).toLowerCase());
};
/** What is left once tool words are gone: digits, spaces and date or time punctuation only. */
const NUMBERING = new Set([...'0123456789()[].,:-']);
const TOOL_WORDS = /\b(?:screen ?(?:shot|cast)(?: from)?|screen recording|whatsapp (?:image|video)|image|photo|untitled|copy|pxl|at|am|pm)\b|\b(?:img|dsc[fn]?|vid)(?=\d|\b)/g;

/**
 * An alt text that only names a file: one word ending in a picture or clip
 * extension, or a camera or screenshot name made of tool words, dates and numbers.
 */
export function altIsFileName(alt: string): boolean {
  const text = alt.trim();
  if (!endsInMediaExtension(text)) return false;
  if (!/\s/.test(text)) return true;
  const words = text.toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/_/g, ' ').replace(TOOL_WORDS, ' ');
  return [...words].every((char) => NUMBERING.has(char) || char.trim() === '');
}

/** Nobody described the picture: no alt, or an alt that is only a file name. */
export function isUndescribed(node: ImageNode): boolean {
  return node.alt === undefined || altIsFileName(node.alt);
}

type Picture = ImageNode | SvgNode;

export function canBeDecorative(node: Picture): boolean {
  return node.kind === 'svg' || (!!node.src && !node.video);
}

export function isDecorative(node: Picture): boolean {
  return node.decorative === true && !node.alt && canBeDecorative(node);
}

export function withTypedAlt<T extends Picture>(node: T, alt: string): T {
  const next = { ...node };
  delete next.altKept;
  delete next.decorative;
  if (alt.trim()) next.alt = cutText(alt, LIMITS.alt);
  else delete next.alt;
  if (next.kind === 'svg') {
    if (next.alt) delete next.missingAlt;
    else next.missingAlt = true;
  }
  return next;
}

export function withDecorative<T extends Picture>(node: T, on: boolean, previous = ''): T {
  if (on === isDecorative(node) || !canBeDecorative(node)) return node;
  if (!on) return withTypedAlt(node, node.altKept ?? previous);
  const next = { ...node };
  next.decorative = true;
  next.altKept = node.alt?.trim() ? node.alt : '';
  next.alt = '';
  if (next.kind === 'svg') delete next.missingAlt;
  return next;
}

/**
 * A new picture in the frame isn't described yet: the decoration mark goes,
 * and so does an empty alt or one that only named the old file.
 */
export function forNewPicture(node: ImageNode): ImageNode {
  const { decorative: _decorative, altKept: _kept, notShown: _notShown, ...next } = node;
  if (next.alt !== undefined && (next.alt === '' || altIsFileName(next.alt))) delete next.alt;
  return next;
}

/** Sets or clears the crop. A zoom of 1 at the center is no crop, and neither is one of 1 on both axes of a stretched picture. */
export function setImageCrop(node: ImageNode, crop: Crop | undefined): ImageNode {
  const next: ImageNode = { ...node };
  const zoomed = (zoom: number): number => round2(Math.min(50, Math.max(1, zoom)));
  const down = crop?.down === undefined ? undefined : zoomed(crop.down);
  if (!crop || (zoomed(crop.zoom) === 1 && (down === undefined ? crop.x === 50 && crop.y === 50 : down === 1))) delete next.crop;
  else next.crop = { zoom: zoomed(crop.zoom), ...(down !== undefined && { down }), x: round2(Math.min(100, Math.max(0, crop.x))), y: round2(Math.min(100, Math.max(0, crop.y))) };
  return next;
}

/** `object-fit` of a picture: cover fills and crops, contain shows all. */
export function setImageFit(node: ImageNode, fit: 'cover' | 'contain' | 'fill'): ImageNode {
  const { crop, ...rest } = node;
  // Only a stretched picture has a zoom for each axis.
  const kept = crop && fit !== 'fill' ? { zoom: crop.zoom, x: crop.x, y: crop.y } : crop;
  return { ...rest, ...(kept && { crop: kept }), style: patchStyle(node.style, { 'object-fit': fit }) };
}

/** Patches the clip of an image frame; `null` removes the clip. */
export function setVideo(node: ImageNode, patch: Partial<VideoSpec> | null): ImageNode {
  const next: ImageNode = { ...node };
  if (patch === null) {
    delete next.video;
    return next;
  }
  const video: VideoSpec = { ...node.video, ...patch };
  // Only a clip that waits for a click can wait for a build step.
  if (video.src && !video.startOnClick) delete video.after;
  for (const key of Object.keys(video) as (keyof VideoSpec)[]) if (video[key] === undefined) delete video[key];
  if (video.src === undefined && video.link === undefined) delete next.video;
  else {
    next.video = video;
    delete next.decorative;
    delete next.altKept;
  }
  return next;
}

/**
 * Plays the hosted clip `link` in the frame of `node`. Marks and outline of
 * what it held go; a cover someone chose stays, one taken from the old clip
 * does not. An uploaded clip leaves nothing but its frame and description.
 */
export function setVideoLink(node: ImageNode, link: VideoLink): ImageNode {
  const uploaded = node.video?.src !== undefined;
  const changed = JSON.stringify(node.video?.link) !== JSON.stringify(link);
  const ownCover = node.video?.still === undefined || node.video.still === 'custom';
  const next = setVideo(uploaded ? setVideo(forNewPicture(node), null) : node, uploaded || (changed && !ownCover) ? { link, still: undefined } : { link });
  if (uploaded || (changed && !ownCover)) {
    delete next.src;
    delete next.crop;
  }
  delete next.notShown;
  delete next.outline;
  return next;
}

/* -------------------------------------------------------------------------- */
/* Factories                                                                   */
/* -------------------------------------------------------------------------- */

/** A new pinned text box. */
export function newTextBox(rect: Rect, text: string, style: StyleMap = {}): TextBoxNode {
  return pinNode({ kind: 'textbox', style, blocks: [{ kind: 'text', tag: 'p', style: {}, runs: plainRuns(text) }] }, rect) as TextBoxNode;
}

/** A new pinned table of `rows` × `cols` with a header row. */
export function newTable(rect: Rect, rows: number, cols: number, headerLabel: string): TableNode {
  const header: TableRow = { style: {}, cells: Array.from({ length: cols }, (_, c) => ({ tag: 'th' as const, runs: plainRuns(`${headerLabel} ${c + 1}`), style: {} })) };
  const body: TableRow[] = Array.from({ length: Math.max(0, rows - 1) }, () => ({ style: {}, cells: Array.from({ length: cols }, () => ({ tag: 'td' as const, runs: [], style: {} })) }));
  return pinNode({ kind: 'table', style: {}, rows: [header, ...body] }, { ...rect, h: rect.h }) as TableNode;
}

/** A new pinned picture frame. */
export function newImage(rect: Rect, src?: string, alt?: string): ImageNode {
  const node: ImageNode = { kind: 'image', style: { 'object-fit': 'cover' } };
  if (src) node.src = src;
  if (alt) node.alt = cutText(alt, LIMITS.alt);
  return pinNode(node, rect) as ImageNode;
}
