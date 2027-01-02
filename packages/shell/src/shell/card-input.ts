/**
 * Shown as a live card, this Shell tells the board what its page made nothing of: the keys, wheel turns and drags the
 * board said it takes (`card_takes`). What it takes goes on to the page, which passes on nothing else, and again after
 * each load of the page. Pure (the windows are `send`).
 */

import { cardGestureOf, cardKeyOf, cardTakesOf, type CardTakes, type ShellToHost, type ShellToPage } from '@openartifactsai/protocol';

export interface CardInputSend {
  toBoard(message: Extract<ShellToHost, { openArtifacts: 'card_ready' | 'card_key' | 'card_gesture' }>): void;
  toPage(message: Extract<ShellToPage, { openArtifacts: 'card_takes' }>): void;
}

export interface CardInput {
  /** This window listens: the board says what it takes. */
  ready(): void;
  fromBoard(takes: unknown): void;
  /** The page frame loaded a document, or its editor connected. */
  pageLoaded(): void;
  fromPage(message: { key?: unknown; gesture?: unknown }): void;
}

export function createCardInput(send: CardInputSend): CardInput {
  let takes: CardTakes | null = null;
  const tellPage = (): void => {
    if (takes) send.toPage({ openArtifacts: 'card_takes', takes });
  };
  return {
    ready: () => send.toBoard({ openArtifacts: 'card_ready' }),
    fromBoard(said) {
      takes = cardTakesOf(said);
      tellPage();
    },
    pageLoaded: tellPage,
    fromPage(message) {
      const key = cardKeyOf(message.key);
      if (key && takes?.keys) send.toBoard({ openArtifacts: 'card_key', key });
      const gesture = cardGestureOf(message.gesture);
      if (!gesture || !takes) return;
      const taken = gesture.kind === 'wheel' ? takes.wheel : gesture.kind === 'zoom' ? takes.zoom : takes.drag;
      // A drag that began goes on to its end: the board may stop taking them while it moves the card.
      if (taken || gesture.kind === 'drag-end' || gesture.kind === 'drag-cancel') send.toBoard({ openArtifacts: 'card_gesture', gesture });
    },
  };
}
