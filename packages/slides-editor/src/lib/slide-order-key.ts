/** The keys that move slides in the deck's order from their thumbnails. */

import type { KeyChord } from '@openartifactsai/ui/key-chord';
import type { ModifiedKey } from './shortcut-keys.ts';

export type SlideMove = 'earlier' | 'later' | 'start' | 'end';

/** The chord of each move, as the slide menu and Keyboard shortcuts show it. */
export const SLIDE_MOVE_KEYS: Readonly<Record<SlideMove, KeyChord>> = {
  earlier: { mod: true, key: 'ArrowUp' },
  later: { mod: true, key: 'ArrowDown' },
  start: { mod: true, shift: true, key: 'ArrowUp' },
  end: { mod: true, shift: true, key: 'ArrowDown' },
};

/** The move a key asks for: the Command key on Apple platforms or Ctrl elsewhere, alone, with an arrow; Shift goes all the way. */
export function slideMoveKey(event: ModifiedKey, apple: boolean): SlideMove | null {
  const command = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!command || event.altKey) return null;
  if (event.key === 'ArrowUp') return event.shiftKey ? 'start' : 'earlier';
  if (event.key === 'ArrowDown') return event.shiftKey ? 'end' : 'later';
  return null;
}
