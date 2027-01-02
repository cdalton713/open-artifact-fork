/** The undo history of a deck, as far as a notice about its last step needs it. */
export interface StepHistory {
  /** Edits, undos and redos so far. */
  edits: number;
  undo: readonly unknown[];
}

/**
 * Calls `moved` once, when the step that is last now no longer is: another edit, an undo, or the step dropped.
 * Saving changes neither. Returns a function that stops watching.
 */
export function onHistoryMove(deck: { getState(): StepHistory; subscribe(listener: (state: StepHistory) => void): () => void }, moved: () => void): () => void {
  const { edits, undo } = deck.getState();
  const stop = deck.subscribe((state) => {
    if (state.edits === edits && state.undo.length === undo.length) return;
    stop();
    moved();
  });
  return stop;
}
