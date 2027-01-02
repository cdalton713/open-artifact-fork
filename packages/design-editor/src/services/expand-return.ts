/**
 * Puts the keyboard back on the button that filled the window with an
 * artboard, or showed it as the screen of Prototype view, once that closes
 * (lib/expand-return.ts says when), and pans so its title shows.
 */

import { givesFocusBack, returnTargets, type Opener } from '../lib/expand-return.ts';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { boardTitleRect, revealRect } from './viewport.ts';

let opener: Opener | null = null;

/** The last thing the person did was press the pointer, not a key. */
let pointed = false;

/** Call as an artboard is about to open from its title or menu. Returns whether the keyboard opened it. */
export function noteExpandOpener(path: string, keyboard: boolean): boolean {
  opener = { path, keyboard: keyboard || (!pointed && Boolean(document.activeElement?.closest('[role="menu"]'))) };
  return opener.keyboard;
}

export function startExpandReturn(): void {
  const note = (event: Event): void => void (pointed = event.type === 'pointerdown');
  window.addEventListener('pointerdown', note, true);
  window.addEventListener('keydown', note, true);
  useView.subscribe((view, before) => {
    if (before.mode === 'focused' && view.mode !== 'focused' && before.focused) giveBack(before.focused);
    // Another screen, or a way out other than Back to canvas: the button is no longer where the person came from.
    else if (view.mode === 'canvas' && view.screen?.file !== before.screen?.file && view.screen?.file !== opener?.path) opener = null;
  });
}

/**
 * Call before Back to canvas leaves the screen `file`: true when the focus
 * goes back to the button that opened it, from the keyboard or with the
 * keyboard in the bars now (`inBars`).
 */
export function returnFromScreen(file: string, inBars: boolean): boolean {
  if (opener?.path !== file) return false;
  opener = { ...opener, keyboard: opener.keyboard || inBars };
  if (!givesFocusBack({ opener, touch: matchMedia('(pointer: coarse)').matches, toScreen: false })) return false;
  giveBack(file);
  return true;
}

/** Takes the keyboard out of an artboard's frame, where Escape was pressed. */
export function leaveFrame(): void {
  if (document.activeElement?.tagName !== 'IFRAME') return;
  (document.activeElement as HTMLElement).blur();
  window.focus();
}

function giveBack(viewed: string): void {
  const from = opener;
  opener = null;
  // Two frames: the canvas has drawn its titles by then.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const view = useView.getState();
    const closing = { opener: from, touch: matchMedia('(pointer: coarse)').matches, toScreen: view.screen !== null || view.screenBehind !== null };
    if (view.mode !== 'canvas') return;
    leaveFrame();
    if (!givesFocusBack(closing)) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    for (const path of returnTargets(from, viewed)) {
      const button = document.querySelector<HTMLElement>(`[data-board-title="${CSS.escape(path)}"] [data-board-action="expand"]`);
      if (!button) continue;
      button.focus({ preventScroll: true });
      if (document.activeElement !== button) continue;
      const entry = useDocument.getState().canvas.boards[path];
      if (entry && button.matches(':focus-visible')) requestAnimationFrame(() => revealRect(boardTitleRect(entry, useView.getState().camera.zoom)));
      return;
    }
  }));
}
