/**
 * Typing that starts again after a pause, or on an empty line, becomes an
 * undo step of its own in the browser's text undo: a change to the document
 * outside the text (a comment node added and taken away at once) ends the
 * running step.
 */

/** A pause longer than this starts a new undo step. */
export const TYPING_PAUSE_MS = 1200;

/** A caret, as far as {@link startsEmptyLine} reads it. */
export interface CaretPlace {
  readonly anchorNode: { readonly childNodes: ArrayLike<{ readonly nodeName: string }> } | null;
  readonly anchorOffset: number;
}

/** Whether an event puts the first typed words on an empty line: one held open by the line break at the caret. */
export function startsEmptyLine(event: { readonly type: string; readonly inputType?: string }, caret: CaretPlace | null): boolean {
  const types = event.type === 'compositionstart' || (event.type === 'beforeinput' && event.inputType === 'insertText');
  return types && caret?.anchorNode?.childNodes[caret.anchorOffset]?.nodeName === 'BR';
}

/** Splits the browser's typing undo in `root` at pauses and at the start of an empty line; returns a function that stops. */
export function splitTypingAtPauses(root: HTMLElement): () => void {
  let last = Number.POSITIVE_INFINITY;
  const onStart = (event: Event): void => {
    const doc = root.ownerDocument;
    if (event.timeStamp - last > TYPING_PAUSE_MS || startsEmptyLine(event, doc.getSelection())) doc.appendChild(doc.createComment('')).remove();
    last = event.timeStamp;
  };
  root.addEventListener('beforeinput', onStart, true);
  root.addEventListener('compositionstart', onStart, true);
  return () => {
    root.removeEventListener('beforeinput', onStart, true);
    root.removeEventListener('compositionstart', onStart, true);
  };
}
