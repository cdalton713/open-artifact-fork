/**
 * The notice after the slides' size changed: what they are now, with a button
 * that asks the agent to fit them. It goes when it stops being true (undone,
 * or another size chosen).
 */

import { deckOrder, useDeck } from '../state/deck.ts';
import { toast } from '@openartifactsai/ui';
import type { DeckSize } from '@openartifactsai/slides-core';
import { uiFormat } from '../i18n/locale.ts';
import { focusStage } from '../lib/focus-landing.ts';
import { slideSizeName } from '../lib/slide-size-name.ts';
import { askAgentToFit, useAgent } from './agent.ts';

let withdrawLast: (() => void) | undefined;

/** Tells that the slides went from `before` to `size`; `picker` gets the focus when the notice goes with the focus in it. */
export function noticeSlideSize(before: DeckSize, size: DeckSize, picker: HTMLElement | null): void {
  withdrawLast?.();
  if (deckOrder(useDeck.getState()).length === 0) return;
  const title = uiFormat`Slides are now ${slideSizeName(size)}. Check that everything still fits.`;
  const { available, name } = useAgent.getState().status;
  const buttonId = 'slide-size-fit';
  const id = toast.add(
    available
      ? { title, timeout: 0, actionProps: { id: buttonId, children: uiFormat`Ask ${name} to fit`, onClick: () => void askAgentToFit(before, size) }, onClose: () => stop() }
      : { title, onClose: () => stop() },
  );
  const unsubscribe = useDeck.subscribe((state) => {
    if ((state.index.size ?? '16:9') !== size) withdraw();
  });
  const stop = (): void => {
    unsubscribe();
    if (withdrawLast === withdraw) withdrawLast = undefined;
  };
  const withdraw = (): void => {
    const focused = document.getElementById(buttonId)?.closest('[data-toast]')?.contains(document.activeElement);
    toast.close(id);
    stop();
    if (!focused) return;
    if (picker?.isConnected) picker.focus({ preventScroll: true });
    else focusStage();
  };
  withdrawLast = withdraw;
}
