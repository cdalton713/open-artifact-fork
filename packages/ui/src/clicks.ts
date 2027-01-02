/**
 * A guard for the rest of a double or triple click.
 *
 * A press that closes something (a menu row, the press outside a popover)
 * takes away what was under the pointer: the second and third clicks of
 * the same double or triple click then land on whatever is beneath, a board
 * that adds text on a double click, a row of another list. For a short
 * while after such a press, the mouse events the browser counts as part of a
 * multi-click are swallowed. A dialog does the same for the rest of the double
 * click that opened it.
 */

/** How long after the closing press its follow-up clicks are swallowed. */
export const FOLLOW_UP_CLICK_MS = 500;
/** How far from the closing press a follow-up click may land, px. */
export const FOLLOW_UP_CLICK_SLOP_PX = 8;

/** Where and when the closing press happened. */
export interface PressPoint {
  x: number;
  y: number;
  /** Milliseconds, on the clock passed to the guard. */
  at: number;
}

/** The pointer fields of an event the guard reads. */
export interface PointLike {
  clientX: number;
  clientY: number;
}

/** True when a press at `point`, `now`, is part of the same multi-click as `origin`. */
export function isFollowUpPress(origin: PressPoint, point: PointLike, now: number): boolean {
  if (now < origin.at || now - origin.at > FOLLOW_UP_CLICK_MS) return false;
  return Math.hypot(point.clientX - origin.x, point.clientY - origin.y) <= FOLLOW_UP_CLICK_SLOP_PX;
}

/** The pointer and mouse events the guard swallows. */
export const FOLLOW_UP_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick'] as const;
/** One of {@link FOLLOW_UP_EVENTS}. */
export type FollowUpEventType = (typeof FOLLOW_UP_EVENTS)[number];

/** The parts of an event {@link guardFollowUpClicks} reads. */
export interface FollowUpEvent extends PointLike {
  type: string;
  /** The browser's click count (0 on pointer events). */
  detail?: number;
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

/** The parts of a window {@link guardFollowUpClicks} listens on. */
export interface ClickGuardWindow {
  addEventListener(type: FollowUpEventType | 'blur', listener: (event: FollowUpEvent) => void, capture: boolean): void;
  removeEventListener(type: FollowUpEventType | 'blur', listener: (event: FollowUpEvent) => void, capture: boolean): void;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

/** The guard running on each window: a later closing press takes over from it. */
const running = new WeakMap<ClickGuardWindow, () => void>();

/**
 * Swallows, at the window, the mouse events counted as a second or later click
 * within {@link FOLLOW_UP_CLICK_MS} of the closing press at `origin`; each
 * press swallowed starts the time again. Pointer events carry no count, so the
 * ones at the spot of the last press ({@link FOLLOW_UP_CLICK_SLOP_PX}) go with
 * them. A press of its own, one elsewhere, or the window losing focus ends it.
 * `once` swallows a single click only: the next press is let through whatever
 * its count. Returns a function that ends it early.
 */
export function guardFollowUpClicks(win: ClickGuardWindow, origin: PressPoint, now: () => number = Date.now, once = false): () => void {
  running.get(win)?.();
  let last = origin;
  let pressed = false;
  let spent = false;
  let timer = 0;
  const end = () => {
    if (running.get(win) !== end) return;
    running.delete(win);
    win.clearTimeout(timer);
    for (const type of FOLLOW_UP_EVENTS) win.removeEventListener(type, onEvent, true);
    win.removeEventListener('blur', end, false);
  };
  const wait = (ms: number) => {
    win.clearTimeout(timer);
    timer = win.setTimeout(() => (pressed ? wait(FOLLOW_UP_CLICK_MS) : end()), ms);
  };
  const swallow = (event: FollowUpEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onPointer = (event: FollowUpEvent) => {
    if (event.type === 'pointerdown') {
      if ((once && spent) || !isFollowUpPress(last, event, now())) return end();
      pressed = true;
    }
    // Not prevented: that would keep the browser from sending the mouse events, which tell the count.
    if (pressed) event.stopImmediatePropagation();
  };
  const onMouse = (event: FollowUpEvent) => {
    if ((event.detail ?? 0) <= 1) {
      if (event.type === 'mousedown' || (event.type === 'click' && pressed)) end();
      return;
    }
    swallow(event);
    pressed = event.type === 'mousedown';
    if (pressed) spent = true;
    last = { x: event.clientX, y: event.clientY, at: now() };
    wait(FOLLOW_UP_CLICK_MS);
  };
  const onEvent = (event: FollowUpEvent) => (event.type.startsWith('pointer') ? onPointer(event) : onMouse(event));
  running.set(win, end);
  for (const type of FOLLOW_UP_EVENTS) win.addEventListener(type, onEvent, true);
  win.addEventListener('blur', end, false);
  wait(Math.max(0, FOLLOW_UP_CLICK_MS - (now() - origin.at)));
  return end;
}

/** The fields of a native click (or press) the closing control passes. */
export interface ClosingClick extends PointLike {
  /** The click count: 0 for a click made with the keyboard. */
  detail: number;
  view: ClickGuardWindow | null;
}

/**
 * Starts {@link guardFollowUpClicks} on the event's window for a pointer
 * click that closed something. Keyboard clicks (`detail` 0) have no
 * follow-up and start nothing.
 */
export function swallowFollowUpClicks(click: ClosingClick): void {
  if (click.detail < 1 || !click.view) return;
  guardFollowUpClicks(click.view, { x: click.clientX, y: click.clientY, at: Date.now() });
}

/** The last click made in a popup, kept for the moment the popup closes. */
export interface LastClick {
  /** Call with each click in the popup, before the control it lands on acts. */
  note(click: ClosingClick): void;
  /** Call when the person did something else since, such as pressing a key: the click did not close the popup. */
  forget(): void;
  /** Call as the popup closes: when a click just now did it, the click that follows is swallowed. */
  closed(): void;
}

export function createLastClick(now: () => number = Date.now): LastClick {
  let last: { view: ClickGuardWindow; at: PressPoint } | null = null;
  return {
    note({ detail, view, clientX, clientY }) {
      last = detail < 1 || view === null ? null : { view, at: { x: clientX, y: clientY, at: now() } };
    },
    forget() {
      last = null;
    },
    closed() {
      if (last !== null && now() - last.at.at <= FOLLOW_UP_CLICK_MS) guardFollowUpClicks(last.view, last.at, now, true);
      last = null;
    },
  };
}

/** How long after a dialog opens a multi-click may begin in it and still count as the one that opened it. */
export const OPENING_CLICK_MS = 1000;

/** Where a press falls for an open dialog. */
export type DialogPart = 'popup' | 'backdrop' | 'outside';

/** An event {@link createOpeningClickFilter} judges. */
export interface OpeningClick {
  type: string;
  detail: number;
}

/**
 * Tells which mouse events are the rest of the double or triple click that opened a dialog at `openedAt`: they
 * neither select its words, press its buttons nor close it. The first press counted 1 (or click so counted in the
 * dialog) is a click of its own: from then on nothing is held back.
 */
export function createOpeningClickFilter(openedAt: number) {
  let over = false;
  let begun = false;
  return {
    /** True when the event is to be swallowed. */
    holds(event: OpeningClick, part: DialogPart, now: number): boolean {
      if (over || event.detail < 1) return false;
      if (event.detail === 1) {
        over = event.type === 'mousedown' || (event.type === 'click' && part === 'popup');
        return false;
      }
      if (part === 'popup') begun ||= now - openedAt <= OPENING_CLICK_MS;
      return part === 'backdrop' || (part === 'popup' && begun);
    },
    /** The person did something else first (came back to the window, pressed a disabled control). */
    end(): void {
      over = true;
    },
  };
}
