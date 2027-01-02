/** Typing "- ", "* " or "1. " at the start of a line makes it a list. */

import { selectSpan, spanIn } from './caret-offset.ts';
import { listStarted, type ListTag } from './hand-list.ts';
import { rememberLooks } from './keep-looks.ts';
import { caretLineStart } from './line-indent.ts';
import { deleteCommand } from './touch-apple.ts';
import { onWebKit } from './typed-steps.ts';

export interface ListStart {
  tag: ListTag;
  /** The characters that started it, up to the caret. */
  typed: Range;
  /** The line is an item of such a list already: only the characters go. */
  inList: boolean;
}

/** The list the person has just started at the caret, or null. */
export function listStartAt(el: HTMLElement, input: InputEvent): ListStart | null {
  const selection = document.getSelection();
  const caret = selection?.isCollapsed ? selection.focusNode : null;
  if (input.inputType !== 'insertText' || ![' ', '\u00a0'].includes(input.data ?? '') || !caret || !el.contains(caret)) return null;
  const start = caretLineStart(el, caret, selection!.focusOffset);
  if (!start) return null;
  const typed = document.createRange();
  typed.setStart(start.text, start.at);
  typed.setEnd(caret, selection!.focusOffset);
  const holder = caret.parentElement!;
  const list = holder.closest('ul,ol');
  const around = list && (el === list || el.contains(list)) ? (list.localName as ListTag) : null;
  const tag = listStarted(typed.toString(), around, holder.closest('h1,h2,h3') !== null);
  return tag && { tag, typed, inList: around !== null };
}

/** WebKit puts the list inside the paragraph, where HTML that is read again cannot have it: the paragraph is parted around it. */
function liftLists(el: HTMLElement): void {
  const paragraphs = [...el.querySelectorAll('p')].filter((paragraph) => paragraph.querySelector(':scope > ul, :scope > ol'));
  if (!paragraphs.length) return;
  const span = spanIn(el, document.getSelection()!);
  for (const paragraph of paragraphs) {
    const parts: Element[] = [];
    let words: Element | null = null;
    for (const child of [...paragraph.childNodes]) {
      if (child instanceof Element && child.matches('ul,ol')) {
        parts.push(child);
        words = null;
        continue;
      }
      if (!words) {
        words = paragraph.cloneNode() as Element;
        parts.push(words);
      }
      words.append(child);
    }
    paragraph.replaceWith(...parts.filter((part) => part.textContent || part.querySelector('br,li')));
  }
  selectSpan(el, span);
}

/** The browser made this list in two of its undo steps; `before` is known once they were undone. */
let made: { el: HTMLElement; after: string; before?: string } | null = null;

/** Makes the line a list through the browser. */
export function startList(el: HTMLElement, { tag, typed, inList }: ListStart): void {
  const selection = document.getSelection()!;
  const restoreLooks = rememberLooks(el);
  selection.removeAllRanges();
  selection.addRange(typed);
  if (onWebKit()) typed.deleteContents();
  else document.execCommand(deleteCommand(navigator));
  if (inList) {
    if (onWebKit()) el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    return;
  }
  document.execCommand('styleWithCSS', false, 'false');
  document.execCommand(tag === 'ol' ? 'insertOrderedList' : 'insertUnorderedList');
  restoreLooks();
  // WebKit leaves the caret after a list that has no words yet.
  const caret = selection.focusNode;
  if (caret && !(caret instanceof Element ? caret : caret.parentElement)?.closest('li')) {
    const item = [...el.querySelectorAll('li')].findLast((li) => !li.textContent && caret.compareDocumentPosition(li) & (Node.DOCUMENT_POSITION_PRECEDING | Node.DOCUMENT_POSITION_CONTAINED_BY));
    if (item) selection.collapse(item, 0);
  }
  if (onWebKit()) liftLists(el);
  made = { el, after: el.innerHTML };
}

/** Undoes or redoes, as one, a list that typing has just made. Returns false when that is not the last thing done. */
export function travelListStart(el: HTMLElement, kind: 'undo' | 'redo'): boolean {
  if (made?.el !== el || el.innerHTML !== (kind === 'undo' ? made.after : made.before)) return false;
  document.execCommand(kind);
  document.execCommand(kind);
  if (kind === 'undo') {
    document.getSelection()?.collapseToEnd();
    made.before = el.innerHTML;
  }
  return true;
}
