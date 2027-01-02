/**
 * Following one pointer from a press on the stage until it is released:
 * when the press becomes a drag, the keys held during it, the view moving
 * under it, and Escape.
 */

import { dragCover, type DragCoverCursor } from '@openartifactsai/ui/drag-cover';
import { edgePan, type ScreenArea } from './edge-pan.ts';

/** Where the pointer is, with the keys held. */
export type DragPoint = Pick<PointerEvent, 'clientX' | 'clientY' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;

/** The press a drag begins with. */
export type Press = Pick<PointerEvent, 'clientX' | 'clientY' | 'pointerId' | 'pointerType' | 'isPrimary'>;

export interface Tracker {
  /** Runs again with the last point when a key is pressed or released, or the view moves. */
  move(point: DragPoint): void;
  up(event: PointerEvent): void;
  /** Escape or a cancelled pointer. */
  cancel(): void;
}

/** The view a drag happens in. */
export interface DragView {
  scroller: HTMLElement;
  /** The part of the scroller that nothing covers. */
  area(): ScreenArea;
  /** Hears of the view being zoomed; returns how to stop. */
  onZoom(listener: () => void): () => void;
}

export interface TrackOptions {
  /** The press counts as a click until the pointer has gone {@link dragSlop} from it. */
  slop?: boolean;
  /** The cursor over the whole window once the drag has begun. */
  cursor?: DragCoverCursor;
  view?: DragView | null;
  /** The view scrolls when the pointer rests near its edge. */
  pan?: boolean;
}

/** Screen pixels a pointer goes from a press before it is a drag: a fingertip and a pen are less steady than a mouse. */
export function dragSlop(pointerType: string): number {
  return pointerType === 'touch' ? 9 : pointerType === 'pen' ? 4 : 1.5;
}

const KEYS: ReadonlySet<string> = new Set(['Shift', 'Alt', 'Meta', 'Control']);

/** Follows the pointer of `press` until it is released or the gesture is cancelled. A second finger starts nothing. */
export function track(press: Press, handlers: Tracker, { slop = false, cursor, view, pan = false }: TrackOptions = {}): void {
  const touch = press.pointerType === 'touch';
  if (touch && !press.isPrimary) return;
  const cover = cursor && !touch ? dragCover(document, cursor) : null;
  const edge = view && pan
    ? edgePan({ area: () => view.area(), scrollBy: (dx, dy) => view.scroller.scrollBy({ left: dx, top: dy, behavior: 'instant' }) }, press)
    : null;
  const { clientX, clientY, pointerId } = press;
  const own = (e: PointerEvent): boolean => e.pointerId === pointerId;
  let last: DragPoint | null = null;

  const move = (e: PointerEvent): void => {
    if (!own(e)) return;
    if (!last && slop && Math.abs(e.clientX - clientX) + Math.abs(e.clientY - clientY) < dragSlop(press.pointerType)) return;
    if (!last) cover?.show();
    last = e;
    handlers.move(e);
    edge?.follow(e);
  };
  const again = (keys?: KeyboardEvent): void => {
    if (!last) return;
    const { altKey, ctrlKey, metaKey, shiftKey } = keys ?? last;
    last = { clientX: last.clientX, clientY: last.clientY, altKey, ctrlKey, metaKey, shiftKey };
    handlers.move(last);
  };
  const up = (e: PointerEvent): void => {
    if (!own(e)) return;
    stop();
    handlers.up(e);
  };
  const lost = (e: PointerEvent): void => {
    if (own(e)) cancel();
  };
  const cancel = (): void => {
    stop();
    handlers.cancel();
  };
  const key = (e: KeyboardEvent): void => {
    if (e.type === 'keydown' && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    } else if (KEYS.has(e.key)) {
      // Alt alone would open the browser's menu on Windows.
      if (e.key === 'Alt') e.preventDefault();
      if (!e.repeat) again(e);
    }
  };
  const scrolled = (): void => again();
  // The browser would scroll the view with the finger and take the pointer away.
  const hold = (e: TouchEvent): void => {
    if (e.cancelable) e.preventDefault();
  };
  // The cover lies over the stage: a wheel on it still scrolls or zooms the stage.
  const wheel = (e: WheelEvent): void => {
    if (!view || (e.target instanceof Node && view.scroller.contains(e.target))) return;
    e.preventDefault();
    if (view.scroller.dispatchEvent(new WheelEvent('wheel', e))) view.scroller.scrollBy({ left: e.deltaX, top: e.deltaY, behavior: 'instant' });
  };
  const unzoom = view?.onZoom(scrolled);
  function stop(): void {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', lost);
    window.removeEventListener('keydown', key, true);
    window.removeEventListener('keyup', key, true);
    if (cover) window.removeEventListener('wheel', wheel, true);
    if (touch) window.removeEventListener('touchmove', hold, true);
    view?.scroller.removeEventListener('scroll', scrolled);
    unzoom?.();
    edge?.stop();
    cover?.hide();
  }
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', lost);
  window.addEventListener('keydown', key, true);
  window.addEventListener('keyup', key, true);
  if (cover) window.addEventListener('wheel', wheel, { capture: true, passive: false });
  if (touch) window.addEventListener('touchmove', hold, { capture: true, passive: false });
  view?.scroller.addEventListener('scroll', scrolled);
}
