/**
 * The part of the editor's window that shows while an on-screen keyboard is open. A phone's keyboard does not make the
 * window smaller, only the visual viewport of the outermost window: the editor in its frame has a full-height viewport
 * of its own while the keyboard covers its lower half.
 */
import { useSyncExternalStore } from 'react';

/** Where the part that shows starts and ends, px from the top of the window. */
export interface VisibleRoom {
  top: number;
  bottom: number;
}

/** The window and the windows it is framed in, innermost first, as far as they are of the same origin. */
function* windowsAround(view: Window): Generator<{ window: Window; frame: Element | null }> {
  let at = view;
  for (;;) {
    let frame: Element | null = null;
    let outer: Window = at;
    try {
      frame = at.frameElement;
      outer = at.parent;
    } catch {
      // An embedding page on a different origin only leaves this window's own viewport.
    }
    yield { window: at, frame };
    if (!frame || outer === at) return;
    at = outer;
  }
}

/** What shows of a window. A pinch zoom moves the visual viewport too, and leaves the room as it is. */
export function visibleRoom(view: Window = window): VisibleRoom {
  let top = 0;
  let bottom = view.innerHeight;
  let offset = 0;
  for (const { window: at, frame } of windowsAround(view)) {
    const viewport = at.visualViewport;
    if (viewport && viewport.scale === 1) {
      // Not `offsetTop`: Safari moves the page up for the field being typed in by scrolling it, and counts that there too.
      const start = viewport.pageTop - at.scrollY - offset;
      top = Math.max(top, start);
      bottom = Math.min(bottom, start + viewport.height);
    }
    if (frame) offset += frame.getBoundingClientRect().top;
  }
  return { top: Math.round(top), bottom: Math.round(Math.max(0, bottom)) };
}

/** Calls `changed` when the room may have changed, until `signal` aborts. */
export function watchVisibleRoom(changed: () => void, signal: AbortSignal, view: Window = window): void {
  for (const { window: at } of windowsAround(view)) {
    at.visualViewport?.addEventListener('resize', changed, { signal });
    at.visualViewport?.addEventListener('scroll', changed, { signal });
  }
  view.addEventListener('resize', changed, { signal });
}

/** The least of the page that has to show for something to be put on top of the keyboard. On a phone on its side less does. */
const LEAST_ROOM = 173;

export interface Keyboard {
  /** How much of the window's foot it covers, px: what sits there moves up by it. */
  cover: number;
  /** How much of the window shows. */
  room: number;
  /** Nothing fits over it without hiding the text. */
  tight: boolean;
}

let last: Keyboard = { cover: 0, room: 0, tight: false };

function readKeyboard(): Keyboard {
  const { top, bottom } = visibleRoom();
  const cover = Math.max(0, window.innerHeight - bottom);
  const room = Math.max(0, bottom - top);
  if (cover !== last.cover || room !== last.room) last = { cover, room, tight: cover > 0 && room < LEAST_ROOM };
  return last;
}

function watchKeyboard(changed: () => void): () => void {
  const controller = new AbortController();
  watchVisibleRoom(changed, controller.signal);
  return () => controller.abort();
}

export function useKeyboard(): Keyboard {
  return useSyncExternalStore(watchKeyboard, readKeyboard, () => last);
}
