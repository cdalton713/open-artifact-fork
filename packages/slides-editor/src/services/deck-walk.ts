/** Ties the frame of a deck that is a whole slide to the show around it (`lib/live-show.ts` says which decks). */

import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { watchDeckWalk, type DeckSteps, type DeckWalk } from '@openartifactsai/editor-kit/show-steps';

/** What the show gives a deck it walks. */
export interface WalkedDeck {
  /** The show's hold on the deck on screen. */
  walk: RefObject<DeckWalk | null>;
  /** The show came back to it. */
  fromEnd: boolean;
  changed(steps: DeckSteps): void;
}

/** `deck`: absent for a frame the show does not walk. `onScreen`: not opening ahead, nor leaving. */
export function useDeckWalk(frame: HTMLIFrameElement | null, url: string | undefined, deck: WalkedDeck | undefined, onScreen: boolean): void {
  const latest = useRef(deck);
  latest.current = deck;
  const origin = deck && url ? new URL(url).origin : undefined;
  const [walk, setWalk] = useState<DeckWalk | null>(null);
  useLayoutEffect(() => {
    if (!frame || !origin) return;
    const watched = watchDeckWalk(frame, origin, (steps) => latest.current?.changed(steps));
    setWalk(watched);
    return () => {
      watched.stop();
      setWalk(null);
    };
  }, [frame, origin]);
  const held = deck?.walk;
  const fromEnd = deck?.fromEnd === true;
  useLayoutEffect(() => {
    if (!walk || !held || !onScreen) return;
    held.current = walk;
    walk.enter(fromEnd);
    return () => {
      held.current = null;
      walk.leave();
    };
  }, [walk, held, onScreen, fromEnd]);
}
