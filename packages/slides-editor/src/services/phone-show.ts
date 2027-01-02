/**
 * On a phone a deck opens in the show, not the editor (the rules are in
 * lib/present-start.ts): the page stays black until the deck is read and the
 * agent's status is known. Leaving a show there, by its Edit button or for a
 * comment, is remembered, and the deck opens in the editor from then on.
 */

import { create } from 'zustand';
import { editorInCard } from '@openartifactsai/editor-kit';
import { awaitsShow, isPhone, startsWaitingShow } from '../lib/present-start.ts';
import { useView } from '../state/view.ts';
import { useAgent } from './agent.ts';
import { useComments } from './comments.ts';
import { useCreation } from './creation.ts';
import { isCoarsePointer, useCoarsePointer } from './pointer.ts';
import { endShow, startShow } from './show.ts';

/** How long the agent's status is waited for, ms. */
const STATUS_WAIT_MS = 500;

const key = (name: string): string => `open-artifacts-slides:${name}:${location.pathname}`;

/** Storage that cannot be read counts as marked: the deck opens in the editor. */
function marked(storage: () => Storage, name: string): boolean {
  try {
    return storage().getItem(key(name)) !== null;
  } catch {
    return true;
  }
}

function mark(storage: () => Storage, name: string): void {
  try {
    storage().setItem(key(name), '1');
  } catch {
    // Storage is full or off: a later visit opens as this one did.
  }
}

const onPhone = (coarse: boolean): boolean => isPhone(coarse, window.screen) && !editorInCard();

/** This page is on a phone, and no card on another page. */
export function useOnPhone(): boolean {
  return onPhone(useCoarsePointer());
}

/** The page waits to open in the show. */
export const usePhoneShow = create<{ waiting: boolean }>()(() => ({ waiting: false }));

/** Before anything is drawn: whether this visit is to open in the show. */
export function awaitPhoneShow(): void {
  const waiting = awaitsShow({
    phone: onPhone(isCoarsePointer()),
    hash: location.hash,
    seen: marked(() => sessionStorage, 'opened'),
    left: marked(() => localStorage, 'show-left'),
  });
  usePhoneShow.setState({ waiting });
}

/** The deck is read, with `opened` on stage: starts the show waited for as soon as the agent's status is known. */
export function startPhoneShow(opened: string | null, recovering: () => boolean): void {
  mark(() => sessionStorage, 'opened');
  useView.subscribe((state, previous) => {
    if (previous.presenting && !state.presenting && onPhone(isCoarsePointer())) mark(() => localStorage, 'show-left');
  });
  useComments.subscribe((state, previous) => {
    const { presenting, showing, showSlide } = useView.getState();
    if (!state.on || previous.on || !presenting || !onPhone(isCoarsePointer())) return;
    endShow();
    showSlide(showing);
  });
  if (!usePhoneShow.getState().waiting) return;

  const settle = (): void => {
    clearTimeout(timer);
    stop();
    const view = useView.getState();
    const focused = document.activeElement ?? document.body;
    const starts = startsWaitingShow({
      writing: useAgent.getState().status.busy || useCreation.getState().writing,
      acted: view.current !== opened || view.selection.length > 0 || view.textEdit !== null || (focused !== document.body && focused !== document.documentElement),
      recovery: recovering(),
      commenting: useComments.getState().on,
    });
    if (starts) startShow('current', 'screen', false, true);
    usePhoneShow.setState({ waiting: false });
  };
  const timer = setTimeout(settle, STATUS_WAIT_MS);
  const stop = useAgent.subscribe((state, previous) => {
    if (state.status !== previous.status) settle();
  });
}
