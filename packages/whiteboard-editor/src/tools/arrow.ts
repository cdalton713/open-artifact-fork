/**
 * The Arrow tool, and arrow drawing from an item's side dots: press where
 * the arrow starts (on an item it attaches there), drag to where it ends
 * (snapping onto items, their side dots, or a straight line from the start;
 * Shift keeps it on 45° lines, ⌘ turns snapping off) and release. The new
 * arrow runs as the arrow tray says (routed, straight or curved); a curved
 * one bows the way the drag leans.
 *
 * The arrow being drawn is previewed in the overlay; it is written once, on
 * release. A click with the tool and no drag hands the tool back to Select.
 * An arrow left with one end on empty board offers a next item there
 * (`selection/next-offer.ts`).
 */

import {
  alignArrowEndPoint,
  appendElement,
  appendPenPoint,
  arrowEndIds,
  arrowRouteBow,
  createElementId,
  newArrowEnds,
  type ArrowElement,
  type ArrowEndChoice,
  type InkColor,
} from '@openartifactsai/whiteboard-core';
import { keptBow, newArrowLabel, trailBow, trailPosition } from '../lib/arrow-bow.ts';
import type { Point } from '../lib/camera.ts';
import { addedMessage, announce } from '../services/announce.ts';
import { editContent } from '../services/actions.ts';
import { onRemoteChange } from '../state/board.ts';
import { useMeasures } from '../state/measures.ts';
import { useSelection } from '../state/selection.ts';
import { newArrowWeight, useTool } from '../state/tool.ts';
import { dragSteps } from '../selection/drag-steps.ts';
import { offerNextItem } from '../selection/next-offer.ts';
import { useInteraction } from '../selection/store.ts';
import type { Gesture, PointerSample } from './gesture.ts';
import { arrowEndAt, arrowEndPoint, hitContext, snapEndToFortyFiveDegrees, type HitContext } from './hit.ts';
import { ensureRoom } from './place.ts';
import { forgetTap } from './select.ts';
import { SNAP_DISTANCE_PX } from './snap.ts';
import { scrollAtEdges } from './edge-scroll.ts';
import { DRAG_THRESHOLD_PX } from './gesture.ts';

/** Options of {@link arrowDrawGesture}. */
export interface ArrowDrawOptions {
  /** Drawn with the Arrow tool (rather than from a side dot). */
  byTool: boolean;
  /** Ink of the new arrow. */
  color: InkColor;
  /** A click without a drag: runs instead of drawing (from a side dot: add a joined item). */
  onClick?: (end: PointerSample) => void;
}

/** True once a drag is long enough to draw an arrow (past the drag slop and the smallest element size). */
function movedPastDrawSlop(start: Point, point: Point, zoom: number): boolean {
  const distance = Math.hypot(point.x - start.x, point.y - start.y);
  return distance * zoom >= DRAG_THRESHOLD_PX && distance >= 8;
}

/**
 * Where a dragged arrow end goes for a pointer at `point`: level with or
 * plumb to the arrow's `other` end when it nearly is. A point on an item
 * stays, and lining up never moves an end onto one.
 */
export function linedUpArrowPoint(context: HitContext, point: Point, pointerType: string, other: ArrowEndChoice): Point {
  const onItem = (at: Point): boolean => typeof arrowEndAt(context, at, pointerType, other.end).end === 'string';
  const anchor = arrowEndPoint(context, other);
  if (anchor === undefined || onItem(point)) return point;
  const side = typeof other.end === 'string' ? other.side : undefined;
  const linedUp = alignArrowEndPoint(anchor, side, point.x, point.y, SNAP_DISTANCE_PX / context.zoom);
  return onItem(linedUp) ? point : linedUp;
}

/** Draws an arrow from `pressed`, the end where the press started. */
export function arrowDrawGesture(sample: PointerSample, pressed: ArrowEndChoice, options: ArrowDrawOptions): Gesture {
  const start = sample.board;
  const interaction = useInteraction.getState();
  /** The end the arrow starts on now: the press point once the item pressed is gone. */
  const startEnd = ({ byId }: HitContext): ArrowEndChoice => (typeof pressed.end === 'string' && !byId.has(pressed.end) ? { end: [start.x, start.y] } : pressed);
  const originOf = (context: HitContext): Point => arrowEndPoint(context, startEnd(context)) ?? start;
  const route = useTool.getState().arrowRoute;
  let bow = arrowRouteBow(route);
  const trail = bow !== undefined && bow !== 0 ? [start.x, start.y] : undefined;
  const look = (): { bow?: number; weight?: number; bowAt?: number } => {
    const bowAt = trail && trailPosition(trail);
    return { ...(bow !== undefined ? { bow: keptBow(bow) } : {}), ...(bowAt !== undefined ? { bowAt } : {}), ...newArrowWeight() };
  };
  interaction.setTransform('arrow');
  interaction.setArrowDraft({ from: originOf(hitContext()), to: start, color: options.color, ...look() });
  let drop: ArrowEndChoice | undefined;
  let moved = false;

  const steps = dragSteps(({ at, keys, pointerType }) => {
    const context = hitContext();
    const from = startEnd(context);
    const origin = originOf(context);
    let point = at;
    if (keys.shift) {
      const snapped = snapEndToFortyFiveDegrees(origin, at);
      const end = arrowEndAt(context, snapped, pointerType, from.end).end;
      if (typeof end !== 'string' || end !== from.end) point = snapped;
    } else if (!keys.command) point = linedUpArrowPoint(context, at, pointerType, from);
    const drawing = moved && movedPastDrawSlop(start, point, context.zoom);
    if (trail && bow !== undefined && appendPenPoint(trail, at.x, at.y) && drawing) bow = trailBow(trail, bow);
    drop = drawing ? arrowEndAt(context, point, pointerType, from.end) : undefined;
    const target = drop && typeof drop.end === 'string' ? drop.end : undefined;
    useInteraction.getState().setConnect(target !== undefined ? { id: target, ...(drop?.side !== undefined ? { side: drop.side } : {}) } : null);
    useInteraction.getState().setArrowDraft({ from: origin, to: (drop && arrowEndPoint(context, drop)) ?? point, color: options.color, ...look() });
  });
  // The items at either end may move or go, by someone else's hand: the end is aimed again.
  const offRemote = onRemoteChange(() => steps.again());
  const offMeasures = useMeasures.subscribe(() => steps.again());
  const stop = (): void => {
    offRemote();
    offMeasures();
    steps.stop();
    useInteraction.getState().reset();
  };

  return {
    cursor: 'crosshair',
    move(next) {
      moved ||= movedPastDrawSlop(start, next.board, hitContext().zoom);
      if (moved) scrollAtEdges();
      steps.move(next);
    },
    up(end) {
      stop();
      if (!moved || !drop) {
        if (options.onClick) options.onClick(end);
        else if (options.byTool) useTool.getState().pick({ tool: 'select' });
        return;
      }
      const ends = newArrowEnds({ from: startEnd(hitContext()), drop, start, byTool: options.byTool });
      if (!ends || !ensureRoom()) return;
      const arrow: ArrowElement = { type: 'arrow', id: createElementId(), ...ends, ...look(), head: 'end', dash: false, color: options.color };
      const label = newArrowLabel(arrowEndIds(arrow).length === 2, route);
      if (!editContent((content) => appendElement(content, arrow), { label })) return;
      useSelection.getState().select([arrow.id]);
      if (options.byTool) useTool.getState().placed();
      // Drawn from an item into empty board: offer a next item at the free end, saying only how to add it.
      if (!offerNextItem(arrow)) announce(addedMessage('arrow'));
    },
    cancel: stop,
  };
}

/** The Arrow tool's press. */
export function arrowPress(sample: PointerSample): Gesture | null {
  forgetTap();
  if (!ensureRoom()) return null;
  const from = arrowEndAt(hitContext(), sample.board, sample.event.pointerType);
  return arrowDrawGesture(sample, from, { byTool: true, color: useTool.getState().arrowInk });
}
