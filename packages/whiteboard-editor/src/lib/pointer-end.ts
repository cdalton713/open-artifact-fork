/** A mouse or pen can report no buttons just before its up event, especially over an iframe. */
export const RELEASE_WAIT_MS = 200;
const modifier = (key: string) => ['Control', 'Shift', 'Alt', 'Meta'].includes(key);

export function modifiersMatch(first: MouseEvent, second: MouseEvent): boolean {
  return first.altKey === second.altKey && first.ctrlKey === second.ctrlKey &&
    first.metaKey === second.metaKey && first.shiftKey === second.shiftKey;
}

interface PointerActions {
  move?(event: PointerEvent): void;
  pause?(): void;
  release(event: PointerEvent): void;
  cancel(event: PointerEvent): void;
  /** A column width should stay where it was last seen even if the window closed. */
  keepLast?: boolean;
  /** A zoom sheet finishes at the actual release point. */
  captureOnly?: boolean;
  fallback?: Element;
  signal?: AbortSignal;
}

/** Follow one pointer across controls and windows. The returned function stops silently. */
export function followPress(press: PointerEvent, owner: Element, actions: PointerActions): () => void {
  const doc = owner.ownerDocument;
  const view = doc.defaultView ?? window;
  const id = press.pointerId;
  const control = new AbortController();
  const options = { capture: true, signal: control.signal };
  let last = press;
  let moved = false;
  let blurred = false;
  let grace: number | undefined;
  let blurTimeout: number | undefined;
  const disconnected = () => !owner.isConnected && !actions.fallback?.isConnected;
  const grab = (target: Element): void => {
    try { target.setPointerCapture(id); } catch { /* The press ended before the component mounted. */ }
  };
  const stop = () => {
    if (control.signal.aborted) return;
    control.abort();
    view.clearTimeout(grace);
    view.clearTimeout(blurTimeout);
    for (const node of [owner, actions.fallback]) {
      try { if (node?.hasPointerCapture(id)) node.releasePointerCapture(id); } catch { /* Already released. */ }
    }
  };
  const end = (commit: boolean, event = last) => {
    if (control.signal.aborted) return;
    stop();
    if (commit) actions.release(event);
    else actions.cancel(event);
  };
  const lost = () => end(!!actions.keepLast);
  const wait = () => {
    if (grace !== undefined) return;
    actions.pause?.();
    grace = view.setTimeout(lost, RELEASE_WAIT_MS);
  };
  if (actions.signal?.aborted) return stop;
  actions.signal?.addEventListener('abort', stop, options);
  grab(owner);
  view.addEventListener('pointermove', event => {
    if (event.pointerId !== id) return;
    if (disconnected()) return end(false);
    if (event.buttons === 0 && event.pointerType !== 'touch') return wait();
    view.clearTimeout(grace);
    view.clearTimeout(blurTimeout);
    grace = undefined;
    blurred = false;
    moved = true;
    last = event;
    actions.move?.(event);
  }, options);
  view.addEventListener('pointerup', event => {
    if (event.pointerId !== id) return;
    if (disconnected()) return end(false);
    if (!actions.captureOnly && grace !== undefined) {
      if (!moved || modifiersMatch(event, last)) actions.move?.(event);
      else return end(true, last);
    }
    end(true, event);
  }, options);
  view.addEventListener('pointercancel', event => {
    if (event.pointerId === id) end(false, event);
  }, options);
  view.addEventListener('lostpointercapture', event => {
    if (event.pointerId !== id || !owner.contains(event.target as Node | null) && event.target !== doc) return;
    if (!owner.isConnected && actions.fallback?.isConnected) return grab(actions.fallback);
    if (disconnected()) return end(false, event);
    if (!event.buttons && event.pointerType !== 'touch') wait();
    else if (actions.captureOnly) end(false, event);
  }, options);
  view.addEventListener('pointerdown', event => {
    if (event === press) return;
    if (grace !== undefined || blurred || event.pointerId === id || (event.isPrimary && event.pointerType === last.pointerType)) lost();
  }, options);
  view.addEventListener('keydown', event => {
    if (disconnected()) return end(false);
    if (actions.captureOnly) {
      if (grace !== undefined && !event.repeat && !modifier(event.key)) lost();
      return;
    }
    if (blurred && actions.keepLast && modifier(event.key)) return;
    if (grace !== undefined || blurred) return lost();
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
    event.stopPropagation();
    event.preventDefault();
    end(false);
  }, options);
  view.addEventListener('blur', event => {
    if (event.target !== view || doc.hasFocus()) return;
    if (actions.captureOnly || (actions.keepLast && doc.hidden)) return lost();
    blurred = true;
    if (actions.keepLast) {
      view.clearTimeout(blurTimeout);
      blurTimeout = view.setTimeout(lost, 3000);
      view.addEventListener('beforeunload', lost, options);
    }
  }, options);
  view.addEventListener('focus', event => {
    if (event.target !== view) return;
    if (actions.keepLast) view.clearTimeout(blurTimeout);
    else if (blurred) lost();
  }, options);
  return stop;
}
