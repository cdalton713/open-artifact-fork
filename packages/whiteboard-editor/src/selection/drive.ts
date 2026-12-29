/**
 * Runs a {@link Gesture} from a press on an overlay handle. Handles opt out
 * of the surface's press routing (`data-no-pan`), so they capture their own
 * pointer and route its moves and release here; Escape cancels. A handle
 * that goes away under the press (its item was locked or deleted, another
 * tool was taken) leaves the pointer to the surface, so the release still
 * ends the gesture. An abort signal ends the gesture where it is, without
 * its release or cancel (crop mode ending because someone else changed the
 * picture).
 */

import { followPress } from '../lib/pointer-end.ts';
import { edgeScroller } from '../tools/edge-scroll.ts';
import { sampleOf, type Gesture, type PointerSample } from '../tools/gesture.ts';

/** The board surface around a node. */
export function surfaceOf(node: Element): HTMLElement | null {
  return node.closest<HTMLElement>('.wb-surface');
}

/** A pointer sample for a press on an overlay node (`null` outside the surface). */
export function overlaySample(event: PointerEvent, node: Element): PointerSample | null {
  const surface = surfaceOf(node);
  return surface ? sampleOf(event, surface) : null;
}

/**
 * Starts driving `start(sample)`'s gesture from a handle press: captures
 * the pointer on `handle` and routes the rest of the press to the gesture,
 * until `signal` (if any) aborts it.
 */
export function driveFromHandle(event: PointerEvent, handle: Element, start: (sample: PointerSample) => Gesture | null, signal?: AbortSignal): void {
  if (event.button !== 0 || signal?.aborted) return;
  const surface = surfaceOf(handle);
  if (!surface) return;
  const gesture = start(sampleOf(event, surface));
  event.preventDefault();
  event.stopPropagation();
  if (!gesture) return;
  const edges = edgeScroller(surface, gesture, event);
  const stop = () => {
    edges.stop();
    signal?.removeEventListener('abort', stop);
  };
  signal?.addEventListener('abort', stop, { once: true });
  followPress(event, handle, {
    fallback: surface,
    ...(signal && { signal }),
    keepLast: gesture.keepLast,
    pause() {
      edges.pause();
      gesture.pause?.();
    },
    move(move) {
      edges.track(move);
      const events = move.getCoalescedEvents?.() ?? [];
      for (const each of events.length ? events : [move]) gesture.move?.(sampleOf(each, surface));
    },
    release(up) {
      stop();
      gesture.up?.(sampleOf(up, surface));
    },
    cancel() {
      stop();
      gesture.cancel?.();
    },
  });
}
