/** The undo steps of one visit to the speaker notes. */

import type { NotesState } from '@openartifactsai/slides-core';

const MAX_STEPS = 200;

const TYPING = new Set([
  'insertText',
  'insertParagraph',
  'insertLineBreak',
  'insertCompositionText',
  'insertFromComposition',
  'deleteCompositionText',
  'deleteByComposition',
  'deleteContentBackward',
  'deleteContentForward',
  'deleteWordBackward',
  'deleteWordForward',
]);

/** Typing and deleting letter by letter run on as one step; every other input is a step of its own. */
export function runsOn(inputType: string): boolean {
  return TYPING.has(inputType);
}

/** Steps of typing and of commands. Typing in one go is one step, until the caret is moved. */
export class NoteSteps {
  private undos: NotesState[] = [];
  private redos: NotesState[] = [];
  private typing = false;

  /** Keeps what the notes were before a change. */
  record(before: NotesState, typing: boolean): void {
    this.redos = [];
    if (!typing || !this.typing) {
      this.undos.push(before);
      if (this.undos.length > MAX_STEPS) this.undos.shift();
    }
    this.typing = typing;
  }

  /** The next typing starts a step. */
  pause(): void {
    this.typing = false;
  }

  /** What the notes go back or forward to, or null with nothing to undo or redo. */
  step(direction: 'undo' | 'redo', now: NotesState): NotesState | null {
    const [from, to] = direction === 'undo' ? [this.undos, this.redos] : [this.redos, this.undos];
    const state = from.pop();
    if (!state) return null;
    to.push(now);
    this.typing = false;
    return state;
  }

  clear(): void {
    this.undos = [];
    this.redos = [];
    this.typing = false;
  }
}
