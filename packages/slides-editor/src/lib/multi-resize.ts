/**
 * Resizing several objects as one box, for the stage and the properties
 * panel: who takes part, how far the box may go, whether it keeps its
 * proportions, and what each member's style becomes for a new box.
 */

import {
  connectorBounds,
  isAncestorPath,
  isLocked,
  isPictureGroup,
  isPinned,
  isTextual,
  nodeAt,
  offsetAt,
  parentAt,
  patchNodeStyle,
  pathKey,
  pinnedRectOf,
  pxValue,
  rotationOf,
  round2,
  routeTurnPoints,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  stretchConnector,
  updateNodeAt,
  type ConnectorNode,
  type NodePath,
  type Rect,
  type Slide,
  type SlideNode,
  type StyleMap,
  type StylePatch,
} from '@openartifactsai/slides-core';
import { connectorEnds, RESIZE_FLOOR, resizeBox, rotate, unionRect, uprightBounds, type SizeRange } from '../components/stage/geometry.ts';
import { uiText } from '../i18n/locale.ts';
import { connectorStroke, headWings } from '../render/geometry.ts';
import { grows } from './scale.ts';

/** A picked element with its own box on the slide: unrotated, about the center it is drawn at. */
export interface ResizeMember {
  path: NodePath;
  rect: Rect;
  rotation?: number;
  /** The box its offsets count from, where that is not the slide. */
  host?: Rect;
}

export type MultiResizeCheck =
  | { ok: true; bounds: Rect; items: ResizeMember[] }
  | { ok: false; reason: string; locked?: true };

interface Sides {
  w: boolean;
  h: boolean;
}

const slideBox = (): Rect => ({ x: 0, y: 0, w: SLIDE_WIDTH, h: SLIDE_HEIGHT });

/** True for an object that is all length: a connector, a line or a rule. */
export function isStroke(node: SlideNode): boolean {
  return node.kind === 'connector' || node.kind === 'rule' || (node.kind === 'shape' && node.shape === 'line');
}

const fixed = (value: string | undefined): boolean => /^[\d.]+px$/.test(value ?? '');

/** The sides a resize writes on an element that stays in its row, column or grid. */
export function flowSides(layout: StyleMap, node: SlideNode): Sides {
  if (isStroke(node)) return { w: false, h: false };
  if (node.kind === 'image') return { w: true, h: true };
  const along = layout.display === 'grid' ? null : layout['flex-direction']?.startsWith('row') ? 'w' : 'h';
  const drawn = node.kind === 'icon' || node.kind === 'shape';
  const basis = fixed(node.style['flex-basis'] ?? node.style.flex?.trim().split(/\s+/)[2]);
  const sized = (side: 'w' | 'h', value: string | undefined): boolean =>
    side === along ? !grows(node.style) && (drawn || fixed(value) || basis) : drawn || fixed(value);
  return { w: sized('w', node.style.width), h: node.kind !== 'table' && sized('h', node.style.height) };
}

/** The sides a pinned element has a size of its own on; the others follow what is inside. */
function pinnedSides({ kind, style }: SlideNode): Sides {
  const written = (size: string | undefined, start: string | undefined, end: string | undefined): boolean =>
    size === undefined || size === 'auto' ? Boolean(start && start !== 'auto' && end && end !== 'auto') : true;
  return { w: written(style.width, style.left, style.right), h: kind !== 'table' && written(style.height, style.top, style.bottom) };
}

function layoutAt(slide: Slide, path: NodePath): StyleMap {
  return path.length > 1 ? (parentAt(slide, path)?.style ?? {}) : slide.style;
}

function sidesAt(slide: Slide, path: NodePath, node: SlideNode): Sides {
  return isPinned(node) ? pinnedSides(node) : flowSides(layoutAt(slide, path), node);
}

/** A connector whose ends both follow other elements goes where they go. */
function held(node: SlideNode): boolean {
  return node.kind === 'connector' && Boolean(node.startTarget && node.endTarget);
}

function takesPart(slide: Slide, path: NodePath, node: SlideNode): boolean {
  if (parentAt(slide, path)?.group || held(node)) return false;
  if (isPinned(node)) return true;
  const sides = flowSides(layoutAt(slide, path), node);
  return sides.w || sides.h;
}

/** The two ends of a stroke on the slide. */
export function strokeEnds(node: SlideNode, member: ResizeMember): [{ x: number; y: number }, { x: number; y: number }] | null {
  if (node.kind === 'connector') {
    const host = member.host ?? slideBox();
    return connectorEnds(node, host.w, host.h)?.map((end) => ({ x: end.x + host.x, y: end.y + host.y })) as ReturnType<typeof strokeEnds>;
  }
  const { rect, rotation = 0 } = member;
  const upright = node.kind === 'rule' && rect.h > rect.w;
  const arm = rotate(upright ? { x: 0, y: rect.h / 2 } : { x: rect.w / 2, y: 0 }, rotation);
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const near = (n: number): number => Math.round(n * 1e4) / 1e4;
  return [{ x: near(cx - arm.x), y: near(cy - arm.y) }, { x: near(cx + arm.x), y: near(cy + arm.y) }];
}

/** The upright box a member fills on the slide; a connector fills only the line it runs along. */
export function memberBounds(node: SlideNode, member: ResizeMember): Rect {
  if (node.kind !== 'connector') return uprightBounds({ ...member.rect, rotation: member.rotation ?? 0 });
  const ends = strokeEnds(node, member);
  if (!ends) return member.rect;
  if (node.turn) {
    return unionRect(routeTurnPoints(ends[0].x, ends[0].y, ends[1].x, ends[1].y, node.turn).map(([x, y]) => ({ x, y, w: 0, h: 0 })))!;
  }
  const host = member.host ?? slideBox();
  const own = connectorBounds(node, host.w, host.h)!;
  return { x: own.x + host.x, y: own.y + host.y, w: own.w, h: own.h };
}

/** The room a member takes that a resize can change: its bounds, or for a line the way between its ends, however thick it is. */
export function memberSpan(node: SlideNode, member: ResizeMember): Rect {
  const ends = isStroke(node) && node.kind !== 'connector' && strokeEnds(node, member);
  return ends ? unionRect(ends.map((end) => ({ ...end, w: 0, h: 0 })))! : memberBounds(node, member);
}

/** Why none of the picked elements can be resized together. */
function refusal(slide: Slide, picked: readonly { path: NodePath; node: SlideNode }[]): string {
  const inGroup = picked.filter(({ path }) => parentAt(slide, path)?.group).length;
  if (inGroup === picked.length) return uiText('Objects inside a group can\u2019t be resized together yet. Resize them one at a time, or resize the group.');
  if (inGroup || picked.some(({ node }) => isPinned(node))) return uiText('These objects can\u2019t be resized together.');
  return picked.every(({ node }) => node.kind === 'image' || ((node.kind === 'icon' || node.kind === 'shape') && !isStroke(node)) || (!isStroke(node) && fixed(node.style.width)))
    ? uiText('These can\u2019t be resized together in their row, column, or grid. Resize them one at a time, or drag them out first.')
    : uiText('These can\u2019t be resized together in their row, column, or grid. Drag them out first.');
}

/**
 * Whether the elements at `paths` can be resized as one box: the box, and
 * the members that change with it (those left out follow their container, or
 * the elements they are attached to), or why none of them can.
 */
export function checkMultiResize(slide: Slide, paths: readonly NodePath[], measured?: ReadonlyMap<string, Omit<ResizeMember, 'path'> | Rect>): MultiResizeCheck {
  const top = paths.filter((path) => !paths.some((other) => isAncestorPath(other, path)));
  const picked = top.flatMap((path) => {
    const node = nodeAt(slide, path);
    return node ? [{ path, node }] : [];
  });
  if (top.length < 2 || picked.length < top.length) return { ok: false, reason: uiText('These objects can\u2019t be resized together.') };
  if (top.some((path) => isLocked(slide, path))) return { ok: false, reason: uiText('These objects can\u2019t be resized together.'), locked: true };
  const members = picked.flatMap(({ path, node }) => {
    const seen = measured?.get(pathKey(path));
    const own = node.kind === 'connector' ? connectorBounds(node) : pinnedRectOf(node);
    if (seen && 'rect' in seen) return [{ node, member: { ...seen, path } }];
    const rect = seen ?? own;
    return rect ? [{ node, member: { path, rect, ...(rotationOf(node) ? { rotation: rotationOf(node) } : {}) } }] : [];
  });
  const items = members.filter(({ node, member }) => takesPart(slide, member.path, node)).map(({ member }) => member);
  const bounds = unionRect(members.filter(({ node }) => !held(node)).map(({ node, member }) => memberBounds(node, member)));
  if (!items.length || !bounds) return { ok: false, reason: refusal(slide, picked) };
  return { ok: true, bounds, items };
}

/** The least size a group can take before one of its layers would get too small. */
function groupFloor(node: SlideNode, side: 'w' | 'h', size: number): number {
  if (node.kind !== 'box' || !node.group) return 0;
  return Math.max(0, ...node.children.map((child) => {
    const own = isStroke(child) ? undefined : pinnedRectOf(child)?.[side];
    return own && own >= RESIZE_FLOOR ? (Math.max(RESIZE_FLOOR, groupFloor(child, side, own)) / own) * size : 0;
  }));
}

/** How small and how large the box around several members can get before one of them has no room to follow. */
export function multiResizeLimits(slide: Slide, items: readonly ResizeMember[], bounds: Rect): SizeRange {
  const least = { w: 0, h: 0 };
  const most = { w: Infinity, h: Infinity };
  for (const { path, rect } of items) {
    const node = nodeAt(slide, path);
    if (!node || isStroke(node)) continue;
    const sides = sidesAt(slide, path, node);
    for (const side of ['w', 'h'] as const) {
      const size = Math.round(rect[side]);
      if (!sides[side] || size <= 0) continue;
      const floor = Math.max(RESIZE_FLOOR, groupFloor(node, side, size));
      // One that is smaller already does not hold the others back.
      if (size >= floor) least[side] = Math.max(least[side], floor / size);
      const page = side === 'w' ? SLIDE_WIDTH : SLIDE_HEIGHT;
      if (!isPinned(node)) most[side] = Math.min(most[side], Math.max(page, size) / size);
    }
  }
  const limit = (side: 'w' | 'h'): number => Math.max(least[side] * bounds[side], Math.min(RESIZE_FLOOR, bounds[side]));
  const reach = (side: 'w' | 'h'): number => (bounds[side] && most[side] < Infinity ? most[side] * bounds[side] : Infinity);
  return { min: { w: limit('w'), h: limit('h') }, max: { w: reach('w'), h: reach('h') } };
}

/** How the frame around the members went from one box to another. A side of no length keeps its factor at 1. */
interface Mapping {
  sx: number;
  sy: number;
  from: Rect;
  to: Rect;
}

/** Moves the start of a pinned node and, on the sides it has a size of its own, its size. An axis that did not change keeps its writing. */
function placeNode(slide: Slide, member: ResizeMember, next: Rect, sides: Sides): Slide {
  const { path, rect, host } = member;
  const style = nodeAt(slide, path)!.style;
  const patch: StylePatch = {};
  const place = (start: 'left' | 'top', end: 'right' | 'bottom', size: 'width' | 'height', at: 'x' | 'y', side: 'w' | 'h'): void => {
    const resized = sides[side] && Math.abs(next[side] - rect[side]) >= 0.005;
    const shift = next[at] - rect[at];
    if (!resized && Math.abs(shift) < 0.005) return;
    const own = /^(-?[\d.]+)px$/.exec(style[start] ?? '');
    patch[start] = offsetAt(path, round2(own ? Number(own[1]) + shift : next[at] - (host?.[at] ?? 0)));
    patch[end] = undefined;
    if (resized || (sides[side] && !style[size])) patch[size] = pxValue(Math.max(1, round2(next[side])));
  };
  place('left', 'right', 'width', 'x', 'w');
  place('top', 'bottom', 'height', 'y', 'h');
  return Object.keys(patch).length ? patchNodeStyle(slide, path, patch) : slide;
}

/** The box around several members with a side or a size of it typed in, as far as the members can follow. */
export function unionAfterEntry(slide: Slide, items: readonly ResizeMember[], bounds: Rect, entry: Partial<Rect>): Rect {
  const delta = { x: (entry.w ?? bounds.w) - bounds.w, y: (entry.h ?? bounds.h) - bounds.h };
  const rules = { keepRatio: selectionKeepsRatio(slide, items), range: multiResizeLimits(slide, items, bounds) };
  const { w, h } = delta.x || delta.y ? resizeBox({ ...bounds, rotation: 0 }, { hx: 1, hy: 1 }, delta, rules) : bounds;
  return { x: entry.x ?? bounds.x, y: entry.y ?? bounds.y, w, h };
}

/** The distance between the ends of a connector that its arrowheads need. */
export function arrowRoom(node: ConnectorNode): number {
  const stroke = connectorStroke(node);
  return [node.headStart, node.headEnd].reduce(
    (room, kind) => (kind === 'none' ? room : room - headWings({ tip: [0, 0], dir: [1, 0], kind }, stroke, node.headSize)[0][0]),
    0,
  );
}

function resizeConnector(node: ConnectorNode, member: ResizeMember, { sx, sy, from, to }: Mapping): ConnectorNode {
  const host = member.host ?? slideBox();
  const before = connectorEnds(node, host.w, host.h);
  if (!before || !node.points) return node;
  const shift = { x: to.x - from.x * sx + host.x * (sx - 1), y: to.y - from.y * sy + host.y * (sy - 1) };
  const next = stretchConnector(node, host.w, host.h, sx, sy, shift);
  const [a, b] = connectorEnds(next, host.w, host.h)!;
  const span = Math.hypot(b.x - a.x, b.y - a.y);
  const was = Math.hypot(before[1].x - before[0].x, before[1].y - before[0].y);
  const room = arrowRoom(node);
  const points = { ...next.points! };
  if (was > room && span < room) {
    const [tail, tip, length] = span > 0.01 ? [a, b, span] : [before[0], before[1], was];
    const arm = { x: (((tip.x - tail.x) / length) * room) / 2, y: (((tip.y - tail.y) / length) * room) / 2 };
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const px = (value: number) => ({ value: round2(value), unit: 'px' as const });
    Object.assign(points, { x1: px(mid.x - arm.x), y1: px(mid.y - arm.y), x2: px(mid.x + arm.x), y2: px(mid.y + arm.y) });
  }
  // An attached end stays with the element it is attached to.
  if (node.startTarget) Object.assign(points, { x1: node.points.x1, y1: node.points.y1 });
  if (node.endTarget) Object.assign(points, { x2: node.points.x2, y2: node.points.y2 });
  return { ...next, points };
}

/** A line or rule follows its two ends and keeps its thickness, which is also the least it is long. */
function resizeLine(slide: Slide, node: SlideNode, member: ResizeMember, map: (p: { x: number; y: number }) => { x: number; y: number }): Slide {
  const [a, b] = strokeEnds(node, member)!;
  const [p, q] = [map(a), map(b)];
  const { rect, rotation = 0 } = member;
  const upright = node.kind === 'rule' && rect.h > rect.w;
  const long = Math.max(1, Math.min(rect.w, rect.h), Math.hypot(q.x - p.x, q.y - p.y));
  const w = upright ? rect.w : long;
  const h = upright ? long : rect.h;
  const angle = round2((Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI - (upright ? 90 : 0));
  const next = { x: (p.x + q.x - w) / 2, y: (p.y + q.y - h) / 2, w, h };
  const placed = placeNode(slide, member, next, { w: !upright, h: upright });
  const turned = Math.abs(((angle - rotation + 540) % 360) - 180) >= 0.01 && Math.hypot(q.x - p.x, q.y - p.y) > 0.01;
  return turned ? patchNodeStyle(placed, member.path, { transform: `rotate(${angle}deg)` }) : placed;
}

/** Every member as it is when the box around them goes from `from` to `to`. */
export function resizeMultipleNodes(slide: Slide, items: readonly ResizeMember[], from: Rect, to: Rect): Slide {
  const sx = from.w ? to.w / from.w : 1;
  const sy = from.h ? to.h / from.h : 1;
  const mapping = { sx, sy, from, to };
  if (Math.abs(sx - 1) < 1e-9 && Math.abs(sy - 1) < 1e-9 && to.x === from.x && to.y === from.y) return slide;
  const map = (p: { x: number; y: number }): { x: number; y: number } => ({ x: to.x + (p.x - from.x) * sx, y: to.y + (p.y - from.y) * sy });
  let next = slide;
  for (const member of items) {
    const { path, rect } = member;
    const node = nodeAt(next, path);
    if (!node) continue;
    if (node.kind === 'connector') {
      if (node.points) next = updateNodeAt(next, path, () => resizeConnector(node, member, mapping));
    } else if (!isPinned(node)) {
      const layout = layoutAt(next, path);
      const sides = flowSides(layout, node);
      const patch: StylePatch = {};
      if (sides.w && sx !== 1) patch.width = pxValue(Math.max(1, round2(rect.w * sx)));
      if (sides.h && sy !== 1) patch.height = pxValue(Math.max(1, round2(rect.h * sy)));
      const across = layout['flex-direction']?.startsWith('row') && layout.display !== 'grid';
      if (across ? patch.width : patch.height) Object.assign(patch, { flex: undefined, 'flex-grow': undefined, 'flex-basis': undefined });
      if (Object.keys(patch).length) next = patchNodeStyle(next, path, patch);
    } else if (isStroke(node)) {
      next = resizeLine(next, node, member, map);
    } else {
      const center = map({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
      const w = rect.w * sx;
      const h = rect.h * sy;
      next = placeNode(next, member, { x: center.x - w / 2, y: center.y - h / 2, w, h }, pinnedSides(node));
    }
  }
  return next;
}

/** Whether a node offers Lock ratio. Pictures always resize by their own rules; tables and lines never keep a ratio. */
export function ratioEligible(node: SlideNode): boolean {
  if (node.kind === 'table' || node.kind === 'connector' || node.kind === 'rule' || node.kind === 'image') return false;
  return !(node.kind === 'shape' && node.shape === 'line');
}

/** A circle, or a box rounded at least half way: these keep their ratio until told otherwise. */
function round(node: SlideNode): boolean {
  if (node.kind === 'shape' && node.shape === 'ellipse') return true;
  const radius = parseFloat(String(node.style['border-radius'] ?? ''));
  return Number.isFinite(radius) && radius >= 256;
}

/** Whether a `width` × `height` node keeps its ratio while resized. */
export function ratioLocked(node: SlideNode, width: number, height: number): boolean {
  if (!ratioEligible(node)) return false;
  if (node.keepRatio !== undefined) return node.keepRatio;
  const inherited = node.kind === 'box' && node.group === true && node.children.some((child) => child.keepRatio === true);
  return inherited || (round(node) && Math.abs(width - height) < 0.5);
}

/**
 * Whether the element at `path`, drawn at `size`, keeps its ratio where it
 * sits. Turned text never does. Deeper than one level in a group, and
 * directly in the slide's own layout, only a setting of its own counts. In
 * a row, column or grid its written size has to be the one it is drawn at.
 */
export function ratioLockedAt(slide: Slide, path: NodePath, size: { w: number; h: number }): boolean {
  const node = nodeAt(slide, path);
  if (!node || !ratioLocked(node, size.w, size.h) || (isTextual(node) && turned(node))) return false;
  const flows = !isPinned(node);
  if (flows) {
    const drawnAsWritten = ([['width', 'w'], ['height', 'h']] as const).every(([property, side]) => !fixed(node.style[property]) || Math.abs(parseFloat(node.style[property]!) - size[side]) < 1);
    if (node.style['min-height'] !== node.style['max-height'] || !drawnAsWritten) return false;
  }
  const deep = path.slice(0, -2).some((_, i) => {
    const above = nodeAt(slide, path.slice(0, i + 1));
    return above?.kind === 'box' && above.group === true;
  });
  return !(deep || (flows && path.length === 1)) || node.keepRatio === true;
}

function turned(node: SlideNode): boolean {
  return Boolean(node.style.transform && node.style.transform !== 'none');
}

/**
 * Whether several elements resized as one box keep its proportions: when
 * one of them would come out skewed (it is turned, it is a picture) or is
 * set to keep its own, or when each of them would alone.
 */
export function selectionKeepsRatio(slide: Slide, members: readonly ResizeMember[]): boolean {
  const solid = members.flatMap(({ path, rect }) => {
    const node = nodeAt(slide, path);
    return node && !isStroke(node) ? [{ path, node, rect }] : [];
  });
  const holds = ({ path, node }: { path: NodePath; node: SlideNode }): boolean =>
    node.kind === 'image' || isPictureGroup(node) ||
    (node.keepRatio ?? (node.kind === 'box' && node.group === true && node.children.some((child) => child.keepRatio === true))) ||
    path.some((_, i) => turned(nodeAt(slide, path.slice(0, i + 1))!));
  return solid.some(holds) || (solid.length > 0 && solid.every(({ path, node, rect }) => node.kind === 'icon' || ratioLockedAt(slide, path, rect)));
}

/**
 * A node sized to `width` × `height` from `original`. An ellipse with no
 * setting of its own that is sized into a circle is marked unlocked, so the
 * circle does not quietly start keeping its ratio.
 */
export function ratioAfterSize(node: SlideNode, width: number, height: number, original: SlideNode = node): SlideNode {
  if (original.keepRatio !== undefined) return node;
  const { keepRatio: _setting, ...rest } = node;
  return ratioLocked(rest as SlideNode, width, height) ? ({ ...rest, keepRatio: false } as SlideNode) : (rest as SlideNode);
}

/** `own` set to `size` with `other` scaled to match, to a hundredth of a pixel and at least 1. */
export function ratioSize(size: number, own: number, other: number): [number, number] {
  if (!(own > 0 && other > 0)) return [size, other];
  return [size, Math.max(1, Math.round(((other * size) / own) * 100) / 100)];
}

/** Whether a drag keeps the ratio. Locked nodes and pictures keep it unless Cmd/Ctrl is held without Shift; others keep it with Shift. */
export function dragKeepsRatio(lockedByDefault: boolean, keys: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }, shiftLocks = true): boolean {
  return lockedByDefault ? keys.shiftKey || !(keys.metaKey || keys.ctrlKey) : shiftLocks && keys.shiftKey;
}
