type DragPoint = Pick<PointerEvent, 'buttons' | 'pointerType' | 'shiftKey' | 'altKey' | 'metaKey' | 'ctrlKey'>;
const modifiers = new Set(['Shift', 'Control', 'Alt', 'Meta']);
const mask = (e: DragPoint): number => Number(e.shiftKey) + 2 * Number(e.altKey) + 4 * Number(e.metaKey) + 8 * Number(e.ctrlKey);

export interface PressGuard {
  accepts(event: DragPoint): boolean;
  useEnd(event: DragPoint): boolean;
  stop(): void;
}

/** A capture change can briefly clear buttons before the actual release is delivered. */
export function guardPress(
  down: Pick<PointerEvent, 'pointerId' | 'pointerType'>,
  abandon: () => void,
  retain = false,
  view: EventTarget = window,
): PressGuard {
  const listeners = new AbortController();
  const { signal } = listeners;
  const options = { capture: true, signal };
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let away: ReturnType<typeof setTimeout> | undefined;
  let blurred = false;
  let keys: number | undefined;
  let pointer = down.pointerType;
  const clear = (): void => {
    clearTimeout(deadline);
    clearTimeout(away);
    away = deadline = undefined;
    blurred = false;
  };
  const stop = (): void => {
    clear();
    listeners.abort();
  };
  const interrupt = (): void => {
    if (signal.aborted) return;
    stop();
    abandon();
  };
  view.addEventListener('keydown', (raw) => {
    const event = raw as KeyboardEvent;
    if (event.repeat || modifiers.has(event.key)) return;
    if (blurred || deadline !== undefined) interrupt();
  }, options);
  view.addEventListener('pointerdown', (raw) => {
    const event = raw as PointerEvent;
    if (event === down) return;
    if (blurred || deadline !== undefined || event.pointerId === down.pointerId || (event.isPrimary && pointer === event.pointerType)) interrupt();
  }, options);
  view.addEventListener('blur', () => {
    if (typeof document !== 'undefined' && document.hasFocus()) return;
    blurred = true;
    if (!retain) return;
    if (typeof document !== 'undefined' && document.hidden) return interrupt();
    clearTimeout(away);
    away = setTimeout(interrupt, 3000);
  }, { signal });
  view.addEventListener('focus', () => {
    if (retain) clearTimeout(away);
    else if (blurred) interrupt();
  }, { signal });
  view.addEventListener('pagehide', interrupt, { signal });
  return {
    accepts(event) {
      if (signal.aborted) return false;
      pointer = event.pointerType;
      if (pointer !== 'touch' && event.buttons === 0) {
        deadline ??= setTimeout(interrupt, 200);
        return false;
      }
      clear();
      keys = mask(event);
      return true;
    },
    useEnd(event) {
      const apply = deadline !== undefined && (keys === undefined || keys === mask(event));
      stop();
      return apply;
    },
    stop,
  };
}

export function captureDrag(
  target: Element,
  down: PointerEvent,
  step: (event: PointerEvent) => void,
  finish: (event: PointerEvent | null) => void,
  retain = false,
): void {
  const listeners = new AbortController();
  const options = { signal: listeners.signal, capture: true };
  const id = down.pointerId;
  const stop = (event: PointerEvent | null): void => {
    if (listeners.signal.aborted) return;
    listeners.abort();
    if (event !== null && guard.useEnd(event)) step(event);
    guard.stop();
    if (target.hasPointerCapture(id)) target.releasePointerCapture(id);
    finish(event);
  };
  const guard = guardPress(down, () => stop(null), retain);
  try {
    target.setPointerCapture(id);
  } catch {
    return stop(null);
  }
  window.addEventListener('lostpointercapture', (event) => {
    if (event.pointerId === id && event.target === target && guard.accepts(event)) stop(null);
  }, options);
  window.addEventListener('pointermove', (event) => {
    if (event.pointerId !== id) return;
    if (!target.isConnected) stop(null);
    else if (guard.accepts(event)) step(event);
  }, options);
  window.addEventListener('pointerup', (event) => {
    if (event.pointerId === id) stop(target.isConnected ? event : null);
  }, options);
  window.addEventListener('pointercancel', (event) => {
    if (event.pointerId === id) stop(null);
  }, options);
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    stop(null);
  }, options);
}

/** Whether the pointer is still within `slop` page pixels of where it went down. */
export const heldWithin = (event: { clientX: number; clientY: number }, from: { x: number; y: number }, slop: number): boolean =>
  Math.hypot(event.clientX - from.x, event.clientY - from.y) <= slop;
