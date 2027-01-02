/**
 * What undo and redo say about artboards a step could not take back
 * (lib/undo-steps.ts `ClearedBoard`).
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import type { ClearedBoard } from './undo-steps.ts';

export interface ClearedNotice {
  title: string;
  /** The other reason, when the step has both. */
  description?: string;
  /** One sentence for all of them, read aloud. */
  spoken: string;
}

const OUTSIDE = {
  undo: {
    one: (title: string) => uiFormat`${title} was edited elsewhere, so your earlier changes to it can’t be undone.`,
    many: (count: number) => uiFormat`${count} artboards were edited elsewhere, so your earlier changes to them can’t be undone.`,
  },
  redo: {
    one: (title: string) => uiFormat`${title} was edited elsewhere, so changes you undid in it can’t be redone.`,
    many: (count: number) => uiFormat`${count} artboards were edited elsewhere, so changes you undid in them can’t be redone.`,
  },
};

const LOST = {
  undo: {
    one: (title: string) => uiFormat`Some earlier changes to ${title} can’t be undone.`,
    many: (count: number) => uiFormat`Some earlier changes to ${count} artboards can’t be undone.`,
  },
  redo: {
    one: (title: string) => uiFormat`Some changes you undid in ${title} can’t be redone.`,
    many: (count: number) => uiFormat`Some changes you undid in ${count} artboards can’t be redone.`,
  },
};

/** `null` when a step has nothing to say. */
export function clearedNotice(cleared: readonly ClearedBoard[], dir: 'undo' | 'redo', titleOf: (path: string) => string): ClearedNotice | null {
  const say = (words: typeof LOST, boards: readonly ClearedBoard[]): string[] =>
    boards.length === 0 ? [] : [boards.length === 1 ? words[dir].one(titleOf(boards[0]!.path)) : words[dir].many(boards.length)];
  const reasons = [
    ...say(OUTSIDE, cleared.filter(({ why }) => why === 'outside')),
    ...say(LOST, cleared.filter(({ why }) => why === 'lost')),
  ];
  const [title, ...others] = reasons;
  if (title === undefined) return null;
  return others.length ? { title, description: others.join(' '), spoken: say(LOST, cleared)[0]! } : { title, spoken: title };
}
