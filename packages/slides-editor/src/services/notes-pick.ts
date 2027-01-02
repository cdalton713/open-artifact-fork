/** The words picked in the notes under the stage, as the agent is told of them. */

import type { NotesState } from '@openartifactsai/slides-core';
import { notesPickOf, pickedNoteWords, type NotesPick } from '../lib/notes-field.ts';

/** Where the focus may go with the words still picked: asking the agent about them is one such place. */
const KEEPS_PICK = '[data-open-artifacts-notes], [data-note-format], [data-open-artifacts-ask]';
const keepsPick = (target: EventTarget | null): boolean => target instanceof Element && target.closest(KEEPS_PICK) !== null;

let kept: { slideId: string; pick: NotesPick } | null = null;
let watching: AbortController | null = null;

function drop(): void {
  kept = null;
  watching?.abort();
  watching = null;
}

/** Remembers what is picked, until a press or the focus goes elsewhere. */
export function keepNotesPick(slideId: string, state: NotesState): void {
  kept = { slideId, pick: notesPickOf(state) };
  if (watching) return;
  watching = new AbortController();
  for (const type of ['pointerdown', 'focusin'] as const) {
    document.addEventListener(type, ({ target }) => {
      if (!keepsPick(target)) drop();
    }, { capture: true, signal: watching.signal });
  }
}

/** The pick in a slide's notes, or null when the person is not in them. No words when none are picked, or the notes have changed since. */
export function notesPick(slideId: string | null, notes: string): { text: string; at: number } | null {
  return kept && kept.slideId === slideId && keepsPick(document.activeElement) ? pickedNoteWords(kept.pick, notes) : null;
}
