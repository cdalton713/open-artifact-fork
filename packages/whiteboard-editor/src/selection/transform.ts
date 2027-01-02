/**
 * The gestures the selection overlay's handles start: resizing (per-type
 * aspect rules, turned boxes, snapping edges to neighbours), turning,
 * dragging an arrow's end onto another item or point, side dots that draw a
 * connected arrow or (on a click) add the next item beside, and panning an image
 * inside its crop.
 *
 * Each writes the board on every frame under one coalesced undo step.
 */

import { RESIZE_FITTING } from './resize-fitting.ts';
export { RESIZE_FITTING } from './resize-fitting.ts';
import { uiText } from '../i18n/locale.ts';
import {
  ARROW_LEG_GRAB_PX,
  applyResizeDrag,
  arrowBow,
  arrowOppositeEnd,
  bendsForDraggedSegment,
  curveForDraggedHandle,
  captureRotationStart,
  carriedArrowEnds,
  elementLayoutBox,
  elementTurn,
  guidesTouchingEdges,
  isElementLocked,
  layoutBoxResolver,
  nextNoteBeside,
  nextShapeBeside,
  normalizeArrow,
  normalizeTurnDegrees,
  panImageCrop,
  placeNextItemAtSide,
  planResize,
  resizeCropViewport,
  resizeImageCropFromCorner,
  cropImageToRect,
  limitCropFrame,
  savedImageCrop,
  supportsImageCrop,
  zoomImageCrop,
  resizeRectFromEdges,
  resizedBox,
  resizesInProportion,
  rotatableSelection,
  rotatedBoundingBox,
  rotateElements,
  rotationAngle,
  setArrowBends,
  setArrowBow,
  snapResizeEdgesToGuides,
  supportsResize,
  unionBounds,
  withoutLockedIds,
  type ArrowElement,
  type ArrowEndChoice,
  type ArrowSide,
  type BoardElement,
  type Box,
  type CropCorner,
  type CropHandle,
  type CropRect,
  type ElementId,
  type ElementMeasures,
  type ImageCrop,
  type ImageElement,
  type NextItem,
  type ResizeDrag,
  type ResizeEdges,
  type ResizePlan,
  type RoutePoint,
  detouredArrow,
} from '@openartifactsai/whiteboard-core';
import { create } from 'zustand';
import { ARROW_ROUTE_MOVED_MESSAGE, addedMessage, announce, turnedMessage } from '../services/announce.ts';
import { boardElements, editContent, selectedIds, viewerAuthor } from '../services/actions.ts';
import { onRemoteChange, useBoard } from '../state/board.ts';
import { currentMeasures, useMeasures } from '../state/measures.ts';
import { useSelection } from '../state/selection.ts';
import { useTool } from '../state/tool.ts';
import { glideToReveal } from '../services/navigation.ts';
import { arrowDrawGesture, linedUpArrowPoint } from '../tools/arrow.ts';
import { scrollAtEdges } from '../tools/edge-scroll.ts';
import { gestureKey, type Gesture, type PointerSample } from '../tools/gesture.ts';
import { arrowEndAt, hitContext } from '../tools/hit.ts';
import { TOUCH_PEN_SLOP, isTouchScreenPen } from '../tools/pen-input.ts';
import { TRANSFORM_START_SLOP_PX, currentZoom, ensureRoom, newNoteTilt, nextNoteGap } from '../tools/place.ts';
import { tapArrowHandle } from '../tools/select.ts';
import { guideLines, snapCandidatesNear, snapDistanceFor, stillBoxes } from '../tools/snap.ts';
import { cropPreview } from './crop-guard.ts';
import { dragSteps, heldKeys } from './drag-steps.ts';
import { offerNextItem } from './next-offer.ts';
import { useInteraction } from './store.ts';
import { tableContentHeights, wordsHeight } from './words-height.ts';

/* ------------------------------------------------------------------------ */
/* Resize                                                                   */
/* ------------------------------------------------------------------------ */

/** A resize handle: the edges it drags. */
export type HandleName = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';

/** The edges each handle drags. */
export const HANDLE_EDGES: Readonly<Record<HandleName, ResizeEdges>> = {
  n: { x: null, y: 'top' },
  ne: { x: 'right', y: 'top' },
  e: { x: 'right', y: null },
  se: { x: 'right', y: 'bottom' },
  s: { x: null, y: 'bottom' },
  sw: { x: 'left', y: 'bottom' },
  w: { x: 'left', y: null },
  nw: { x: 'left', y: 'top' },
};

const CORNERS: readonly HandleName[] = ['nw', 'ne', 'se', 'sw'];
const SIDES_X: readonly HandleName[] = ['w', 'e'];
const ALL_HANDLES: readonly HandleName[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
// The table's left and top edges belong to its row and column grips.
const TABLE_HANDLES: readonly HandleName[] = ['nw', 'ne', 'e', 'se', 's', 'sw'];

/**
 * The resize handles a selection gets: some when an unlocked item in it can
 * be resized (a text only counts alone); a text only changes
 * width; what only ever scales ({@link resizesInProportion}) has its
 * corners, a picture alone its sides too.
 */
export function resizeHandlesFor(selected: readonly BoardElement[]): readonly HandleName[] {
  const sole = selected.length === 1 ? selected[0] : undefined;
  if (!selected.some((element) => supportsResize(element) && !isElementLocked(element) && (sole !== undefined || element.type !== 'text'))) return [];
  const boxes = selected.filter((element) => element.type !== 'arrow');
  if (boxes.length === 1 && boxes[0]!.type === 'text') return SIDES_X;
  if (sole?.type === 'table') return TABLE_HANDLES;
  if (sole?.type === 'image') return ALL_HANDLES;
  return resizesInProportion(selected, selected.length > 1) ? CORNERS : ALL_HANDLES;
}

/** A box shorter than this on screen (pixels) has one handle under a finger: more would cover it. */
const FINGER_HANDLES_MIN_PX = 80;

/** Which of a selection's `handles` show when a finger drags them: on a small `frame`, the bottom right one alone, or the right one of the two sides. */
export function fingerHandles(handles: readonly HandleName[], frame: SelectionFrame, zoom: number): readonly HandleName[] {
  const onlySides = !handles.includes('se');
  const { w, h } = rotatedBoundingBox(frame.box, frame.turn);
  const across = onlySides ? frame.box.w : Math.min(w, h);
  if (across * zoom >= FINGER_HANDLES_MIN_PX) return handles;
  return handles.filter((handle) => handle === (onlySides ? 'e' : 'se'));
}

/** The frame drawn around a selection: its box, before it is turned by `turn` degrees. */
export interface SelectionFrame {
  box: Box;
  turn: number;
}

/** The box the selection frame draws around elements: a lone element's own box, or the union of turned bounds. */
export function selectionFrame(elements: readonly BoardElement[], measures = currentMeasures()): SelectionFrame | undefined {
  const boxes = elements.filter((element) => element.type !== 'arrow');
  if (boxes.length === 1) {
    const box = elementLayoutBox(boxes[0]!, measures);
    return box ? { box, turn: elementTurn(boxes[0]) } : undefined;
  }
  const union = unionBounds(boxes.flatMap((element) => {
    const box = elementLayoutBox(element, measures);
    return box ? [rotatedBoundingBox(box, elementTurn(element))] : [];
  }));
  return union ? { box: union, turn: 0 } : undefined;
}

/** The selection about to be resized by its `edge`: the boxes to resize and what each step may make of them. */
export interface SelectionResize {
  drag: ResizeDrag;
  plan: ResizePlan;
}

/** Settles a resize of the selection's unlocked items, or `undefined` with nothing to resize. */
export function planSelectionResize(edge: ResizeEdges): SelectionResize | undefined {
  const before = useBoard.getState().board.content;
  const measures = currentMeasures();
  const ids = selectedIds();
  const selected = before.elements.filter((element) => ids.has(element.id));
  const frame = selectionFrame(selected, measures);
  const members = new Map<ElementId, Box>();
  for (const element of selected) {
    const box = element.type === 'arrow' || isElementLocked(element) ? undefined : elementLayoutBox(element, measures);
    if (box) members.set(element.id, box);
  }
  if (!frame || members.size === 0) return undefined;
  const drag: ResizeDrag = { before, members, start: frame.box, edge, freeEnds: carriedArrowEnds(before.elements, new Set(members.keys()), []), rowWords: tableContentHeights };
  return { drag, plan: planResize(drag, { turn: frame.turn, several: selected.length > 1, wordsHeight }) };
}

/** Tells whether a handle pressed with `first` is dragged yet: once the pointer left the place it pressed, and from then on wherever it goes. */
function handleDrag(first: PointerSample): (next: PointerSample) => boolean {
  const slop = isTouchScreenPen(first.event) ? TOUCH_PEN_SLOP.grabPx : TRANSFORM_START_SLOP_PX;
  let dragged = false;
  return (next) => (dragged ||= Math.hypot(next.board.x - first.board.x, next.board.y - first.board.y) * currentZoom() >= slop);
}

/** The keys that change how a resize goes. */
const RESIZE_KEYS: ReadonlySet<string> = new Set(['Shift', 'Alt', 'Meta', 'Control']);

/** Starts resizing the selection from a handle. */
export function resizeGesture(sample: PointerSample, handle: HandleName): Gesture | null {
  const resize = planSelectionResize(HANDLE_EDGES[handle]);
  if (!resize) return null;
  const { drag, plan } = resize;
  const { start, edge, members } = drag;
  const origin = sample.board;
  const still = stillBoxes(drag.before.elements, new Set(members.keys()), currentMeasures());
  const key = gestureKey('resize', [...members.keys()][0]!);
  const dragged = handleDrag(sample);
  let wrote = false;
  const write = (box: Box): void => {
    wrote = true;
    editContent((content) => ({ ...content, elements: applyResizeDrag(content.elements, drag, box, RESIZE_FITTING) }), { label: uiText('Resize'), coalesce: key });
  };
  const steps = dragSteps(({ at, keys }) => {
    let [dx, dy] = [at.x - origin.x, at.y - origin.y];
    const snaps = plan.turn === 0 && !keys.command;
    const { view, zoom } = hitContext();
    // The guides are those near where the sides are pulled to.
    const pulled = resizeRectFromEdges(start, edge, dx, dy, plan.least, plan.most);
    const candidates = snaps ? snapCandidatesNear(still, pulled, view, zoom) : [];
    // The snap answers the whole drag (the pointer's deltas, moved onto a guide when one is near), not a correction to add.
    if (snaps) ({ dx, dy } = snapResizeEdgesToGuides(start, edge, dx, dy, candidates, snapDistanceFor(pulled, zoom)));
    write(resizedBox(plan, dx, dy, keys));
    const shown = snaps ? selectionFrame(boardElements().filter((element) => members.has(element.id)))?.box : undefined;
    useInteraction.getState().setGuides(shown ? guideLines(guidesTouchingEdges(shown, edge, candidates), still, shown, view, zoom) : []);
  });
  let paused = false;
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Alt') event.preventDefault();
    if (!paused && RESIZE_KEYS.has(event.key) && !event.repeat) steps.again(heldKeys(event));
  };
  const stop = (): void => {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', onKey, true);
    steps.stop();
    useInteraction.getState().reset();
  };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKey, true);
  useInteraction.getState().setTransform('resize');
  return {
    pause() { paused = true; },
    move(next) {
      paused = false;
      scrollAtEdges();
      if (dragged(next)) steps.move(next);
    },
    up: stop,
    cancel() {
      stop();
      if (wrote) write(start);
    },
  };
}

/* ------------------------------------------------------------------------ */
/* Turn                                                                     */
/* ------------------------------------------------------------------------ */

/** True when the selection has something that turns. */
export function canTurnSelection(elements: readonly BoardElement[], ids: ReadonlySet<ElementId>): boolean {
  return rotatableSelection(elements, ids).items.length > 0;
}

/** The turn knob (for fingers and styluses) snaps to multiples of `step` degrees within `within`. */
export const KNOB_SNAP = { step: 15, within: 4 } as const;

/** A turn (degrees) pulled to the nearest multiple of {@link KNOB_SNAP}`.step` when that is close. */
export function snapKnobTurn(degrees: number): number {
  const nearest = Math.round(degrees / KNOB_SNAP.step) * KNOB_SNAP.step + 0;
  return Math.abs(degrees - nearest) <= KNOB_SNAP.within ? nearest : degrees;
}

/**
 * Starts turning the selection around its center (Shift snaps to 15°
 * steps; from the turn knob, near multiples of 15° snap on their own).
 */
export function turnGesture(sample: PointerSample, options: { knob?: boolean } = {}): Gesture | null {
  const elements = boardElements();
  const ids = withoutLockedIds(elements, selectedIds());
  const items = rotatableSelection(elements, ids).items;
  if (items.length === 0) return null;
  const start = captureRotationStart(items, elements, currentMeasures());
  const base = items.length === 1 ? elementTurn(items[0]) : 0;
  const from = sample.board;
  const key = gestureKey('turn', items[0]!.id);
  const dragged = handleDrag(sample);
  let degrees = 0;
  let wrote = false;
  useInteraction.getState().setTransform('turn');
  useInteraction.getState().setTurnDegrees(base);
  return {
    cursor: 'grabbing',
    move(next) {
      if (!dragged(next)) return;
      degrees = rotationAngle(start, from, next.board, next.event.shiftKey, base);
      if (options.knob && !next.event.shiftKey) degrees = normalizeTurnDegrees(snapKnobTurn(base + degrees) - base);
      wrote = true;
      editContent((content) => ({ ...content, elements: rotateElements(content.elements, start, degrees) }), { label: uiText('Turn'), coalesce: key });
      useInteraction.getState().setTurnDegrees(normalizeTurnDegrees(base + degrees));
    },
    up() {
      useInteraction.getState().reset();
      if (degrees !== 0) announce(turnedMessage(degrees, items.length === 1 ? normalizeTurnDegrees(base + degrees) : undefined));
    },
    cancel() {
      useInteraction.getState().reset();
      if (wrote) editContent((content) => ({ ...content, elements: rotateElements(content.elements, start, 0) }), { label: uiText('Turn'), coalesce: key });
    },
  };
}

/* ------------------------------------------------------------------------ */
/* Arrow ends                                                               */
/* ------------------------------------------------------------------------ */

/** The arrow with one end moved to a new place (attached ends get a side when given). */
export function withArrowEnd(arrow: ArrowElement, end: 'from' | 'to', target: ArrowElement['from'], side: ArrowSide | undefined): ArrowElement {
  const sideKey = end === 'from' ? 'fromSide' : 'toSide';
  const { [sideKey]: _side, ...rest } = arrow;
  return { ...rest, [end]: target, ...(side !== undefined && typeof target === 'string' ? { [sideKey]: side } : {}) } as ArrowElement;
}

/** Whether `end` of two states of an arrow is on the same item and side, or at the same point. */
function sameEndPlace(a: ArrowElement, b: ArrowElement, end: 'from' | 'to'): boolean {
  const side = end === 'from' ? 'fromSide' : 'toSide';
  return String(a[end]) === String(b[end]) && a[side] === b[side];
}

/** Screen pixels an arrow's end or leg must be dragged before it moves, per pointer type. */
export const ARROW_LEG_START_SLOP_PX = { mouse: 6, touch: 16 } as const;

/** Whether a drag of an arrow's handle that started with `first` has gone far enough at `next` to move it. */
function pastArrowSlop(first: PointerSample, next: PointerSample): boolean {
  const slop = first.event.pointerType === 'mouse' ? ARROW_LEG_START_SLOP_PX.mouse : ARROW_LEG_START_SLOP_PX.touch;
  return Math.hypot(next.screen.x - first.screen.x, next.screen.y - first.screen.y) >= slop;
}

/** Starts dragging one end of an arrow, onto items and in line with its other end (⌘ leaves it free). */
export function arrowEndGesture(sample: PointerSample, arrowId: ElementId, end: 'from' | 'to'): Gesture | null {
  const arrow = useBoard.getState().byId.get(arrowId);
  if (arrow?.type !== 'arrow' || isElementLocked(arrow)) return null;
  const key = gestureKey('arrow-end', arrowId);
  let moved = false;
  let point: readonly [number, number] = [sample.board.x, sample.board.y];
  // What a canceled drag goes back to.
  let begun = arrow;
  const write = (next: ArrowElement, putBack = false): void => {
    editContent((content) => ({ ...content, elements: putBack ? [...content.elements, next] : content.elements.map((element) => (element.id === arrowId ? next : element)) }), { label: uiText('Move arrow end'), coalesce: key });
  };
  const steps = dragSteps(({ at, keys, pointerType }) => {
    const context = hitContext();
    const shown = context.byId.get(arrowId);
    if (shown?.type !== 'arrow') return;
    const [other, otherSide] = arrowOppositeEnd(shown, end);
    const aim = keys.command ? at : linedUpArrowPoint(context, at, pointerType, { end: other, ...(otherSide !== undefined ? { side: otherSide } : {}) });
    point = [aim.x, aim.y];
    const choice: ArrowEndChoice = keys.command ? { end: point } : arrowEndAt(context, aim, pointerType, other);
    // An arrow does not join an item to itself.
    const target = typeof choice.end === 'string' && choice.end === other ? point : choice.end;
    const side = typeof target === 'string' ? choice.side : undefined;
    useInteraction.getState().setConnect(typeof target === 'string' ? { id: target, ...(side !== undefined ? { side } : {}) } : null);
    const next = withArrowEnd(shown, end, target, side);
    if (!sameEndPlace(shown, next, end)) write(next);
  });
  // The item the end rests on may move or go, by someone else's hand: the end is aimed again.
  const offRemote = onRemoteChange(() => {
    const { byId } = useBoard.getState();
    const home = begun[end];
    if (typeof home === 'string' && !byId.has(home)) begun = withArrowEnd(begun, end, point, undefined);
    if (!byId.has(arrowId)) {
      const target = useInteraction.getState().connect?.id;
      if (target === undefined || byId.has(target)) {
        useInteraction.getState().setConnect(null);
        return;
      }
      // A deleted item takes the arrows on it along, but this one is in hand.
      write(begun, true);
      useSelection.getState().select([arrowId]);
    }
    steps.again();
  });
  const offMeasures = useMeasures.subscribe(() => steps.again());
  const stop = (): void => {
    offRemote();
    offMeasures();
    steps.stop();
    useInteraction.getState().reset();
  };
  return {
    cursor: 'move',
    move(next) {
      if (!moved && !pastArrowSlop(sample, next)) return;
      if (!moved) useInteraction.getState().setTransform('arrow');
      moved = true;
      scrollAtEdges();
      steps.move(next);
    },
    up() {
      stop();
      // An end dragged off into empty board offers a next item there.
      const dropped = moved ? useBoard.getState().byId.get(arrowId) : undefined;
      if (dropped?.type === 'arrow' && dropped !== arrow) offerNextItem(dropped);
    },
    cancel() {
      stop();
      if (moved) write(begun);
    },
  };
}

/** How close (screen pixels) the middle of a bowed arrow dragged by its handle snaps onto the straight line. */
const BOW_SNAP_PX = 8;

/** True when two arrows have the same manual route. */
function sameRoute(a: ArrowElement, b: ArrowElement): boolean {
  return a.jog === b.jog && a.bow === b.bow && (a.bowAt ?? 0.5) === (b.bowAt ?? 0.5) && (a.bends ?? []).join() === (b.bends ?? []).join();
}

/**
 * Starts dragging leg `leg` of an arrow sideways to bend its route
 * ({@link bendsForDraggedSegment}); `route` is the route drawn when the
 * press started. Dragging back onto the automatic route clears the bends.
 * A bowed arrow's one handle curves it instead ({@link curveForDraggedHandle}).
 */
export function arrowLegGesture(sample: PointerSample, arrowId: ElementId, leg: number, route: readonly RoutePoint[]): Gesture | null {
  const stored = useBoard.getState().byId.get(arrowId);
  if (stored?.type !== 'arrow' || isElementLocked(stored)) return null;
  // Bending starts from the line as shown, round what is in its way when it goes round.
  const arrow = detouredArrow(stored, useBoard.getState().byId, currentMeasures());
  const sides = arrow === stored ? undefined : { fromSide: arrow.fromSide, toSide: arrow.toSide };
  const key = gestureKey('arrow-leg', arrowId);
  let moved = false;
  let held = arrow;
  const write = (next: ArrowElement): void => {
    if (sameRoute(next, held)) return;
    held = next;
    const shaped = (element: ArrowElement): ArrowElement => {
      const routed = withRouteOf(element, next);
      if (sides === undefined) return routed;
      const { fromSide: _from, toSide: _to, ...rest } = routed;
      const keep = next === stored ? { fromSide: stored.fromSide, toSide: stored.toSide } : sides;
      return { ...rest, ...(keep.fromSide !== undefined ? { fromSide: keep.fromSide } : {}), ...(keep.toSide !== undefined ? { toSide: keep.toSide } : {}) };
    };
    editContent((content) => ({ ...content, elements: content.elements.map((element) => (element.id === arrowId && element.type === 'arrow' ? shaped(element) : element)) }), {
      label: uiText('Move arrow route'),
      coalesce: key,
    });
  };
  return {
    cursor: arrowBow(arrow) === undefined ? 'grabbing' : 'move',
    move(next) {
      if (!moved && !pastArrowSlop(sample, next)) return;
      if (!moved) useInteraction.getState().setTransform('arrow');
      moved = true;
      scrollAtEdges();
      if (arrowBow(arrow) !== undefined) {
        const curve = curveForDraggedHandle(arrow, next.board.x - sample.board.x, next.board.y - sample.board.y, BOW_SNAP_PX / currentZoom(), useBoard.getState().byId, layoutBoxResolver(currentMeasures()));
        write(curve ? setArrowBow(arrow, curve.bow, curve.bowAt) : arrow);
        return;
      }
      const bends = bendsForDraggedSegment(arrow, route, leg, next.board.x, next.board.y, ARROW_LEG_GRAB_PX / currentZoom(), useBoard.getState().byId, layoutBoxResolver(currentMeasures()));
      // No valid route here: keep the last one.
      if (bends === undefined) return;
      write(bends === 'same' ? arrow : setArrowBends(arrow, bends ?? undefined));
    },
    up(end) {
      useInteraction.getState().reset();
      if (!sameRoute(held, arrow)) announce(ARROW_ROUTE_MOVED_MESSAGE);
      if (!moved) tapArrowHandle(end, arrowId);
    },
    cancel() {
      useInteraction.getState().reset();
      if (moved) write(stored);
    },
  };
}

/** `current` with the manual route (`bends`, `jog` and `bow`) of `route`; other fields stay as they are now. */
function withRouteOf(current: ArrowElement, route: ArrowElement): ArrowElement {
  const { bends: _bends, jog: _jog, bow: _bow, bowAt: _bowAt, ...rest } = current;
  return normalizeArrow({
    ...rest,
    ...(route.bends !== undefined ? { bends: route.bends } : {}),
    ...(route.jog !== undefined ? { jog: route.jog } : {}),
    ...(route.bow !== undefined ? { bow: route.bow } : {}),
    ...(route.bowAt !== undefined ? { bowAt: route.bowAt } : {}),
  });
}

/* ------------------------------------------------------------------------ */
/* Side dots                                                                */
/* ------------------------------------------------------------------------ */

/** The side dot under the pointer (no button down), with the tilt a note it adds would take. */
export interface HoveredSideDot {
  id: ElementId;
  side: ArrowSide;
  tilt: number;
}

/** The hovered side dot: the overlay previews what a click on it would add. */
export const useSideDotHover = create<{ dot: HoveredSideDot | null }>()(() => ({ dot: null }));

/** Notes the side dot under the pointer, or none. */
export function hoverSideDot(dot: { id: ElementId; side: ArrowSide } | null): void {
  const current = useSideDotHover.getState().dot;
  if (dot === null ? current === null : current?.id === dot.id && current.side === dot.side) return;
  useSideDotHover.setState({ dot: dot && { ...dot, tilt: newNoteTilt() } });
}

/**
 * The item a click on `element`'s `side` dot adds: a sticky note after a
 * note, an empty shape like it (at the kind's default size) after a shape,
 * beside it on that side or else below it (core's `placeNextItemAtSide`);
 * `undefined` for other items or when neither spot is clear.
 */
export function sideDotItem(
  element: BoardElement,
  side: ArrowSide,
  tilt: number,
  elements: readonly BoardElement[] = boardElements(),
  measures: ElementMeasures = currentMeasures(),
): NextItem | undefined {
  if (element.type === 'note') return placeNextItemAtSide(element, nextNoteBeside(element, viewerAuthor(), tilt), side, elements, measures, nextNoteGap());
  if (element.type === 'shape') return placeNextItemAtSide(element, nextShapeBeside(element), side, elements, measures);
  return undefined;
}

/**
 * Adds what a click on `element`'s `side` dot adds (see {@link sideDotItem}),
 * selects it, starts typing into it and glides the view just enough to show it.
 */
export function addNextItemAtDot(element: BoardElement, side: ArrowSide, tilt = newNoteTilt()): boolean {
  const next = sideDotItem(element, side, tilt);
  if (!next || !ensureRoom()) return false;
  const added = editContent((content) => ({ ...content, elements: [...content.elements, next] }), { label: next.type === 'note' ? uiText('Add note') : uiText('Add shape') });
  if (!added) return false;
  useSideDotHover.setState({ dot: null });
  useSelection.getState().select([next.id]);
  useSelection.getState().edit({ kind: 'element', id: next.id, selectAll: true });
  glideToReveal({ x: next.x, y: next.y, w: next.w, h: next.h });
  announce(addedMessage(next.type));
  return true;
}

/** A press on a side dot: drag to draw a connected arrow (ending any typing); click to add the next item. */
export function sideDotGesture(sample: PointerSample, elementId: ElementId, side: ArrowSide): Gesture | null {
  const element = useBoard.getState().byId.get(elementId);
  if (!element || !ensureRoom()) return null;
  const hovered = useSideDotHover.getState().dot;
  const tilt = hovered?.id === elementId && hovered.side === side ? hovered.tilt : newNoteTilt();
  useSideDotHover.setState({ dot: null });
  if (useSelection.getState().editing !== null) useSelection.getState().edit(null);
  return arrowDrawGesture(sample, { end: elementId, side }, {
    byTool: false,
    color: useTool.getState().arrowInk,
    onClick: () => {
      const current = useBoard.getState().byId.get(elementId);
      if (current) addNextItemAtDot(current, side, tilt);
    },
  });
}

/* ------------------------------------------------------------------------ */
/* Image crop                                                               */
/* ------------------------------------------------------------------------ */

/** The natural size of an image element's picture (from its view), or its frame when not loaded. */
export function naturalImageSize(id: ElementId, frame: { w: number; h: number }): { w: number; h: number } {
  const image = cropPreview(id);
  return image && image.naturalWidth > 0 ? { w: image.naturalWidth, h: image.naturalHeight } : frame;
}

/** Writes an image's crop under a coalesced undo step. */
export function writeImageCrop(id: ElementId, crop: ImageCrop | undefined, key: string): boolean {
  return editContent(
    (content) => ({
      ...content,
      elements: content.elements.map((element) => {
        if (element.id !== id || element.type !== 'image') return element;
        const { crop: _crop, ...rest } = element;
        return crop ? { ...rest, crop } : rest;
      }),
    }),
    { label: uiText('Crop'), coalesce: key },
  );
}

/** Starts panning an image inside its crop frame. */
export function cropPanGesture(sample: PointerSample, id: ElementId): Gesture | null {
  const image = useBoard.getState().byId.get(id);
  if (image?.type !== 'image' || isElementLocked(image)) return null;
  const frame = { w: image.w, h: image.h };
  const natural = naturalImageSize(id, frame);
  const crop = image.crop ?? { zoom: 1, x: 0.5, y: 0.5 };
  const key = gestureKey('crop', id);
  const origin = sample.board;
  const turn = (elementTurn(image) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return {
    cursor: 'grabbing',
    keepLast: true,
    move(next) {
      // The drag in the image's own (unturned) frame.
      const dx = next.board.x - origin.x;
      const dy = next.board.y - origin.y;
      writeImageCrop(id, savedImageCrop(frame, natural, panImageCrop(frame, natural, crop, dx * cos + dy * sin, -dx * sin + dy * cos)), key);
    },
    cancel() {
      writeImageCrop(id, image.crop, key);
    },
  };
}

/** Where a crop frame `rect`, given in the picture's own (unturned) frame, sits on the board. */
export function cropFrameOnBoard(image: ImageElement, rect: CropRect): Pick<ImageElement, 'x' | 'y' | 'w' | 'h'> {
  const turn = (elementTurn(image) * Math.PI) / 180;
  const shift = { x: rect.x + rect.w / 2 - image.w / 2, y: rect.y + rect.h / 2 - image.h / 2 };
  const middle = {
    x: image.x + image.w / 2 + shift.x * Math.cos(turn) - shift.y * Math.sin(turn),
    y: image.y + image.h / 2 + shift.x * Math.sin(turn) + shift.y * Math.cos(turn),
  };
  return { x: middle.x - rect.w / 2, y: middle.y - rect.h / 2, w: rect.w, h: rect.h };
}

/** Writes a picture's frame and crop, onto the picture as it is now (a change from elsewhere to the rest stays). */
export function writeImageFrame(id: ElementId, box: Pick<ImageElement, 'x' | 'y' | 'w' | 'h'>, crop: ImageCrop | undefined, key: string): boolean {
  return editContent(
    (content) => ({
      ...content,
      elements: content.elements.map((element) => {
        if (element.id !== id || element.type !== 'image') return element;
        const { crop: _crop, ...rest } = element;
        return crop ? { ...rest, ...box, crop } : { ...rest, ...box };
      }),
    }),
    { label: uiText('Crop'), coalesce: key },
  );
}

type CropGrip = { edge: CropHandle } | { zoom: CropCorner };

/** Frame grips crop the paper. Round grips scale the picture under it. */
export function cropGripGesture(sample: PointerSample, id: ElementId, grip: CropGrip, signal?: AbortSignal): Gesture | null {
  const image = useBoard.getState().byId.get(id);
  if (image?.type !== 'image' || isElementLocked(image) || !supportsImageCrop(image)) return null;
  const frame = { x: 0, y: 0, w: image.w, h: image.h };
  const natural = naturalImageSize(id, frame);
  const crop = image.crop ?? { zoom: 1, x: 0.5, y: 0.5 };
  const turn = (elementTurn(image) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const key = gestureKey('crop-frame', id);
  const origin = sample.board;
  let moved = false;
  const drag = dragSteps(({ at, keys }) => {
    const dx = at.x - origin.x;
    const dy = at.y - origin.y;
    if (!moved && dx === 0 && dy === 0) return;
    moved = true;
    const x = dx * cos + dy * sin;
    const y = dy * cos - dx * sin;
    if ('zoom' in grip) {
      const zoomed = resizeImageCropFromCorner(frame, natural, crop, grip.zoom, x, y, keys.alt);
      writeImageCrop(id, savedImageCrop(frame, natural, zoomed), key);
      return;
    }
    const min = Math.max(MIN_CROP_FRAME_SIZE, 16 / hitContext().zoom);
    const resized = resizeCropViewport(frame, natural, crop, grip.edge, x, y, min, keys.alt);
    const local = limitCropFrame(resized.frame, frame);
    const next = cropImageToRect(frame, natural, crop, local);
    writeImageFrame(id, cropFrameOnBoard(image, local), savedImageCrop(local, natural, next), key);
  });
  let paused = false;
  const refresh = (event: KeyboardEvent): void => {
    if (event.key !== 'Alt') return;
    event.preventDefault();
    if (moved && !paused && !event.repeat) drag.again(heldKeys(event));
  };
  const stop = (): void => {
    window.removeEventListener('keydown', refresh, true);
    window.removeEventListener('keyup', refresh, true);
    signal?.removeEventListener('abort', stop);
    drag.stop();
  };
  window.addEventListener('keydown', refresh, true);
  window.addEventListener('keyup', refresh, true);
  signal?.addEventListener('abort', stop, { once: true });
  return {
    keepLast: true,
    pause() { paused = true; },
    move(next) {
      paused = false;
      drag.move(next);
    },
    up: stop,
    cancel() {
      stop();
      if (moved) writeImageFrame(id, { x: image.x, y: image.y, w: image.w, h: image.h }, image.crop, key);
    },
  };
}

/** The smallest a crop frame gets, board units. */
export const MIN_CROP_FRAME_SIZE = 16;

/** Moves the picture inside its crop frame by `(dx, dy)` in its own (unturned) frame, board units. */
export function panImageCropBy(id: ElementId, dx: number, dy: number, key: string): boolean {
  const image = useBoard.getState().byId.get(id);
  if (image?.type !== 'image' || isElementLocked(image)) return false;
  const frame = { w: image.w, h: image.h };
  const natural = naturalImageSize(id, frame);
  const next = panImageCrop(frame, natural, image.crop ?? { zoom: 1, x: 0.5, y: 0.5 }, dx, dy);
  return writeImageCrop(id, savedImageCrop(frame, natural, next), key);
}

/** Zooms the picture inside its crop frame by `factor` around the frame's middle. */
export function zoomImageCropBy(id: ElementId, factor: number, key: string): boolean {
  const image = useBoard.getState().byId.get(id);
  if (image?.type !== 'image' || isElementLocked(image)) return false;
  const frame = { w: image.w, h: image.h };
  const natural = naturalImageSize(id, frame);
  const next = zoomImageCrop(frame, natural, image.crop ?? { zoom: 1, x: 0.5, y: 0.5 }, factor);
  return writeImageCrop(id, savedImageCrop(frame, natural, next), key);
}

/** Zooms an image inside its crop frame by `factor` around a board point. */
export function zoomImageCropAt(id: ElementId, factor: number, at: { x: number; y: number }, key: string): boolean {
  const image = useBoard.getState().byId.get(id);
  if (image?.type !== 'image' || isElementLocked(image)) return false;
  const frame = { w: image.w, h: image.h };
  const turn = (-elementTurn(image) * Math.PI) / 180;
  const dx = at.x - (image.x + image.w / 2);
  const dy = at.y - (image.y + image.h / 2);
  const local = { x: frame.w / 2 + dx * Math.cos(turn) - dy * Math.sin(turn), y: frame.h / 2 + dx * Math.sin(turn) + dy * Math.cos(turn) };
  const crop = image.crop ?? { zoom: 1, x: 0.5, y: 0.5 };
  const natural = naturalImageSize(id, frame);
  const next = zoomImageCrop(frame, natural, crop, factor, local);
  return writeImageCrop(id, savedImageCrop(frame, natural, next), key);
}
