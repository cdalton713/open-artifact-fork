/** Waiting for typing and pointer moves to end before background work changes the design. */

import { editingBusy } from '../lib/editing-busy.ts';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';

/** How far a held pointer travels before it is moving something rather than pressing. */
const MOVED = 3;

let pressed: { x: number; y: number } | null = null;
let dragging = false;

const release = (): void => {
  pressed = null;
  dragging = false;
};

// Moving an element inside an artboard leaves no mark in the stores, so the pointer is watched here.
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', (event) => (pressed = event.button === 0 ? { x: event.clientX, y: event.clientY } : null), true);
  window.addEventListener(
    'pointermove',
    (event) => {
      if (!(event.buttons & 1)) release();
      else if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) >= MOVED) dragging = true;
    },
    true,
  );
  for (const type of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(type, release, type !== 'blur');
}

export const busyEditing = (): boolean => editingBusy({ gesture: useDocument.getState().gesture, textEdit: useView.getState().textEdit, dragging });

/** Resolves once nothing is being typed or moved, or once `givenUp` says the work is no longer wanted. */
export function whenIdle(givenUp: () => boolean = () => false): Promise<void> {
  return new Promise((resolve) => {
    if (!busyEditing() || givenUp()) return resolve();
    // A pointer release changes no store, so this also looks on a timer.
    const timer = setInterval(() => {
      if (busyEditing() && !givenUp()) return;
      clearInterval(timer);
      resolve();
    }, 150);
  });
}
