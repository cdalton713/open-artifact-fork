/** Splits the browser's own typing history into steps the person expects. */

export const TYPING_PAUSE_MS = 1200;

/** Whether this input starts a step: after a pause, and with the first words on an empty line. */
export function startsUndoStep(input: { type: string; inputType?: string; sinceLast: number | null; beforeBreak: boolean }): boolean {
  if (input.sinceLast !== null && input.sinceLast > TYPING_PAUSE_MS) return true;
  return input.beforeBreak && (input.type === 'compositionstart' || input.inputType === 'insertText');
}

function caretBeforeBreak(): boolean {
  const selection = document.getSelection();
  return selection?.anchorNode?.childNodes[selection.anchorOffset]?.nodeName === 'BR';
}

/** Ends the browser's current undo step. It does so by itself when the page changes outside the text. */
function endUndoStep(): void {
  const mark = document.createComment('');
  document.append(mark);
  mark.remove();
}

export function splitUndoGroups(el: HTMLElement, signal: AbortSignal): void {
  let last: number | null = null;
  const check = (event: Event): void => {
    const sinceLast = last === null ? null : event.timeStamp - last;
    last = event.timeStamp;
    const inputType = event instanceof InputEvent ? event.inputType : undefined;
    if (startsUndoStep({ type: event.type, inputType, sinceLast, beforeBreak: caretBeforeBreak() })) endUndoStep();
  };
  el.addEventListener('beforeinput', check, { capture: true, signal });
  el.addEventListener('compositionstart', check, { capture: true, signal });
}
