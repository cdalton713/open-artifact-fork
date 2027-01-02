/** What the keys do in a field that says a step of a diagram. */

import type { StepMove } from '@openartifactsai/slides-core';
import { isComposingKey, shortcutLetter } from '@openartifactsai/ui/keys';

export interface StepField {
  /** What is in the field. */
  words: string;
  /** Whether it holds words that are not in the diagram yet. */
  typed: boolean;
  /** How many steps are under this one. */
  under: number;
  /** Whether the person is at work in the field, not passing it with Tab. */
  entered: boolean;
}

export type StepKeyAct =
  /** Writes the field, then moves, adds or removes the step. */
  | { does: 'edit'; move: StepMove }
  /** Writes the field and lets the key save the deck. */
  | { does: 'save' }
  /** Forgets what was typed; Tab moves on from here. */
  | { does: 'drop' }
  | { does: 'go'; by: -1 | 1 };

export type StepKeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'repeat' | 'isComposing' | 'keyCode'>;

const edit = (move: StepMove): StepKeyAct => ({ does: 'edit', move });

/** What `event` does in the field, or null when the key is the field's or the page's own. */
export function stepKeyAct(event: StepKeyPress, { words, typed, under, entered }: StepField): StepKeyAct | null {
  const { key, altKey, shiftKey, repeat } = event;
  if (isComposingKey(event)) return null;
  if (event.metaKey || event.ctrlKey) return !altKey && !shiftKey && shortcutLetter(event) === 's' ? { does: 'save' } : null;
  if (key === 'Tab') return entered && !altKey ? edit(shiftKey ? 'outdent' : 'indent') : null;
  if (shiftKey) return null;
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const up = key === 'ArrowUp';
    return altKey ? edit(up ? 'earlier' : 'later') : { does: 'go', by: up ? -1 : 1 };
  }
  if (altKey) return null;
  switch (key) {
    case 'Enter':
      return edit('add');
    case 'Escape':
      return typed || entered || repeat ? { does: 'drop' } : null;
    case 'Backspace':
      return words === '' && under === 0 && !repeat ? edit('remove') : null;
    default:
      return null;
  }
}

const PASSING = new Set(['Tab', 'Escape', 'Shift', 'Control', 'Alt', 'Meta']);

/** Whether `key` puts the person to work in the field, rather than on the way through. */
export const isWorkKey = (key: string): boolean => !PASSING.has(key);
