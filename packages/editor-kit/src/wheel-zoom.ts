/**
 * "Scroll to zoom": a choice kept in this browser and shared by the design
 * canvas, the whiteboard and the slides Canvas view. Off (the default), the
 * wheel pans and ⌘/Ctrl + wheel zooms. On, the wheel zooms at the pointer
 * without a modifier key, and panning is a drag with the right or middle
 * button or with Space held. It is meant for a mouse: while it is on, a
 * trackpad's two-finger scroll zooms too. A pinch zooms either way.
 */

import { COMMENTS_HOST, COMMENTS_PINCH, listenForPinch, type Pinch, type SafariGesture } from './collab/pinch.ts';

const KEY = 'open-artifacts-canvas-wheel-zoom';

const listeners = new Set<() => void>();

/** Whether a plain wheel zooms. */
export function wheelZooms(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Turns "Scroll to zoom" on or off for this browser. */
export function setWheelZooms(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    /* storage may be unavailable */
  }
  for (const listener of [...listeners]) listener();
}

/** Calls `listener` when the choice changes here or in another tab. */
export function onWheelZoomsChange(listener: () => void): () => void {
  listeners.add(listener);
  const storage = (event: StorageEvent): void => {
    if (event.key === KEY || event.key === null) listener();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', storage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', storage);
  };
}

/** Whether a pinch is over the comments. An event from inside a layer's shadow root has its host as the target. */
export function overComments(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest(`[${COMMENTS_HOST}]`);
}

/** Pinches on `area`, those the comments pass along included. */
function listenOverComments(area: HTMLElement, take: (event: Pinch, target: EventTarget | null) => void, signal: AbortSignal): void {
  listenForPinch(area, event => take(event, event.target), signal);
  area.addEventListener(COMMENTS_PINCH, event => {
    const inner = (event as CustomEvent<Pinch>).detail;
    if (inner instanceof Event) take(inner, event.target);
  }, { signal });
}

/** A fixed control with no zoomable content behind it, such as a title bar; `enabled` narrows it to some of what is
 * inside `element`. */
export function blockTrackpadZoom(element: HTMLElement, enabled: (target: EventTarget | null) => boolean = () => true): () => void {
  const controller = new AbortController();
  listenOverComments(element, (event, target) => {
    if (enabled(target)) event.preventDefault();
  }, controller.signal);
  return () => controller.abort();
}

/** The `ref` of an editor's outermost element: a pinch over the comments that no view inside it zoomed with does nothing,
 * rather than enlarge the page with every control on it. */
export const blockCommentPinches = (element: HTMLDivElement): (() => void) => blockTrackpadZoom(element, overComments);

/** Listen on the common parent of a canvas and its floating tools, after the controls and canvas have had first use. */
export function watchCanvasPinches(area: HTMLElement, surface: HTMLElement, handlers: {
  enabled(target: EventTarget | null): boolean;
  wheel(event: WheelEvent): void;
  gesture(event: SafariGesture): void;
}): () => void {
  const controller = new AbortController();
  const take = (event: Pinch, target: EventTarget | null) => {
    if (event.defaultPrevented || !handlers.enabled(target)) return;
    if (surface.closest('[inert]') || surface.checkVisibility?.() === false) return;
    const { clientX: x, clientY: y } = event;
    const rect = surface.getBoundingClientRect();
    if (!(x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom)) return;
    event.preventDefault();
    if (event instanceof WheelEvent) handlers.wheel(event);
    else handlers.gesture(event);
  };
  listenOverComments(area, take, controller.signal);
  return () => controller.abort();
}

/** For views that zoom by a factor, turn Safari's cumulative scale into steps and ignore its companion wheel.
 * Expire a lost gestureend so a later pinch still works. */
export function watchTrackpadZoom(
  area: HTMLElement,
  surface: HTMLElement,
  wheelFactor: (event: WheelEvent) => number,
  zoom: (factor: number, clientX: number, clientY: number) => void,
  enabled: (target: EventTarget | null) => boolean = () => true,
): () => void {
  let lastScale = 1;
  let gestureAt = -Infinity;
  return watchCanvasPinches(area, surface, {
    enabled,
    wheel(event) {
      if (event.timeStamp - gestureAt > 1000) zoom(wheelFactor(event), event.clientX, event.clientY);
    },
    gesture(event) {
      gestureAt = event.type === 'gestureend' ? -Infinity : event.timeStamp;
      if (event.type === 'gesturestart') lastScale = 1;
      if (event.type !== 'gesturechange' || !(event.scale > 0) || !Number.isFinite(event.scale)) return;
      zoom(event.scale / lastScale, event.clientX, event.clientY);
      lastScale = event.scale;
    },
  });
}
