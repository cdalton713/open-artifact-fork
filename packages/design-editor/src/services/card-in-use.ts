/** The live link card the person is working in (`@openartifactsai/editor-kit/card-in-use` has the rules). */

import { create } from 'zustand';
import { watchCardInUse } from '@openartifactsai/editor-kit/card-in-use';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';

export const useCardInUse = create<{ note: string | null }>()(() => ({ note: null }));

let watch: ReturnType<typeof watchCardInUse> | null = null;

const focusCanvas = (): void => document.querySelector<HTMLElement>('[data-canvas-surface]')?.focus({ preventScroll: true });

/** Done: back to the canvas. */
export const leaveCard = (): void => watch?.done();

/** Escape in a card's page, also one pressed before the card counts as in use. */
export function escapeCard(): void {
  if (useCardInUse.getState().note) leaveCard();
  else focusCanvas();
}

export function startCardInUse(): () => void {
  const started = watchCardInUse({
    card: (node) => (node instanceof HTMLIFrameElement && !node.inert && node.hasAttribute('data-card-frame') ? node : null),
    bar: '[data-card-bar]',
    paused: () => useDocument.getState().gesture !== null,
    changed: (frame) => {
      const note = frame?.closest('[data-note]')?.getAttribute('data-note') ?? null;
      useCardInUse.setState({ note });
      if (note) useView.getState().select({ kind: 'objects', boards: [], notes: [note] });
    },
    leave: focusCanvas,
  });
  watch = started;
  return () => {
    started.stop();
    if (watch === started) watch = null;
  };
}
