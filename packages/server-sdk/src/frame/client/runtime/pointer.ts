/**
 * What the pointer does on the page while a person comments: a press places a comment, a drag over anything but text
 * draws an area, and a drag over text selects the words of a quote. The page itself hears none of the clicks.
 */

import type { Box } from './boxes.ts';

/** How far a press may move and still be a press, px: a mouse or a pen, and a finger. */
const STEADY = 5;
const STEADY_TOUCH = 16;
/** How long a drag waits for its release after the button is seen up. */
const RELEASE_WAIT_MS = 200;
/** A click this soon after a tap was handled is that tap's own. */
const TAP_CLICK_MS = 700;

const EDITABLE = 'input,textarea,select,[contenteditable]:not([contenteditable="false" i])';

export interface CommentPointer {
  /** Whether the page keeps what is done on this element. */
  leaves(el: Element): boolean;
  /** A press on an element, at a point of the window. `byKey` when a key made the click. */
  press(el: Element | null, x: number, y: number, byKey: boolean): void;
  /** The box being drawn, or null once it is not any more. */
  drawing(box: Box | null): void;
  /** A drawn box, let go at a point of the window. */
  drawn(box: Box, x: number, y: number): void;
  /** Words were selected, let go at a point of the window; false when they can take no comment. */
  selected(range: Range, x: number, y: number): boolean;
}

interface Press {
  x: number;
  y: number;
  target: Element | null;
  /** No other pointer was down with it. */
  alone: boolean;
  /** What was selected when it began. */
  selection: string;
}

interface Drag {
  id: number;
  /** Where it began, in page pixels: the page may scroll meanwhile. */
  fromX: number;
  fromY: number;
  /** Where the pointer is, in the window. */
  x: number;
  y: number;
  target: Element;
  live: boolean;
}

const insideWindow = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;

function onScrollbar(ev: MouseEvent, target: Element): boolean {
  const root = document.documentElement;
  const across = getComputedStyle(root).direction === 'rtl' ? innerWidth - ev.clientX : ev.clientX;
  if (root.clientWidth > 0 && (across >= root.clientWidth || ev.clientY >= root.clientHeight)) return true;
  if (!(target instanceof HTMLElement) || target === root || target === document.body || !/auto|scroll/.test(getComputedStyle(target).overflow)) return false;
  const box = target.getBoundingClientRect();
  const scale = box.width / (target.offsetWidth || box.width || 1) || 1;
  return ev.clientX >= box.left + (target.clientLeft + target.clientWidth) * scale || ev.clientY >= box.top + (target.clientTop + target.clientHeight) * scale;
}

/** Whether a press starts on words the person may select. */
function onWords(x: number, y: number, target: Element): boolean {
  const style = getComputedStyle(target);
  if ((style.userSelect || style.webkitUserSelect) === 'none') return false;
  const range = document.createRange();
  for (const node of target.childNodes) {
    if (node.nodeType !== 3 || !node.nodeValue?.trim()) continue;
    range.selectNodeContents(node);
    for (const line of range.getClientRects()) {
      const above = Math.max(2, line.height / 2);
      if (x >= line.left - 2 && x <= line.right + 2 && y >= line.top - above && y <= line.bottom + above) return true;
    }
  }
  return false;
}

function selectionKey(): string {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed) return '';
  return [selection.anchorOffset, selection.focusOffset, selection.toString()].join(' ');
}

/** Listens until the returned function is called. */
export function watchPointer(comment: CommentPointer): () => void {
  const over = new AbortController();
  const heard = { capture: true, signal: over.signal };
  const presses = new Map<number, Press>();
  let drag: Drag | null = null;
  let release: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  /** The click of what was handled already is still to come. */
  let clickIsOurs = false;
  let tapAt = -Infinity;
  /** The pointer whose drag was called off: its release does nothing. */
  let calledOff: number | null = null;
  let keptSelect: string | null = null;

  const stop = (ev: Event): void => {
    ev.preventDefault();
    ev.stopImmediatePropagation();
  };
  const swallowClick = (): void => {
    clickIsOurs = true;
    requestAnimationFrame(() => (clickIsOurs = false));
  };
  const boxOf = ({ fromX, fromY, x, y }: Drag): Box => {
    const [startX, startY] = [fromX - scrollX, fromY - scrollY];
    return { left: Math.min(startX, x), top: Math.min(startY, y), width: Math.abs(x - startX), height: Math.abs(y - startY) };
  };
  const draw = (): void => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (drag?.live) comment.drawing(boxOf(drag));
    });
  };
  const stopWaiting = (): void => {
    clearTimeout(release);
    release = undefined;
  };
  /** Ends the drag there is, and gives it back when it was one. */
  const end = (): Drag | null => {
    const ended = drag;
    if (!ended) return null;
    drag = null;
    stopWaiting();
    const root = document.documentElement;
    if (keptSelect) root.style.setProperty('user-select', keptSelect);
    else root.style.removeProperty('user-select');
    keptSelect = null;
    if (root.hasPointerCapture(ended.id)) root.releasePointerCapture(ended.id);
    if (!ended.live) return null;
    comment.drawing(null);
    return ended;
  };
  const cancel = (): void => {
    const id = drag?.id ?? null;
    if (end()) calledOff = id;
  };
  const commit = (): void => {
    const done = end();
    if (!done) return;
    swallowClick();
    comment.drawn(boxOf(done), done.x, done.y);
  };
  /**
   * The button is up and nobody said so: another program took the release, or it was outside the window. When none comes
   * soon, a box drawn out of the window is kept as it is, and one that ends inside it is dropped.
   */
  const awaitRelease = (): void => {
    release ??= setTimeout(() => {
      if (!drag) return;
      if (insideWindow(drag.x, drag.y)) cancel();
      else commit();
    }, RELEASE_WAIT_MS);
  };

  window.addEventListener('pointerdown', (ev) => {
    for (const other of presses.values()) other.alone = false;
    clickIsOurs = false;
    tapAt = -Infinity;
    calledOff = null;
    end();
    const el = ev.target instanceof Element && !comment.leaves(ev.target) ? ev.target : null;
    presses.set(ev.pointerId, { x: ev.clientX, y: ev.clientY, target: el, alone: ev.isPrimary && presses.size === 0, selection: selectionKey() });
    if (!el || ev.pointerType !== 'mouse' || ev.button !== 0 || ev.ctrlKey || ev.metaKey || el.closest(EDITABLE) || onScrollbar(ev, el)) return;
    // Shift draws an area over text too.
    if (!ev.shiftKey && onWords(ev.clientX, ev.clientY, el)) return;
    stop(ev);
    focus();
    drag = { id: ev.pointerId, fromX: ev.clientX + scrollX, fromY: ev.clientY + scrollY, x: ev.clientX, y: ev.clientY, target: el, live: false };
    keptSelect = document.documentElement.style.getPropertyValue('user-select');
    document.documentElement.style.setProperty('user-select', 'none');
  }, heard);

  window.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    if (!(ev.buttons & 1)) {
      if (!drag.live) return void end();
      stop(ev);
      drag.x = ev.clientX;
      drag.y = ev.clientY;
      return awaitRelease();
    }
    stop(ev);
    // The button is down after all: the drag goes on.
    stopWaiting();
    drag.x = ev.clientX;
    drag.y = ev.clientY;
    if (!drag.live) {
      const { width, height } = boxOf(drag);
      if (Math.hypot(width, height) <= STEADY) return;
      drag.live = true;
      try {
        document.documentElement.setPointerCapture(ev.pointerId);
      } catch {
        // the pointer is gone already
      }
    }
    draw();
  }, heard);

  window.addEventListener('pointerup', (ev) => {
    const press = presses.get(ev.pointerId);
    presses.delete(ev.pointerId);
    if (drag?.id === ev.pointerId) {
      const { live } = drag;
      drag.x = ev.clientX;
      drag.y = ev.clientY;
      if (live) {
        stop(ev);
        return commit();
      }
      end();
    }
    if (calledOff === ev.pointerId) {
      calledOff = null;
      stop(ev);
      return swallowClick();
    }
    if (!press?.target) return;
    const steady = Math.hypot(ev.clientX - press.x, ev.clientY - press.y) <= (ev.pointerType === 'touch' ? STEADY_TOUCH : STEADY);
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed && selectionKey() !== press.selection && comment.selected(selection.getRangeAt(0), ev.clientX, ev.clientY)) return swallowClick();
    if (!steady) return swallowClick();
    const tap = ev.pointerType !== 'mouse' && press.alone && ev.button <= 0;
    // No click follows a press on what the page took away meanwhile, or on what is disabled.
    const clickless = ev.pointerType === 'mouse' && ev.button === 0 && !onScrollbar(ev, press.target) && (!press.target.isConnected || ev.composedPath().some((node) => node instanceof Element && node.matches(':disabled')));
    if (!tap && !clickless) return;
    tapAt = performance.now();
    comment.press(document.elementFromPoint(press.x, press.y), press.x, press.y, false);
  }, heard);

  window.addEventListener('pointercancel', (ev) => {
    presses.delete(ev.pointerId);
    if (drag?.id === ev.pointerId) cancel();
  }, heard);
  window.addEventListener('lostpointercapture', (ev) => {
    if (drag?.live && ev.pointerId === drag.id) ev.buttons ? cancel() : awaitRelease();
  }, heard);
  window.addEventListener('blur', (ev) => {
    if (ev.target === window) cancel();
  }, heard);
  window.addEventListener('scroll', (ev) => {
    if (!drag?.live) return;
    // The page scrolled under the box: it grows. A box in the page scrolled: what was drawn round has moved.
    if (ev.target === document) draw();
    else if (ev.target instanceof Element && ev.target.contains(drag.target)) cancel();
  }, heard);
  window.addEventListener('keydown', (ev) => {
    if (!drag || ev.key !== 'Escape') return;
    stop(ev);
    cancel();
  }, heard);
  window.addEventListener('dragstart', (ev) => {
    if (drag) stop(ev);
  }, heard);

  window.addEventListener('click', (ev) => {
    const el = ev.target instanceof Element ? ev.target : null;
    if (el && comment.leaves(el)) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (clickIsOurs) {
      clickIsOurs = false;
      return;
    }
    const byKey = ev.detail === 0;
    if (!byKey && performance.now() - tapAt <= TAP_CLICK_MS) return;
    comment.press(el, ev.clientX, ev.clientY, byKey);
  }, heard);

  return () => {
    end();
    if (frame) cancelAnimationFrame(frame);
    over.abort();
  };
}
