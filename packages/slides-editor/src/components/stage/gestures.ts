/**
 * Pointer gestures on the stage: moving, resizing and rotating elements,
 * dragging connector ends, marquee selection, drawing new elements,
 * dragging the stage itself to scroll it.
 *
 * Moves preview by shifting the drawn elements with the CSS `translate`
 * property (nothing reflows until the drop); the other gestures preview a
 * draft slide (see `useStageGesture`). Every gesture that changes the slide
 * commits one undo step on pointer-up and leaves nothing behind on Escape.
 */

import { uiText } from '../../i18n/locale.ts';
import {
  boxPaints,
  comparePaths,
  duplicateNodes,
  isAncestorPath,
  isDrawingPiece,
  isLocked,
  isLooseGroup,
  isPictureGroup,
  isPinned,
  moveLayer,
  moveMember,
  nodeAt,
  nodeText,
  parsePathKey,
  patchNodeStyle,
  pathKey,
  pxValue,
  roomOf,
  rotationOf,
  samePath,
  setNodeRect,
  pinnedRectOf,
  setRotation,
  settleMoved,
  SLIDE_WIDTH,
  tidyLeftBoxes,
  updateNodeAt,
  translateConnector,
  type ConnectorNode,
  type NodePath,
  type Rect,
  type Slide,
  type SlideNode,
  type StylePatch,
} from '@openartifactsai/slides-core';
import { SLIDE_HEIGHT, TEXT_DEFAULTS } from '@openartifactsai/slides-core';
import { flushSync } from 'react-dom';
import { FLOW_ROOT_KEY } from '../../render/SlideView.tsx';
import { drawnConnector } from '../../render/anchors.ts';
import { bendAt } from '../../render/geometry.ts';
import { attachEnd, hasEnds, lineRun, nearestPort, setCurve, snapPorts } from './links.ts';
import { useDeck } from '../../state/deck.ts';
import { stageScale, useView, type Tool } from '../../state/view.ts';
import { changeSlide, editableEntry, insertPinned, insertShape, insertTextBox, isLayoutOnly, newShape, pinAt, refuse, selectableElements, selectableFor, stageSpills } from '../../services/commands.ts';
import { currentSlide } from '../../services/commands.ts';
import { slideTooFull } from '../../services/deck-room.ts';
import { framesStored, withFramePictures } from '../../services/frame-pictures.ts';
import { placeText } from '../../lib/insert-place.ts';
import { drawnBox, laidOutBox } from '../../services/stage-measure.ts';
import { withEvenPlaces, type MoveSnap, type StillBox } from '../../lib/equal-gap.ts';
import { makeCardSlide } from '../../services/whole-slide.ts';
import { allLocked, lockedReason, lockRefusal, sweepTargets } from '../../lib/locks.ts';
import { keepOnSlide } from '../../lib/outside.ts';
import { checkMultiResize, dragKeepsRatio, multiResizeLimits, ratioLockedAt, resizeMultipleNodes, selectionKeepsRatio, type ResizeMember } from '../../lib/multi-resize.ts';
import { flowStays, leaveFlow, type FlowBreakout } from '../../lib/union-resize.ts';
import { carriedCard, listGapAt } from './carry.ts';
import {
  connectorEnds,
  elementGuides,
  elementOf,
  holdsPoint,
  hostRect,
  intersects,
  measure,
  measureBox,
  rectFromPoints,
  resizeBox,
  shiftPaths,
  slideGuides,
  snapRect,
  toSlidePoint,
  unionRect,
  withConnectorEnds,
  type Box,
  type Guides,
  type Handle,
  type SizeRange,
  snapSides,
} from './geometry.ts';
import { dragInFlow, type FlowDragging } from './flow-drag.ts';
import { SLIP } from './last-press.ts';
import { settlePress } from './press-through.ts';
import { useStageGesture } from './store.ts';
import { liftOff } from './touch-press.ts';
import { dragSlop, track, type DragPoint, type DragView } from './track.ts';
import { uncoveredStage } from '../StageChrome.tsx';

/** What a gesture needs to know about the stage. */
export interface StageContext {
  /** The rendered slide (`[data-open-artifacts-slide]`). */
  root: HTMLElement;
  /** Screen pixels per slide pixel. */
  scale: number;
  slideId: string;
}

/** Screen pixels the pointer travels before a press becomes a drag. */
export const DRAG_THRESHOLD = 3;
/** Screen pixels within which an edge snaps to a guide. */
const SNAP_DISTANCE = 6;

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

/** The slide as stored (not the draft). */
function storedSlide(ctx: StageContext): Slide | null {
  return useDeck.getState().slides[ctx.slideId]?.slide ?? null;
}

/** True when the slide on stage may be changed by this viewer. */
export function stageEditable(ctx: StageContext): boolean {
  return editableEntry(ctx.slideId) !== null;
}

/** The node path under an event target, or null for the background / flow layer. */
export function hitPath(target: EventTarget | null, root: HTMLElement): NodePath | null {
  if (!(target instanceof Element) || !root.contains(target)) return null;
  const el = target.closest('[data-open-artifacts-path]');
  if (!el || !root.contains(el)) return null;
  const key = el.getAttribute('data-open-artifacts-path') ?? '';
  if (key === FLOW_ROOT_KEY || key === '') return null;
  return parsePathKey(key);
}

/** How a press was made. One that is not `plain` (another button, or a modifier held) stays with what is selected. */
export interface Press {
  pointer: string;
  plain: boolean;
}

const CLICK: Press = { pointer: 'mouse', plain: true };

export function pressOf(event: Pick<PointerEvent, 'pointerType' | 'button' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey'>): Press {
  return { pointer: event.pointerType, plain: event.button !== 2 && !(event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) };
}

/** What a press at a client point can land on, topmost first: everything there but what draws nothing under it (see `press-through.ts`). */
export function stackAt(ctx: StageContext, slide: Slide, clientX: number, clientY: number, press: Press = CLICK): Element[] {
  const held = press.plain ? [] : useView.getState().selection.flatMap((path) => elementOf(ctx.root, path) ?? []);
  return settlePress(clientX, clientY, {
    root: ctx.root,
    pointer: press.pointer,
    held: (el) => held.some((kept) => kept.contains(el) || el.contains(kept)),
    locked: (el) => {
      const path = hitPath(el, ctx.root);
      return path !== null && isLocked(slide, path);
    },
    piece: (el) => {
      const path = hitPath(el, ctx.root);
      return path !== null && isDrawingPiece(slide, path);
    },
  });
}

/**
 * The element a press at a client point selects. Boxes that only lay out
 * their children (an unfilled layer, say) let the press through to what
 * lies under them.
 */
export function pickAt(ctx: StageContext, slide: Slide, clientX: number, clientY: number, selection: readonly NodePath[], press?: Press): NodePath | null {
  const seen = new Set<string>();
  for (const el of stackAt(ctx, slide, clientX, clientY, press)) {
    const hit = hitPath(el, ctx.root);
    if (!hit) continue;
    const key = pathKey(hit);
    if (seen.has(key)) continue;
    seen.add(key);
    const path = selectableFor(slide, hit, selection);
    if (path) return path;
  }
  return null;
}

/** The deepest element at a client point (double-click enters groups to it). */
export function deepestAt(ctx: StageContext, slide: Slide, clientX: number, clientY: number, press?: Press): NodePath | null {
  for (const el of stackAt(ctx, slide, clientX, clientY, press)) {
    const hit = hitPath(el, ctx.root);
    if (!hit) continue;
    for (let depth = hit.length; depth >= 1; depth--) {
      const prefix = hit.slice(0, depth);
      const node = nodeAt(slide, prefix);
      if (node && !isLayoutOnly(node)) return prefix;
    }
  }
  return null;
}

/** The stage as it is now: it may be scrolled and zoomed during a gesture. */
function stageNow(ctx: StageContext): StageContext {
  return { ...ctx, scale: ctx.root.getBoundingClientRect().width / SLIDE_WIDTH };
}

/** Where the pointer is on the slide. */
function pointAt(ctx: StageContext, at: Pick<PointerEvent, 'clientX' | 'clientY'>): { x: number; y: number } {
  return toSlidePoint(ctx.root, at.clientX, at.clientY, stageNow(ctx).scale);
}

/** The view a gesture goes on in while it is scrolled or zoomed. */
function dragView(ctx: StageContext): DragView | null {
  const scroller = ctx.root.closest<HTMLElement>('[data-open-artifacts-stage]');
  return scroller && {
    scroller,
    area: () => uncoveredStage(scroller),
    onZoom: (listener) => useView.subscribe((state, before) => {
      if (stageScale(state) !== stageScale(before)) requestAnimationFrame(listener);
    }),
  };
}

/** The row and column of the table cell at a client point. */
export function cellAt(ctx: StageContext, clientX: number, clientY: number): readonly [number, number] | null {
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    const cell = ctx.root.contains(el) ? el.closest('[data-open-artifacts-cell]')?.getAttribute('data-open-artifacts-cell') : null;
    const [row, column] = cell?.split(':').map(Number) ?? [];
    if (row !== undefined && column !== undefined) return [row, column];
  }
  return null;
}

/**
 * Brings the focus to the stage for a press it handles itself: a field being typed in commits, a live artifact on the
 * slide gives the keyboard back, and a deck framed by another page asks for it.
 */
export function takeFocus(root: HTMLElement): void {
  const { activeElement } = document;
  const framed = activeElement instanceof HTMLIFrameElement;
  if (framed || (activeElement instanceof HTMLElement && activeElement !== document.body && !root.contains(activeElement))) activeElement.blur();
  if (framed || !document.hasFocus()) window.focus();
}

/** Guides for a gesture: the slide's plus every other element's edges and centers. */
function guidesExcept(ctx: StageContext, slide: Slide, moving: readonly NodePath[]): Guides {
  const rects: Rect[] = [];
  for (const path of selectableElements(slide)) {
    if (moving.some((m) => samePath(m, path) || isAncestorPath(m, path) || isAncestorPath(path, m))) continue;
    const el = elementOf(ctx.root, path);
    if (el) rects.push(measureBox(ctx.root, el, ctx.scale, 0));
  }
  const base = slideGuides();
  const others = elementGuides(rects);
  const deckGuides = useDeck.getState().index.guides;
  return {
    x: [...base.x, ...others.x, ...(deckGuides?.x ?? [])],
    y: [...base.y, ...others.y, ...(deckGuides?.y ?? [])],
  };
}

/** What a move snaps to: guide lines, and the boxes it keeps even gaps to. */
interface Still {
  guides: Guides;
  boxes: StillBox[];
}

/** Everything a move of `moving` can line up with or stand evenly between. */
function stillExcept(ctx: StageContext, slide: Slide, moving: readonly NodePath[]): Still {
  const boxes: StillBox[] = [];
  const collect = (node: SlideNode, path: NodePath, inside: Rect | null): void => {
    if (node.kind === 'connector' || moving.some((m) => samePath(m, path))) return;
    const el = paintsSomething(node) ? elementOf(ctx.root, path) : null;
    const box = el && measureBox(ctx.root, el, ctx.scale, 0);
    if (box) boxes.push({ x: box.x, y: box.y, w: box.w, h: box.h, inside });
    if (node.kind === 'box') node.children.forEach((child, i) => collect(child, [...path, i], box ?? inside));
  };
  slide.children.forEach((child, i) => collect(child, [i], null));
  return { guides: guidesExcept(ctx, slide, moving), boxes };
}

/** True when there is something to see of a node itself. */
function paintsSomething(node: SlideNode): boolean {
  if (node.kind === 'box') return Boolean(node.group) || boxPaints(node.style);
  return node.kind !== 'text' || boxPaints(node.style) || nodeText(node).trim() !== '';
}

/** Selected paths without descendants of other selected paths, in document order. */
function topmost(paths: readonly NodePath[]): NodePath[] {
  return paths.filter((p) => !paths.some((q) => isAncestorPath(q, p))).sort(comparePaths);
}

/** A node's own box on the slide (unrotated, with its rotation). */
function boxOf(ctx: StageContext, slide: Slide, path: NodePath): Box | null {
  const el = elementOf(ctx.root, path);
  const node = nodeAt(slide, path);
  return el && node ? measureBox(ctx.root, el, ctx.scale, rotationOf(node), Boolean(node.style.transform && node.style.transform !== 'none')) : null;
}

/** True for a press within something selected, whatever lies over it there: a drag from there moves the selection. */
export function pressedWithin(ctx: StageContext, slide: Slide, selection: readonly NodePath[], clientX: number, clientY: number): boolean {
  const nodes = selection.map((path) => nodeAt(slide, path));
  if (allLocked(slide, selection) || nodes.every((node) => node?.kind === 'connector')) return false;
  const at = toSlidePoint(ctx.root, clientX, clientY, ctx.scale);
  return selection.some((path, i) => {
    const node = nodes[i];
    // The box of a bent line says little about where the line is.
    const box = node?.kind === 'connector' && node.bend ? null : boxOf(ctx, slide, path);
    return box !== null && holdsPoint(box, at);
  });
}

/** Commits a draft slide made by a gesture. The groups around the element at `resized` fit their members again. */
function commitDraft(ctx: StageContext, label: string, resized?: NodePath): void {
  const draft = useStageGesture.getState().draft;
  const before = storedSlide(ctx);
  const slide = draft && before && resized && resized.length > 1 ? settleMoved(before, draft.slide, [resized], (path) => drawnBox(draft.slide, path)) : draft?.slide;
  useStageGesture.getState().reset();
  if (draft && slide && draft.slideId === ctx.slideId) changeSlide(ctx.slideId, label, () => slide);
}

/* -------------------------------------------------------------------------- */
/* Move                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Drags the selected elements. Pinned elements get new offsets; flow
 * elements change places in their container while the drag keeps to it, and
 * are pinned where they were dropped otherwise. Shift keeps the move on one
 * axis, ⌘/Ctrl turns snapping off, Alt drops copies instead. `opens` is
 * called instead of a move when a press that ends a double click slips, or
 * when what it landed on is drawn again before the release. `click` is called
 * when the press is let go where it landed.
 */
export function startMove(ctx: StageContext, event: PointerEvent | React.PointerEvent, selection: readonly NodePath[], opens?: () => void, click?: () => void): void {
  const slide = storedSlide(ctx);
  if (!slide || !stageEditable(ctx)) return;
  const paths = topmost(selection.filter((p) => nodeAt(slide, p)));
  if (paths.length === 0) return;
  const held = paths.some((p) => isLocked(slide, p));
  const elements = paths.map((p) => elementOf(ctx.root, p));
  if (elements.some((el) => !el)) return;
  const boxes = paths.map((p) => boxOf(ctx, slide, p)!);
  const bounds = unionRect(elements.map((el) => measureBox(ctx.root, el!, ctx.scale, 0)))!;
  const saved = elements.map((el) => el!.style.translate);
  const putDown = event.pointerType === 'touch' ? liftOff(elements.map((el) => el!)) : null;
  const from = pointAt(ctx, event);
  const landed = event.target as Element;
  // What the move lines up with: everything that stays, which is everything when it leaves the elements and drops copies.
  let still: { move: Still; copy: Still } | null = null;
  let flow: FlowDragging | null = null;
  const carried = carriedCard(slide, paths);
  const stage = dragView(ctx);
  let [dx, dy] = [0, 0];
  let gap: number | null = null;
  let moving = false;
  let slipped = false;
  // The stage doesn't scroll while the pointer is over the slide list.
  const view = stage && { ...stage, area: () => (gap === null ? stage.area() : { left: 0, top: 0, right: 0, bottom: 0 }) };

  // A drawn order can put other elements at these paths, so they are looked up each time.
  const shift = (translate: (i: number) => string): void => {
    paths.forEach((path, i) => {
      const el = elementOf(ctx.root, path);
      if (el) el.style.translate = translate(i);
    });
  };
  const restore = (): void => {
    flow?.stop();
    putDown?.();
    shift((i) => saved[i]!);
    useStageGesture.getState().reset();
  };
  const follow = (e: DragPoint): void => {
    const to = pointAt(ctx, e);
    dx = to.x - from.x;
    dy = to.y - from.y;
    if (e.shiftKey) {
      if (Math.abs(dx) > Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    const free = !(e.metaKey || e.ctrlKey);
    const keys = paths.map(pathKey);
    if (free && !e.altKey && flow?.follow({ x: dx, y: dy })) {
      useStageGesture.getState().set({ move: { keys, dx, dy }, guides: null, gaps: null });
      return;
    }
    flow?.stop();
    let snap: MoveSnap | null = null;
    if (free && still) {
      const moved = { ...bounds, x: bounds.x + dx, y: bounds.y + dy };
      const { guides, boxes: others } = e.altKey ? still.copy : still.move;
      const reach = SNAP_DISTANCE / stageNow(ctx).scale;
      snap = withEvenPlaces(moved, snapRect(moved, guides, reach), others, reach, { x: !e.shiftKey || dy === 0, y: !e.shiftKey || dx === 0 });
      dx += snap.dx;
      dy += snap.dy;
    }
    if (!stageSpills(ctx.slideId)) ({ dx, dy } = keepOnSlide(boxes, dx, dy));
    shift(() => `${dx}px ${dy}px`);
    useStageGesture.getState().set({ move: { keys, dx, dy }, guides: snap?.lines ?? null, gaps: snap?.gaps ?? null });
  };

  track(event, {
    move(e) {
      if (!moving) {
        const travel = Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY);
        if (travel < dragSlop(event.pointerType)) return;
        slipped = opens !== undefined;
        if (slipped && travel <= SLIP) return;
        moving = true;
        still = { move: stillExcept(ctx, slide, paths), copy: stillExcept(ctx, slide, []) };
        if (!held) flow = dragInFlow(ctx, slide, paths, from);
        if (useView.getState().textEdit) useView.getState().endTextEdit();
      }
      gap = carried === undefined ? null : listGapAt(e);
      if (carried !== undefined && gap !== null) {
        flow?.stop();
        shift((i) => saved[i]!);
        dx = 0;
        dy = 0;
        useStageGesture.getState().set({ move: { keys: paths.map(pathKey), dx, dy }, guides: null, gaps: null, carry: { href: carried, gap, x: e.clientX, y: e.clientY } });
        return;
      }
      useStageGesture.getState().set({ carry: null });
      follow(e);
    },
    up(e) {
      if (gap !== null) {
        restore();
        makeCardSlide(ctx.slideId, paths[0]!, gap);
        return;
      }
      const landing = flow?.landing();
      if (landing) {
        putDown?.();
        useStageGesture.getState().reset();
        if (changeSlide(ctx.slideId, uiText('Move'), landing.edit)) useView.getState().select(landing.paths);
        return;
      }
      restore();
      // The browser sends no double click for an element that is gone.
      if (!moving) click?.();
      if (!moving && (slipped || !landed.isConnected)) opens?.();
      if (!moving || (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5)) return;
      const refusal = held ? (e.altKey ? lockRefusal(slide, paths, 'duplicate') : lockedReason(slide, paths)) : null;
      if (refusal) {
        refuse(refusal);
        return;
      }
      commitMove(stageNow(ctx), paths, boxes, dx, dy, e.altKey);
    },
    cancel: restore,
  }, { view, pan: true });
}

/** True when a layer is dropped with its middle outside the box that holds it: it becomes an object on the slide. A plain group or a diagram follows its members instead. */
function leavesHost(slide: Slide, path: NodePath, box: Box, host: Rect, dx: number, dy: number): boolean {
  const parent = path.length > 1 ? nodeAt(slide, path.slice(0, -1)) : undefined;
  if (!parent || (parent.kind === 'box' && parent.diagram) || isLooseGroup(parent) || nodeAt(slide, path)?.kind === 'connector') return false;
  const x = box.x + box.w / 2 + dx;
  const y = box.y + box.h / 2 + dy;
  return x < host.x || x > host.x + host.w || y < host.y || y > host.y + host.h;
}

/** Where the element at `path` is on the stage, which does not show the `copies` of `originals` yet: a copy looks like its original. */
function beforeCopying(originals: readonly NodePath[], copies: readonly NodePath[], path: NodePath): NodePath {
  const copied = copies.findIndex((at) => samePath(at, path));
  if (copied >= 0) return originals[copied]!;
  const first = copies[0]!;
  const depth = first.length - 1;
  if (path.length <= depth || !samePath(path.slice(0, depth), first.slice(0, depth)) || path[depth]! < first[depth]!) return path;
  return [...path.slice(0, depth), path[depth]! - copies.length, ...path.slice(depth + 1)];
}

/** Writes a finished move (or Alt-drag copy). */
function commitMove(ctx: StageContext, paths: NodePath[], boxes: Box[], dx: number, dy: number, copy: boolean): void {
  const from = copy ? editableEntry(ctx.slideId)?.slide : undefined;
  const waiting = from && framesStored(from, paths);
  if (waiting) {
    void waiting.then(() => {
      if (editableEntry(ctx.slideId)?.slide === from) commitMove(ctx, paths, boxes, dx, dy, true);
    });
    return;
  }
  let selected: NodePath[] = [];
  const ok = changeSlide(ctx.slideId, copy ? uiText('Duplicate') : uiText('Move'), (slide) => {
    let next = slide;
    let targets = paths;
    if (copy) {
      if (slideTooFull(slide, paths.flatMap((path) => nodeAt(slide, path) ?? []))) return null;
      const result = duplicateNodes(next, paths, 0);
      if (result.paths.length !== paths.length) return null;
      next = withFramePictures(result.slide, slide.id, result.paths);
      targets = result.paths;
    }
    const start = next;
    const drawnAt = (path: NodePath): NodePath => (copy ? beforeCopying(paths, targets, path) : path);
    const flow: { path: NodePath; rect: Rect }[] = [];
    const pinned: NodePath[] = [];
    targets.forEach((path, i) => {
      const node = nodeAt(next, path);
      const box = boxes[i]!;
      if (!node) return;
      const host = hostRect(ctx.root, slide, paths[i]!, ctx.scale);
      if (copy && node.kind === 'connector' && node.points) {
        next = updateNodeAt(next, path, () => translateConnector(node, dx, dy, host.w, host.h, copy));
        pinned.push(path);
      } else if (isPinned(node) && !leavesHost(next, path, box, host, dx, dy)) {
        const laidOut = laidOutBox(ctx.root, paths[i]!);
        next = moveMember(next, path, dx, dy, (at) => laidOutBox(ctx.root, drawnAt(at))) ?? moveLayer(next, path, dx, dy, laidOut, roomOf(next, path) ?? host);
        pinned.push(path);
      } else {
        flow.push({ path, rect: { x: box.x + dx, y: box.y + dy, w: box.w, h: box.h } });
      }
    });
    next = settleMoved(start, next, pinned, (path) => drawnBox(slide, drawnAt(path)));
    if (flow.length) {
      const result = pinAt(
        next,
        flow.map((f) => f.path),
        flow.map((f) => f.rect),
      );
      const out = flow.map((f) => f.path);
      const left = copy ? { slide: result.slide, removed: [] } : tidyLeftBoxes(result.slide, out, (path) => {
        const el = elementOf(ctx.root, path);
        const node = nodeAt(slide, path);
        return el && node ? measureBox(ctx.root, el, ctx.scale, rotationOf(node)) : null;
      });
      selected = shiftPaths([...shiftPaths(pinned, out), ...result.paths], left.removed);
      return left.slide;
    }
    selected = pinned;
    return next;
  });
  if (ok) useView.getState().select(selected);
}

/* -------------------------------------------------------------------------- */
/* Resize                                                                      */
/* -------------------------------------------------------------------------- */

/** True when a flow child takes up spare room (`flex-grow` above 0). */
function grows(node: SlideNode): boolean {
  const flex = node.style.flex?.trim();
  if (flex === 'auto' || (flex && Number(flex.split(/\s+/)[0]) > 0)) return true;
  return Number(node.style['flex-grow'] ?? 0) > 0;
}

/** Plans the breakout of a flow element, or null when it cannot break out. */
function planFlowBreakout(ctx: StageContext, slide: Slide, path: NodePath, node: SlideNode): FlowBreakout | null {
  if (rotationOf(node) || node.kind === 'connector') return null;
  const container = path.slice(0, -1);
  const parent = container.length ? nodeAt(slide, container) : null;
  if (container.length && parent?.kind !== 'box') return null;
  const style = parent ? parent.style : slide.style;
  const children = parent?.kind === 'box' ? parent.children : slide.children;
  const index = path[path.length - 1]!;
  // Which siblings move when the element leaves: every one in a grid or a
  // spread-out row; otherwise the ones after it, the ones after a growing
  // sibling before it, and growing ones (they take up the freed room).
  const spread = style.display === 'grid' || (style['justify-content'] !== undefined && style['justify-content'] !== 'start');
  const firstGrowing = children.findIndex((child, i) => i < index && !isPinned(child) && grows(child));
  const pushed: FlowBreakout['pushed'] = [];
  for (const [i, child] of children.entries()) {
    if (i === index || isPinned(child)) continue;
    if (!(spread || i > index || (firstGrowing >= 0 && i > firstGrowing) || grows(child))) continue;
    // Rotated or line-like siblings cannot be pinned faithfully.
    if (child.kind === 'connector' || rotationOf(child)) return null;
    const childPath = [...container, i];
    const el = elementOf(ctx.root, childPath);
    if (!el) return null;
    pushed.push({ path: childPath, rect: measure(ctx.root, el, ctx.scale) });
  }
  let size: FlowBreakout['size'] = null;
  if (container.length) {
    const el = elementOf(ctx.root, container);
    if (!el) return null;
    const r = measure(ctx.root, el, ctx.scale);
    size = { w: r.w, h: r.h };
  }
  return { container, size, pushed };
}

/** The members at `paths` as they are drawn now. */
function drawnMembers(ctx: StageContext, slide: Slide, paths: readonly NodePath[]): ResizeMember[] {
  const now = stageNow(ctx);
  return paths.flatMap((path) => {
    const box = boxOf(now, slide, path);
    return box ? [{ path, rect: { x: box.x, y: box.y, w: box.w, h: box.h }, rotation: box.rotation, host: hostRect(ctx.root, slide, path, now.scale) }] : [];
  });
}

/** Draws the slide of a gesture right away, to measure it. */
function layOut(ctx: StageContext, slide: Slide, guides: Guides | null): void {
  flushSync(() => useStageGesture.getState().set({ draft: { slideId: ctx.slideId, slide }, guides }));
}

/**
 * Drags a resize handle of one element. Pinned elements get a new rect;
 * flow elements get a fixed width and / or height (and stop growing).
 * When the flow would move a flow element instead (dragging the side it
 * places, or a centered element, or with Alt), the element breaks out: it
 * is pinned with the siblings it would push, its container keeps its size,
 * and the drag goes on as a pinned resize. Shift keeps the proportions
 * (pictures, icons and locked elements keep them unless ⌘/Ctrl is held),
 * Alt keeps the center in place.
 */
export function startResize(ctx: StageContext, event: PointerEvent | React.PointerEvent, path: NodePath, handle: Handle): void {
  const slide = storedSlide(ctx);
  const node = slide && nodeAt(slide, path);
  if (!slide || !node || !stageEditable(ctx)) return;
  const start = boxOf(ctx, slide, path);
  if (!start) return;
  let member: ResizeMember = { path, rect: { x: start.x, y: start.y, w: start.w, h: start.h }, rotation: start.rotation };
  let base = slide;
  let pinned = isPinned(node);
  let breakout = pinned ? null : planFlowBreakout(ctx, slide, path, node);
  // Offsets are counted from where the element would be at 0, 0, whatever moves it from there.
  const own = pinnedRectOf(node);
  let origin = own ? { x: start.x - own.x, y: start.y - own.y } : hostRect(ctx.root, slide, path, ctx.scale);
  const corner = handle.hx !== 0 && handle.hy !== 0;
  const fillsAcross = !pinned && !/^[\d.]+px$/.test(node.style.width ?? '');
  const locked = (corner || !fillsAcross) && (node.kind === 'icon' || node.kind === 'image' || isPictureGroup(node) || ratioLockedAt(slide, path, start));
  const range = multiResizeLimits(slide, [member], start);
  const from = pointAt(ctx, event);
  let guides: Guides | null = null;
  let changed = false;

  /** Goes on as a pinned resize on the slide. */
  const leave = (): true => {
    const out = leaveFlow(base, [member], [], new Map([[pathKey(path), breakout!]]), pinAt);
    breakout = null;
    base = out.slide;
    member = out.items[0]!;
    pinned = true;
    origin = { x: 0, y: 0 };
    return true;
  };

  track(event, {
    move(e) {
      changed = true;
      guides ??= guidesExcept(ctx, slide, [path]);
      const about = e.altKey && node.kind !== 'table';
      let left = !pinned && about && breakout !== null && leave();
      const rules = { keepRatio: dragKeepsRatio(locked, e, corner || pinned), fromCenter: about && pinned, range };
      const to = pointAt(ctx, e);
      let box = resizeBox(start, handle, { x: to.x - from.x, y: to.y - from.y }, rules);
      let lines: Guides | null = null;
      if (!rules.keepRatio && !start.rotation && !(e.metaKey || e.ctrlKey)) {
        ({ box, lines } = snapSides(box, handle, guides, SNAP_DISTANCE / stageNow(ctx).scale, rules));
      }
      const placed = (): Slide => setNodeRect(base, member.path, { x: box.x - origin.x, y: box.y - origin.y, w: box.w, h: box.h }, roomOf(base, member.path) ?? hostRect(ctx.root, slide, path, ctx.scale));
      if (!pinned) {
        const patch: StylePatch = { flex: undefined, 'flex-grow': undefined, 'flex-basis': undefined };
        if (handle.hx || rules.keepRatio) patch.width = pxValue(box.w);
        if (handle.hy || rules.keepRatio) patch.height = pxValue(box.h);
        const draft = patchNodeStyle(base, path, patch);
        if (breakout) {
          // Lay the draft out now to see whether the flow keeps the element's other sides in place.
          layOut(ctx, draft, lines);
          const now = drawnMembers(ctx, draft, [path]);
          left = now.length > 0 && !flowStays([member], now, handle) && leave();
        }
        if (!pinned) {
          useStageGesture.getState().set({ draft: { slideId: ctx.slideId, slide: draft }, guides: lines });
          return;
        }
      }
      useStageGesture.getState().set({ draft: { slideId: ctx.slideId, slide: placed() }, guides: lines });
      // The selection follows the element to its new place.
      if (left) useView.getState().select([member.path]);
    },
    up() {
      if (changed) commitDraft(ctx, uiText('Resize'), member.path);
      else useStageGesture.getState().reset();
    },
    cancel() {
      useStageGesture.getState().reset();
      if (!samePath(member.path, path)) useView.getState().select([path]);
    },
  }, { slop: true, cursor: handle.cursor, view: dragView(ctx), pan: true });
}

/**
 * Drags a resize handle of the box around several elements. Pinned ones
 * keep their places in it; those in a row, column or grid grow where they
 * are, until the flow would move them or Alt asks for the center to stay:
 * then they leave it. Shift keeps the proportions, and so does a member
 * that would come out skewed.
 */
export function startMultiResize(
  ctx: StageContext,
  event: PointerEvent | React.PointerEvent,
  selection: readonly NodePath[],
  handle: Handle,
): void {
  const slide = storedSlide(ctx);
  if (!slide || !stageEditable(ctx)) return;
  const check = checkMultiResize(slide, selection, new Map(drawnMembers(ctx, slide, selection).map(({ path, ...drawn }) => [pathKey(path), drawn])));
  if (!check.ok) return;
  const { bounds } = check;
  const plans = new Map<string, FlowBreakout>();
  for (const { path } of check.items) {
    const node = nodeAt(slide, path)!;
    const plan = isPinned(node) ? null : planFlowBreakout(ctx, slide, path, node);
    if (plan) plans.set(pathKey(path), plan);
  }
  let base = slide;
  let { items } = check;
  let canLeave = plans.size > 0;
  const facts = (): { inFlow: ResizeMember[]; range: SizeRange; locked: boolean } => ({
    inFlow: items.filter(({ path }) => !isPinned(nodeAt(base, path)!)),
    range: multiResizeLimits(base, items, bounds),
    locked: selectionKeepsRatio(base, items),
  });
  let now = facts();
  let chosen: readonly NodePath[] = selection;
  const from = pointAt(ctx, event);
  let guides: Guides | null = null;
  let changed = false;

  const leave = (): true => {
    canLeave = false;
    const out = leaveFlow(base, items, selection, plans, pinAt);
    base = out.slide;
    items = out.items;
    chosen = out.paths;
    now = facts();
    return true;
  };
  const resized = (e: DragPoint): { slide: Slide; lines: Guides | null } => {
    const rules = { keepRatio: dragKeepsRatio(now.locked, e, (handle.hx !== 0 && handle.hy !== 0) || !now.inFlow.length), fromCenter: e.altKey && !now.inFlow.length, range: now.range };
    const to = pointAt(ctx, e);
    let box = resizeBox({ ...bounds, rotation: 0 }, handle, { x: to.x - from.x, y: to.y - from.y }, rules);
    let lines: Guides | null = null;
    if (guides && !rules.keepRatio && !now.inFlow.length && !(e.metaKey || e.ctrlKey)) {
      ({ box, lines } = snapSides(box, handle, guides, SNAP_DISTANCE / stageNow(ctx).scale, rules));
    }
    return { slide: resizeMultipleNodes(base, items, bounds, box), lines };
  };

  track(event, {
    move(e) {
      changed = true;
      guides ??= guidesExcept(ctx, slide, selection);
      let left = e.altKey && canLeave && leave();
      let result = resized(e);
      if (canLeave) {
        layOut(ctx, result.slide, null);
        const drawn = drawnMembers(ctx, result.slide, now.inFlow.map(({ path }) => path));
        if (!flowStays(now.inFlow, drawn, handle) && leave()) {
          left = true;
          result = resized(e);
        }
      }
      useStageGesture.getState().set({ draft: { slideId: ctx.slideId, slide: result.slide }, guides: result.lines });
      if (left) useView.getState().select([...chosen]);
    },
    up() {
      if (changed) commitDraft(ctx, uiText('Resize'));
      else useStageGesture.getState().reset();
    },
    cancel() {
      useStageGesture.getState().reset();
      if (chosen !== selection) useView.getState().select([...selection]);
    },
  }, { slop: true, cursor: handle.cursor, view: dragView(ctx), pan: true });
}

/* -------------------------------------------------------------------------- */
/* Rotate                                                                      */
/* -------------------------------------------------------------------------- */

/** Drags the rotation handle: Shift snaps to 15°, and it settles on right angles nearby. */
export function startRotate(ctx: StageContext, event: PointerEvent | React.PointerEvent, path: NodePath): void {
  const slide = storedSlide(ctx);
  if (!slide || !nodeAt(slide, path) || !stageEditable(ctx)) return;
  const box = boxOf(ctx, slide, path);
  if (!box) return;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  let changed = false;

  track(event, {
    move(e) {
      changed = true;
      const p = pointAt(ctx, e);
      let angle = (Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI + 90;
      if (e.shiftKey) angle = Math.round(angle / 15) * 15;
      else {
        const right = Math.round(angle / 90) * 90;
        if (Math.abs(angle - right) < 3) angle = right;
      }
      useStageGesture.getState().set({ draft: { slideId: ctx.slideId, slide: setRotation(slide, path, angle) } });
    },
    up() {
      if (changed) commitDraft(ctx, uiText('Rotate'));
      else useStageGesture.getState().reset();
    },
    cancel() {
      useStageGesture.getState().reset();
    },
  }, { slop: true, cursor: 'grabbing', view: dragView(ctx) });
}

/* -------------------------------------------------------------------------- */
/* Connector ends                                                              */
/* -------------------------------------------------------------------------- */

/** Drag the midpoint of a straight route off the line, or back to it. */
export function startBend(ctx: StageContext, event: PointerEvent | React.PointerEvent, path: NodePath): void {
  const slide = storedSlide(ctx);
  if (!slide || !stageEditable(ctx) || isLocked(slide, path)) return;
  const run = lineRun(ctx, slide, path);
  if (!run || run.node.route !== 'straight') return;
  let changed = false;
  track(event, {
    move(e) {
      const p = pointAt(ctx, e);
      const bend = bendAt(run.a, run.b, [p.x, p.y], e.ctrlKey || e.metaKey ? 0 : 4 / stageNow(ctx).scale);
      changed = Boolean(bend || run.node.bend);
      const draft = changed ? updateNodeAt(slide, path, () => setCurve(run.node, bend)) : slide;
      useStageGesture.getState().set({ draft: { slideId: ctx.slideId, slide: draft } });
    },
    up() {
      if (changed && storedSlide(ctx) === slide) commitDraft(ctx, uiText('Bend line'));
      else useStageGesture.getState().reset();
    },
    cancel: () => useStageGesture.getState().reset(),
  }, { view: dragView(ctx) });
}

export function straighten(ctx: StageContext, path: NodePath): void {
  if (!stageEditable(ctx)) return;
  changeSlide(ctx.slideId, uiText('Straighten line'), (slide) => isLocked(slide, path) ? null :
    updateNodeAt(slide, path, (node) => node.kind === 'connector' && node.bend ? setCurve(node) : node));
}

/** Drags one end of a pinned connector or line; Shift keeps the line at 45° steps. */
export function startConnectorEnd(ctx: StageContext, event: PointerEvent | React.PointerEvent, path: NodePath, end: 0 | 1): void {
  const slide = storedSlide(ctx);
  const original = slide && nodeAt(slide, path);
  const node = original && hasEnds(original) ? lineRun(ctx, slide, path)?.node : undefined;
  if (!slide || !node?.points || !stageEditable(ctx)) return;
  const host = hostRect(ctx.root, slide, path, ctx.scale);
  const ends = connectorEnds(drawnConnector(elementOf(ctx.root, path), node), host.w, host.h);
  if (!ends || isLocked(slide, path)) return;
  const ports = snapPorts(ctx, slide, path);
  const guides = guidesExcept(ctx, slide, [path]);
  // A line tied to something stays on the slide, one in a box inside it.
  const least = path.length > 1 || (end ? node.startTarget : node.endTarget) ? 0 : -Infinity;
  let changed = false;

  track(event, {
    move(e) {
      changed = true;
      const p = pointAt(ctx, e);
      const { scale } = stageNow(ctx);
      let point = { x: p.x - host.x, y: p.y - host.y };
      const other = ends[end === 0 ? 1 : 0];
      const port = e.metaKey || e.ctrlKey || e.shiftKey ? null : nearestPort(ports, p, 14 / scale);
      let lines: Guides | null = null;
      if (e.shiftKey) {
        const len = Math.hypot(point.x - other.x, point.y - other.y);
        const angle = Math.round(Math.atan2(point.y - other.y, point.x - other.x) / (Math.PI / 4)) * (Math.PI / 4);
        point = { x: other.x + len * Math.cos(angle), y: other.y + len * Math.sin(angle) };
      } else if (port) {
        point = { x: port.x - host.x, y: port.y - host.y };
        lines = { x: [port.x], y: [port.y] };
      } else if (!(e.metaKey || e.ctrlKey)) {
        const snap = snapRect({ x: point.x + host.x, y: point.y + host.y, w: 0, h: 0 }, guides, SNAP_DISTANCE / scale, { x: ['start'], y: ['start'] });
        point = { x: point.x + snap.dx, y: point.y + snap.dy };
        lines = snap.lines;
      }
      point = { x: Math.max(least, point.x), y: Math.max(least, point.y) };
      const [a, b] = end === 0 ? [point, other] : [other, point];
      const moved = withConnectorEnds(node, a, b);
      // Keep the untouched end in its original units.
      if (end) Object.assign(moved.points!, { x1: node.points!.x1, y1: node.points!.y1 });
      else Object.assign(moved.points!, { x2: node.points!.x2, y2: node.points!.y2 });
      const prepared = attachEnd(slide, moved, end, port);
      const draft = updateNodeAt(prepared, path, () => (original?.kind === 'shape' ? setCurve(moved) : moved));
      useStageGesture.getState().set({ draft: { slideId: ctx.slideId, slide: draft }, guides: lines });
    },
    up() {
      if (changed && storedSlide(ctx) === slide) commitDraft(ctx, uiText('Move connector end'));
      else useStageGesture.getState().reset();
    },
    cancel() {
      useStageGesture.getState().reset();
    },
  }, { view: dragView(ctx) });
}

/* -------------------------------------------------------------------------- */
/* Marquee                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Drags a selection rectangle from the background (or from a locked
 * element). Shift adds to the selection. A click without a drag selects
 * `clicked`: nothing by default. While the slide can be edited the
 * rectangle passes over locked elements.
 */
export function startMarquee(ctx: StageContext, event: PointerEvent | React.PointerEvent, additive: boolean, clicked: readonly NodePath[] = []): void {
  const slide = storedSlide(ctx);
  if (!slide) return;
  const from = toSlidePoint(ctx.root, event.clientX, event.clientY, ctx.scale);
  const base = additive ? useView.getState().selection : [];
  const startX = event.clientX;
  const startY = event.clientY;
  let candidates: { path: NodePath; rect: Rect }[] | null = null;
  let dragging = false;

  track(event, {
    move(e) {
      if (!dragging) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD) return;
        dragging = true;
        useView.getState().endTextEdit();
        // Top-level elements (groups count as one).
        const tops = selectableElements(slide).filter((p, _, all) => !all.some((q) => isAncestorPath(q, p)));
        candidates = sweepTargets(slide, tops, stageEditable(ctx)).flatMap((path) => {
          const el = elementOf(ctx.root, path);
          return el ? [{ path, rect: measureBox(ctx.root, el, ctx.scale, 0) }] : [];
        });
      }
      const rect = rectFromPoints(from, pointAt(ctx, e));
      useStageGesture.getState().set({ marquee: rect });
      const hits = candidates!.filter((c) => intersects(c.rect, rect)).map((c) => c.path);
      const merged = [...base.filter((p) => !hits.some((h) => samePath(h, p))), ...hits];
      useView.getState().select(merged);
    },
    up() {
      useStageGesture.getState().set({ marquee: null });
      if (!dragging && !additive) {
        useView.getState().endTextEdit();
        useView.getState().select([...clicked]);
      }
    },
    cancel() {
      useStageGesture.getState().set({ marquee: null });
      useView.getState().select([...base]);
    },
  }, { view: dragView(ctx) });
}

/* -------------------------------------------------------------------------- */
/* Pan                                                                         */
/* -------------------------------------------------------------------------- */

/** Scrolls the stage with the pointer (a press while Space is held) until it is released. */
export function startPan(scroller: HTMLElement, event: PointerEvent | React.PointerEvent): void {
  const grab = { x: event.clientX, y: event.clientY, left: scroller.scrollLeft, top: scroller.scrollTop };
  const done = (): void => useStageGesture.getState().set({ panning: false });
  useStageGesture.getState().set({ panning: true, hover: null });
  track(event, {
    move(e) {
      scroller.scrollLeft = grab.left - (e.clientX - grab.x);
      scroller.scrollTop = grab.top - (e.clientY - grab.y);
    },
    up: done,
    cancel: done,
  });
}

/* -------------------------------------------------------------------------- */
/* Draw                                                                        */
/* -------------------------------------------------------------------------- */

/** Default sizes of a click (no drag) with a draw tool. */
const DEFAULT_SIZE: Partial<Record<Tool, { w: number; h: number }>> = {
  line: { w: 480, h: 16 },
  connector: { w: 360, h: 0 },
};

/** One line of the words a new text box starts with. */
const TEXT_LINE = Math.round(48 * TEXT_DEFAULTS.p.lineHeight);

/**
 * Draws a new element with a draw tool: a drag sets its box (lines and
 * connectors run from the press to the release, a text box takes the width);
 * a click uses the default size centered on the pointer, and text starts at
 * it. Shift draws squares and 45° lines.
 */
export function startDraw(ctx: StageContext, event: PointerEvent | React.PointerEvent, tool: Exclude<Tool, 'select'>): void {
  if (!stageEditable(ctx)) return;
  const from = toSlidePoint(ctx.root, event.clientX, event.clientY, ctx.scale);
  const linear = tool === 'line' || tool === 'connector';
  const slide = storedSlide(ctx);
  const ports = tool === 'connector' && slide ? snapPorts(ctx, slide) : [];
  const start = event.ctrlKey || event.metaKey ? null : nearestPort(ports, from, 14 / ctx.scale);
  const target = (e: DragPoint, p: { x: number; y: number }) =>
    e.ctrlKey || e.metaKey || e.shiftKey ? null : nearestPort(ports, p, 14 / stageNow(ctx).scale);


  const endPoint = (e: DragPoint): { x: number; y: number } => {
    const p = pointAt(ctx, e);
    if (!e.shiftKey) return p;
    if (linear) {
      const len = Math.hypot(p.x - from.x, p.y - from.y);
      const angle = Math.round(Math.atan2(p.y - from.y, p.x - from.x) / (Math.PI / 4)) * (Math.PI / 4);
      return { x: from.x + len * Math.cos(angle), y: from.y + len * Math.sin(angle) };
    }
    const side = Math.max(Math.abs(p.x - from.x), Math.abs(p.y - from.y));
    return { x: from.x + Math.sign(p.x - from.x || 1) * side, y: from.y + Math.sign(p.y - from.y || 1) * side };
  };

  track(event, {
    move(e) {
      const point = endPoint(e);
      const port = target(e, point);
      useStageGesture.getState().set({
        draw: { tool, from: start ?? from, to: port ?? point },
        guides: port ? { x: [port.x], y: [port.y] } : null,
      });
    },
    up(e) {
      useStageGesture.getState().set({ draw: null, guides: null });
      const to = endPoint(e);
      const dragged = Math.hypot(to.x - from.x, to.y - from.y) * stageNow(ctx).scale >= 4;
      const port = target(e, to);
      if (dragged && slide && tool === 'connector' && (start || port) && storedSlide(ctx) === slide) {
        const edge = newShape('connector', rectFromPoints(from, to)) as ConnectorNode;
        const linked = withConnectorEnds(edge, start ?? from, port ?? to);
        const first = attachEnd(slide, linked, 0, start);
        const prepared = attachEnd(first, linked, 1, port);
        insertPinned(uiText('Add connector'), [linked], { prepare: () => prepared });
      } else finishDraw(tool, from, dragged ? to : null);
      useView.getState().setTool('select');
    },
    cancel() {
      useStageGesture.getState().set({ draw: null, guides: null });
    },
  }, { view: dragView(ctx), pan: true });
}

/** Inserts what a draw gesture made. `to` is null for a click. */
function finishDraw(tool: Exclude<Tool, 'select'>, from: { x: number; y: number }, to: { x: number; y: number } | null): void {
  const size = DEFAULT_SIZE[tool] ?? { w: 300, h: 300 };
  if (tool === 'connector') {
    const end = to ?? { x: from.x + size.w, y: from.y };
    const node = newShape('connector', rectFromPoints(from, end)) as ConnectorNode;
    insertPinned(uiText('Add connector'), [withConnectorEnds(node, from, end)]);
    return;
  }
  if (tool === 'line') {
    const end = to ?? { x: from.x + size.w / 2, y: from.y };
    const start = to ? from : { x: from.x - size.w / 2, y: from.y };
    const length = Math.max(8, Math.hypot(end.x - start.x, end.y - start.y));
    const cx = (start.x + end.x) / 2;
    const cy = (start.y + end.y) / 2;
    const angle = (Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI;
    const node = newShape('line', { x: cx - length / 2, y: cy - size.h / 2, w: length, h: size.h });
    const rounded = Math.round(angle * 100) / 100;
    insertPinned(uiText('Add line'), [rounded ? { ...node, style: { ...node.style, transform: `rotate(${rounded}deg)` } } : node]);
    return;
  }
  if (tool === 'text') {
    insertTextBox(placeText(from, TEXT_LINE, { w: SLIDE_WIDTH, h: SLIDE_HEIGHT }, to?.x, currentSlide()?.dir === 'rtl'));
    return;
  }
  insertShape(tool, to ? rectFromPoints(from, to) : { x: from.x - size.w / 2, y: from.y - size.h / 2, w: size.w, h: size.h });
}
