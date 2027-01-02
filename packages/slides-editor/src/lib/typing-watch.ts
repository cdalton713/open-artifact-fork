/** What the browser's own editing needs help with, put on the element being typed into for one session. */

import { linkTypedAddresses } from './auto-link.ts';
import { watchCaretPress } from './caret-press.ts';
import { watchFormulaEnds } from './formula-ends.ts';
import { keepLooks } from './keep-looks.ts';
import { watchShift } from './soft-shift.ts';
import { watchLinks } from './typed-links.ts';
import { keepTypedSteps, onWebKit, type StepDirection, type TypedSteps } from './typed-steps.ts';
import { splitUndoGroups } from './undo-groups.ts';

export interface TypingWatch {
  /** Undo steps kept here rather than by the browser (on WebKit). */
  steps: TypedSteps | null;
  stop(): void;
}

/** Call it before listening to `el` oneself: what it puts right on `input` is then in the text already. */
export function watchTyping(el: HTMLElement, options: { apple: boolean; onHistory: (direction: StepDirection) => void; onLink: () => void }): TypingWatch {
  const watching = new AbortController();
  const { signal } = watching;
  watchShift(window);
  const steps = onWebKit() ? keepTypedSteps(el, signal, options.onHistory) : null;
  if (!steps) splitUndoGroups(el, signal);
  watchFormulaEnds(el, signal);
  keepLooks(el, signal);
  watchLinks(el, signal);
  linkTypedAddresses(el, options.onLink, signal);
  watchCaretPress(el, options.apple, signal);
  return { steps, stop: () => watching.abort() };
}
