/**
 * The wheel turns, pinches and mouse drags a page made nothing of, for the board that shows the page as a live card: it
 * moves and zooms, and the card is dragged, as if the page were part of the board.
 */

import type { CardGesture, CardTakes } from '@openartifactsai/protocol';
import { scrollsAny } from './scroll-room.ts';

/** Turns of the wheel closer together than this are one movement of the hand, and stay with whoever took the first. */
const ONE_TURN_MS = 200;
/** One line of a wheel that counts in lines, px. */
const LINE_PX = 16;
/** A trackpad's sideways drift, px: too little to say the person means to go sideways. */
const DRIFT_PX = 4;
/** How far the mouse goes before a press is a drag, px. */
const DRAG_PX = 4;

type WindowEvent = 'wheel' | 'pointerdown' | 'pointermove' | 'mousedown' | 'mousemove';

/**
 * Hears an event after every listener of the page, also those it adds later: taken off and put back at the end each time
 * the event sets out. An event the page stops is not heard at all.
 */
function afterThePage<Type extends WindowEvent>(type: Type, signal: AbortSignal, hear: (event: WindowEventMap[Type]) => void): void {
  const toTheEnd = (): void => {
    removeEventListener(type, hear);
    addEventListener(type, hear, { passive: false, signal });
  };
  addEventListener(type, toTheEnd, { capture: true, passive: true, signal });
  // There before the first event: a browser sends a wheel that no listener may cancel as one that cannot be.
  toTheEnd();
}

const boxesOf = (event: Event): Element[] => event.composedPath().filter((at) => at instanceof Element);
const place = (event: MouseEvent): { x: number; y: number } => ({ x: event.clientX / innerWidth, y: event.clientY / innerHeight });
const onScreen = (event: MouseEvent): { screenX: number; screenY: number } => ({ screenX: event.screenX, screenY: event.screenY });

// ---- the wheel ------------------------------------------------------------------------------------------------------

/** Wheel events whose turn a script of the page asked for: it moves something by them. */
const readTurns = new WeakSet<Event>();
let noticesReads = false;

/** From now on `readTurns` holds each wheel event that a script reads the distance of. */
function noticeReads(): void {
  if (noticesReads) return;
  noticesReads = true;
  for (const name of ['deltaX', 'deltaY', 'wheelDelta', 'wheelDeltaY'] as const) {
    const had = Object.getOwnPropertyDescriptor(WheelEvent.prototype, name);
    const read = had?.get;
    if (!read) continue;
    Object.defineProperty(WheelEvent.prototype, name, {
      ...had,
      get(this: WheelEvent): unknown {
        readTurns.add(this);
        return Reflect.apply(read, this, []);
      },
    });
  }
}

/** The way a turn goes, in the wheel's own unit: with Shift held, a wheel that only turns goes sideways. */
function wayOf(event: WheelEvent): { x: number; y: number } {
  return event.shiftKey && event.deltaX === 0 ? { x: event.deltaY, y: 0 } : { x: event.deltaX, y: event.deltaY };
}

/** The page scrolls something by this turn, or would by a real one where this is only the hand's drift. */
function scrollsBy(event: WheelEvent, way: { x: number; y: number }): boolean {
  const boxes = boxesOf(event);
  if (scrollsAny(boxes, true, way.x) || scrollsAny(boxes, false, way.y)) return true;
  const drifts = way.y === 0 && !event.shiftKey && Math.abs(way.x) < DRIFT_PX;
  return drifts && (scrollsAny(boxes, false, -1) || scrollsAny(boxes, false, 1));
}

function passWheel(takes: CardTakes, pass: (gesture: CardGesture) => void, readsCount: boolean, signal: AbortSignal): void {
  let last = -Infinity;
  let pagesTurn = false;
  if (readsCount && takes.wheel) noticeReads();
  afterThePage('wheel', signal, (event) => {
    // Asked before anything here reads the event itself.
    const taken = event.defaultPrevented || readTurns.has(event);
    if (!event.isTrusted || document.fullscreenElement) return;
    const unit = event.deltaMode === 1 ? LINE_PX : event.deltaMode === 2 ? innerHeight : 1;
    if (event.ctrlKey || event.metaKey) {
      if (!takes.zoom || event.defaultPrevented || !event.cancelable) return;
      event.preventDefault();
      pass({ kind: 'zoom', ...place(event), dy: event.deltaY * unit });
      return;
    }
    const way = wayOf(event);
    if (!takes.wheel || (way.x === 0 && way.y === 0)) return;
    if (event.timeStamp - last > ONE_TURN_MS) pagesTurn = taken || !event.cancelable || scrollsBy(event, way);
    last = event.timeStamp;
    if (pagesTurn || taken) return;
    event.preventDefault();
    pass({ kind: 'wheel', ...place(event), dx: way.x * unit, dy: way.y * unit });
  });
}

// ---- drags ----------------------------------------------------------------------------------------------------------

/** What has a use for a press or a drag of its own. */
const TAKES_PRESSES = [
  'a[href]', 'audio', 'button', 'canvas', 'input', 'label', 'select', 'summary', 'textarea', 'video[controls]', '[draggable=true]',
  ...['application', 'button', 'grid', 'scrollbar', 'separator', 'slider', 'textbox'].map((role) => `[role=${role}]`),
].join();
/** Cursors that promise nothing to drag. */
const IDLE_CURSORS = new Set(['auto', 'default', 'pointer', 'text']);

type CaretDocument = Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node } | null };

/** The pointer is on words the person can select. */
function onWords({ clientX: x, clientY: y }: MouseEvent): boolean {
  const from: CaretDocument = document;
  const text = from.caretPositionFromPoint?.(x, y)?.offsetNode ?? document.caretRangeFromPoint?.(x, y)?.startContainer;
  const around = text instanceof Text ? text.parentElement : null;
  if (!text || !around) return false;
  const style = getComputedStyle(around);
  if ((style.userSelect || style.getPropertyValue('-webkit-user-select')) === 'none') return false;
  const words = document.createRange();
  words.selectNodeContents(text);
  return [...words.getClientRects()].some((line) => x >= line.left && x <= line.right && y >= line.top && y <= line.bottom);
}

/** The press is on a scroll bar, the window's or that of the element pressed. */
function onScrollBar(event: MouseEvent, target: Element): boolean {
  if (event.clientX >= document.documentElement.clientWidth) return true;
  return target.clientWidth > 0 && (event.offsetX >= target.clientWidth || event.offsetY >= target.clientHeight);
}

/** Nothing under the press can be dragged, pressed or selected. */
function onNothing(event: PointerEvent): boolean {
  if (!event.isTrusted || event.pointerType !== 'mouse' || event.button !== 0 || event.defaultPrevented || document.fullscreenElement) return false;
  const boxes = boxesOf(event);
  const [target] = boxes;
  if (!target || target !== event.composedPath()[0] || (target instanceof HTMLElement && target.isContentEditable)) return false;
  if (!IDLE_CURSORS.has(getComputedStyle(target).cursor) || onScrollBar(event, target)) return false;
  return !boxes.some((at) => at.matches(TAKES_PRESSES)) && !onWords(event);
}

function passDrags(pass: (gesture: CardGesture) => void, signal: AbortSignal): void {
  /** The press that may become a drag, and whether it is one by now. */
  let press: PointerEvent | null = null;
  let dragging = false;
  let clickIsOurs = false;
  /** Mouse events still on their way through the page, or stopped or prevented there. */
  const inPage = { mousedown: false, mousemove: false };

  const first = <Type extends keyof WindowEventMap>(type: Type, hear: (event: WindowEventMap[Type]) => void): void =>
    addEventListener(type, hear, { capture: true, signal });
  const end = (kind: 'drag-end' | 'drag-cancel', at: MouseEvent): void => {
    if (!press) return;
    if (dragging) pass({ kind, ...onScreen(at) });
    dragging = false;
    press = null;
    // The click of this press comes before the next task, if one comes.
    setTimeout(() => (clickIsOurs = clickIsOurs && dragging));
  };

  first('pointerdown', () => {
    press = null;
    dragging = clickIsOurs = false;
  });
  afterThePage('pointerdown', signal, (event) => (press = onNothing(event) ? event : null));
  for (const type of ['mousedown', 'mousemove'] as const) {
    first(type, () => (inPage[type] = true));
    afterThePage(type, signal, (event) => (inPage[type] = event.defaultPrevented));
  }
  first('gotpointercapture', () => {
    // The page follows the pointer itself.
    if (!dragging) press = null;
  });
  first('dragstart', (event) => {
    if (press) event.preventDefault();
  });
  first('selectstart', (event) => {
    if (dragging) event.preventDefault();
  });
  afterThePage('pointermove', signal, (event) => {
    if (event.defaultPrevented && !dragging) press = null;
  });
  afterThePage('mousemove', signal, (event) => {
    if (dragging || !press || !event.isTrusted || inPage.mousedown || inPage.mousemove) return;
    if (Math.hypot(event.screenX - press.screenX, event.screenY - press.screenY) < DRAG_PX) return;
    dragging = clickIsOurs = true;
    document.documentElement.setPointerCapture(press.pointerId);
    getSelection()?.removeAllRanges();
    pass({ kind: 'drag-start', ...place(press), ...onScreen(press) });
    pass({ kind: 'drag-move', ...onScreen(event) });
  });
  first('pointermove', (event) => {
    if (!event.isTrusted || !press) return;
    // Let go outside the window, where nothing told.
    if ((event.buttons & 1) === 0) end('drag-end', event);
    else if (dragging) pass({ kind: 'drag-move', ...onScreen(event) });
  });
  first('pointerup', (event) => end('drag-end', event));
  first('pointercancel', (event) => end('drag-cancel', event));
  first('click', (event) => {
    if (!clickIsOurs) return;
    clickIsOurs = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  });
  signal.addEventListener('abort', () => press && end('drag-cancel', press));
}

export interface UnusedGestures {
  /** What the board takes from now on. */
  take(takes: CardTakes): void;
}

/**
 * Passes on what the board takes of the gestures the page has no use for. `readsCount`: a script that reads how far a
 * wheel event turns has a use for it (a page's own scripts; an editor's read every event).
 */
export function unusedGestures(pass: (gesture: CardGesture) => void, readsCount: boolean): UnusedGestures {
  let listening: AbortController | null = null;
  let taken = '';
  return {
    take(takes) {
      const next = [takes.wheel, takes.zoom, takes.drag].join();
      if (next === taken) return;
      taken = next;
      listening?.abort();
      listening = null;
      if (!takes.wheel && !takes.zoom && !takes.drag) return;
      listening = new AbortController();
      if (takes.wheel || takes.zoom) passWheel(takes, pass, readsCount, listening.signal);
      if (takes.drag) passDrags(pass, listening.signal);
    },
  };
}
