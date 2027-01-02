/**
 * A `goto` that came before the page could follow it. A host asks for the place it kept as soon as the Shell is ready,
 * and the editor behind it may still be loading: with nothing listening yet, the page never hears it. So the last one
 * is also kept, and sent once more when the page first says it can go somewhere. Pure, so it runs under `node --test`.
 */

import type { ChromeCommand, ShellBoot } from '@openartifactsai/protocol';
import { gotoCommand } from './place.ts';

/** Pages of these types say where they are once they can go somewhere, and may report before that. */
const SAYS_ITS_PLACE: ReadonlySet<ShellBoot['type']> = new Set(['slides', 'docs', 'sheets', 'design', 'motion']);
/** How long after the page shows a kept `goto` still counts: later, a place it reports is one the person went to. */
export const EARLY_GOTO_MS = 30_000;

export interface EarlyGoto {
  /** Sends the page to a place, and keeps the command while the page may not hear it. */
  go(command: ChromeCommand): void;
  /** A new document is coming into the frame. */
  coming(): void;
  /** The frame's document shows. */
  shown(): void;
  /** The page reported its state; `ready` is false while it asks to stay covered (a board that is still loading). */
  reported(type: ShellBoot['type'], ready: boolean): void;
  /** The page said where it is. */
  placed(type: ShellBoot['type'], hash: string): void;
}

export function createEarlyGoto(send: (command: ChromeCommand) => void, now: () => number = Date.now): EarlyGoto {
  /** The document in the frame can go to places. */
  let listening = false;
  let kept: ChromeCommand | null = null;
  /** When the wait for the kept command began: it was asked for, or the page showed after it. */
  let since = 0;
  const sendKept = (at: ChromeCommand | null): void => {
    listening = true;
    const command = kept;
    kept = null;
    if (command === null || now() - since > EARLY_GOTO_MS || JSON.stringify(command) === JSON.stringify(at)) return;
    send(command);
  };
  return {
    go(command) {
      send(command);
      kept = listening ? null : command;
      since = now();
    },
    coming() {
      listening = false;
    },
    shown() {
      since = now();
    },
    reported(type, ready) {
      if (ready && !SAYS_ITS_PLACE.has(type)) sendKept(null);
    },
    placed(type, hash) {
      sendKept(gotoCommand(type, hash));
    },
  };
}
