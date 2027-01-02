/**
 * Trackpad pinches over the comments. A comments layer keeps every wheel inside its shadow root, so it offers its pinches
 * to what surrounds it: the canvas under a card zooms, and the browser's page does not. What the editors do with them is
 * in wheel-zoom.ts.
 */

export type SafariGesture = Event & { clientX: number; clientY: number; scale: number };
export type Pinch = WheelEvent | SafariGesture;

/** A trackpad pinch is a modified wheel, or Safari's gesture events. Ordinary scrolls belong to the control. */
export function listenForPinch(element: HTMLElement | Window, take: (event: Pinch) => void, signal: AbortSignal): void {
  const options = { passive: false, signal };
  const onWheel = (event: WheelEvent) => {
    if (event.cancelable && (event.ctrlKey || event.metaKey)) take(event);
  };
  (element as HTMLElement).addEventListener('wheel', onWheel, options);
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
    element.addEventListener(type, event => take(event as SafariGesture), options);
  }
}

/** The event a layer passes a pinch on with: the inner one is its `detail`. */
export const COMMENTS_PINCH = 'oa-comments-pinch';

/** On every comments layer's host: pins, cards, All comments, the annotation toolbar. */
export const COMMENTS_HOST = 'data-comments-host';

/** Offers the pinches in `layer` to what surrounds it. Cancelling the inner event also cancels the original wheel; one
 * nobody takes stays the browser's, so a page with no zoom of its own still zooms. */
export function passCommentPinches(layer: HTMLElement): () => void {
  const controller = new AbortController();
  listenForPinch(layer, event => {
    if (!event.composed && !event.defaultPrevented) {
      layer.dispatchEvent(new CustomEvent(COMMENTS_PINCH, { bubbles: true, composed: true, detail: event }));
    }
  }, controller.signal);
  return () => controller.abort();
}
