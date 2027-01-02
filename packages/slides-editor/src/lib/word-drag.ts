/** Words dragged into a text being edited: its own move there with their marks, others come in as plain words. */

import { caretPointIn } from './caret-press.ts';
import { selectedWords } from './copy-words.ts';
import { pasteIntoText } from './paste-in-text.ts';

interface WordDragOptions {
  apple: boolean;
  link: (href: string) => void;
  signal: AbortSignal;
}

/** Whether a drop leaves the dragged words where they were too. */
export function dropCopies(event: Pick<DragEvent, 'altKey' | 'ctrlKey' | 'dataTransfer'>, apple: boolean): boolean {
  return apple ? event.altKey || event.dataTransfer?.effectAllowed === 'copy' : event.ctrlKey;
}

export function watchWordDrag(el: HTMLElement, { apple, link, signal }: WordDragOptions): void {
  const doc = el.ownerDocument;
  let started = false;
  el.addEventListener('dragstart', () => { started = true; }, { signal });
  doc.addEventListener('dragend', () => { started = false; }, { capture: true, signal });

  el.addEventListener('drop', (event) => {
    const data = event.dataTransfer;
    const selection = doc.getSelection();
    // Files are the stage's.
    if (!data || !selection || data.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    const dragged = started && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    started = false;
    const caret = caretPointIn(el, event.clientX, event.clientY);
    if (!caret) return;

    if (!dragged || !el.contains(dragged.commonAncestorContainer)) {
      const text = data.getData('text/plain');
      if (text === '') return;
      el.focus({ preventScroll: true });
      selection.collapse(caret.node, caret.offset);
      pasteIntoText(el, { text, html: '', plain: true }, link);
      return;
    }

    if (dragged.collapsed || dragged.isPointInRange(caret.node, caret.offset)) return;
    const text = dragged.toString();
    const copied = selectedWords(el, dragged);
    // A range, not the place itself: it stays right when the words before it go.
    const target = doc.createRange();
    target.setStart(caret.node, caret.offset);
    if (!dropCopies(event, apple)) doc.execCommand('delete');
    selection.collapse(target.startContainer, target.startOffset);
    pasteIntoText(el, { text, html: '', plain: false, copied }, link);
  }, { signal });
}
