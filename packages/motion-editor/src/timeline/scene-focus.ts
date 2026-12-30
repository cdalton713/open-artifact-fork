/** Which scene card on the strip has keyboard focus, for keys that act on a scene (a card is a `[data-scene-button]`). */

import { create } from 'zustand';

export interface FocusedSceneCard {
  /** The card's place on the strip. */
  index: number;
  /** Its scene's id; `null` for a chapter. */
  key: string | null;
}

export const useSceneStripFocus = create<{ card: FocusedSceneCard | null }>()(() => ({ card: null }));

/** The scene card with keyboard focus now, or `null`. */
export const focusedSceneCard = (): FocusedSceneCard | null => useSceneStripFocus.getState().card;

export function setFocusedSceneCard(card: FocusedSceneCard | null): void {
  const was = useSceneStripFocus.getState().card;
  if (was?.index === card?.index && was?.key === card?.key) return;
  useSceneStripFocus.setState({ card });
}

const STRIP_CONTROLS = '[data-scene-button], [data-scene-menu], [data-scene-drag], [data-video-transport], [data-play-row]';
let pending: AbortController | undefined;

export function resumeCardAfterEdit(index: number): void {
  pending?.abort();
  const task = new AbortController();
  pending = task;
  const { signal } = task;
  const cancel = (): void => task.abort();
  const restore = (onlyCard: boolean): void => {
    if (signal.aborted || !document.hasFocus()) return;
    const active = document.activeElement;
    const free = active === null || active === document.body;
    cancel();
    if (free ? onlyCard : active.closest(onlyCard ? '[data-scene-button]' : STRIP_CONTROLS) === null) return;
    document.querySelector<HTMLElement>(`[data-scene-button="${index}"]`)?.focus({ preventScroll: true });
  };
  const options = { capture: true, signal };
  window.addEventListener('pagehide', cancel, { signal });
  document.addEventListener('pointerdown', cancel, options);
  document.addEventListener('keydown', cancel, options);
  if (document.hasFocus()) {
    setTimeout(() => {
      restore(false);
      cancel();
    }, 0);
    return;
  }
  document.addEventListener('focusin', () => setTimeout(() => restore(true), 0), { ...options, once: true });
  window.addEventListener('focus', () => setTimeout(cancel, 1000), { signal, once: true });
}
