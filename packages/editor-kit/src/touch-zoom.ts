/**
 * Fingers on a canvas. Two of them zoom and pan it wherever they land, on its
 * buttons and handles too. A finger alone on a control may be a tap: it moves
 * nothing until it has gone further than a tap does, so the control still gets
 * its click.
 *
 * {@link createFingers} is the arithmetic, without a DOM; {@link watchTouchZoom}
 * wires it to an element.
 */

/** A point on screen, client px. */
export interface ScreenPoint {
  x: number;
  y: number;
}

/** How far a fingertip goes before it is no longer a tap, px. */
export const FINGER_SLOP = 9;

/** One move of a gesture. */
export interface FingerStep {
  fingers: 1 | 2;
  /** The fingers' middle before the move, and after it. */
  from: ScreenPoint;
  to: ScreenPoint;
  /** How many times as far apart the fingers are as when both had come down. */
  spread: number;
}

/** The fingers down on a surface, by id. */
export interface Fingers {
  /** `mayTap`: it landed on a control. */
  down(id: number, at: ScreenPoint, mayTap: boolean): void;
  /** What the moved fingers come to, or null while they do nothing. A third finger is only kept in reserve. */
  move(moved: ReadonlyMap<number, ScreenPoint>): FingerStep | null;
  up(id: number): void;
  clear(): void;
  count(): number;
}

interface Finger {
  start: ScreenPoint;
  at: ScreenPoint;
  mayTap: boolean;
}

const distance = (a: ScreenPoint, b: ScreenPoint): number => Math.hypot(a.x - b.x, a.y - b.y);

export function createFingers(): Fingers {
  const held = new Map<number, Finger>();
  let startApart = 0;

  const points = (): ScreenPoint[] => [...held.values()].slice(0, 2).map((finger) => finger.at);
  const middle = ([a, b = a]: ScreenPoint[]): ScreenPoint => (a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : { x: 0, y: 0 });
  const apart = ([a, b]: ScreenPoint[]): number => (a && b ? distance(a, b) : 0);
  const changed = (): void => {
    startApart = apart(points());
  };

  return {
    down(id, at, mayTap) {
      held.set(id, { start: at, at, mayTap });
      changed();
    },
    move(moved) {
      const before = points();
      for (const [id, at] of moved) {
        const finger = held.get(id);
        if (!finger) continue;
        finger.at = at;
        if (distance(at, finger.start) > FINGER_SLOP) finger.mayTap = false;
      }
      const now = points();
      if (now.length === 0) return null;
      if (now.length === 1 && [...held.values()][0]?.mayTap) return null;
      const gap = apart(now);
      startApart ||= gap;
      return { fingers: now.length === 1 ? 1 : 2, from: middle(before), to: middle(now), spread: startApart > 0 && gap > 0 ? gap / startApart : 1 };
    },
    up(id) {
      held.delete(id);
      changed();
    },
    clear() {
      held.clear();
      startApart = 0;
    },
    count: () => held.size,
  };
}

/** Whether a press here is a control's own. */
export function onControl(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('button, a, input, select, textarea') !== null;
}

/** The view the fingers move. */
export interface TouchZoomView {
  /** Whether a finger that lands here counts. */
  enabled(target: EventTarget | null): boolean;
  scale(): number;
  /** The view comes to `scale`, with what lay under `from` now under `to` (client px). */
  pinch(scale: number, from: ScreenPoint, to: ScreenPoint): void;
  /** A finger alone drags the view: the one left after a pinch, or one that landed where `pansFrom` says. */
  pan?(dx: number, dy: number): void;
  pansFrom?(target: EventTarget | null): boolean;
  /** An element that follows fingers itself. Fingers that are all on it are left to it. */
  native?: Element;
}

export interface TouchZoom {
  /** Two fingers are down. Safari's gesture events that come with them must not zoom a second time. */
  pinching(): boolean;
  stop(): void;
}

/** Follows the fingers that land in `area`. The browser keeps one-finger scrolling there, and no longer zooms the page. */
export function watchTouchZoom(area: HTMLElement, view: TouchZoomView): TouchZoom {
  const controller = new AbortController();
  const { signal } = controller;
  const fingers = createFingers();
  const targets = new Map<number, EventTarget>();
  const pointers = new Map<number, EventTarget>();
  let startScale = 1;
  let pinching = false;
  let pans = false;

  const native = (on: Iterable<EventTarget | null>): boolean => view.native !== undefined && [...on].every((target) => target === view.native);

  const touchAction = area.style.touchAction;
  area.style.touchAction = 'pan-x pan-y';

  // Touch events go on when the browser cancels a pointer to scroll, so they carry the gesture. Pointer events only end what the first finger began.
  area.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'touch' || !event.target) return;
    if (event.isPrimary) pointers.clear();
    if (!view.enabled(event.target)) return;
    const others = [...pointers];
    pointers.set(event.pointerId, event.target);
    if (event.isPrimary || fingers.count() === 0 || native([...targets.values(), event.target])) return;
    event.stopPropagation();
    for (const [pointerId, target] of others) target.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId, pointerType: 'touch' }));
  }, { signal, capture: true });
  for (const type of ['pointerup', 'pointercancel'] as const) {
    window.addEventListener(type, (event) => {
      if (event.isTrusted) pointers.delete(event.pointerId);
    }, { signal, capture: true });
  }

  const count = (): void => {
    const two = fingers.count() >= 2 && !native(targets.values());
    if (two) startScale = view.scale();
    else if (pinching) pans = fingers.count() === 1;
    pinching = two;
  };
  area.addEventListener('touchstart', (event) => {
    if (event.touches.length === event.changedTouches.length) {
      fingers.clear();
      targets.clear();
      pinching = false;
    }
    for (const { identifier, target, clientX: x, clientY: y } of event.changedTouches) {
      if (!view.enabled(target)) continue;
      pans = fingers.count() === 0 && (view.pansFrom?.(target) ?? false);
      targets.set(identifier, target);
      fingers.down(identifier, { x, y }, onControl(target));
    }
    count();
  }, { signal, capture: true, passive: true });
  area.addEventListener('touchmove', (event) => {
    const step = fingers.move(new Map([...event.changedTouches].map((touch) => [touch.identifier, { x: touch.clientX, y: touch.clientY }])));
    if (!step || !(pinching || (pans && view.pan))) return;
    // A scroll the browser began with the first finger goes on under the second, and carries the view itself.
    const scrolling = !event.cancelable;
    event.preventDefault();
    if (pinching) view.pinch(startScale * step.spread, scrolling ? step.to : step.from, step.to);
    else if (!scrolling) view.pan?.(step.to.x - step.from.x, step.to.y - step.from.y);
  }, { signal, capture: true, passive: false });
  for (const type of ['touchend', 'touchcancel'] as const) {
    area.addEventListener(type, (event) => {
      for (const { identifier } of event.changedTouches) {
        fingers.up(identifier);
        targets.delete(identifier);
      }
      count();
    }, { signal, capture: true });
  }

  return {
    pinching: () => pinching,
    stop() {
      controller.abort();
      area.style.touchAction = touchAction;
    },
  };
}
