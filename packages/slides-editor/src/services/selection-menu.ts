/**
 * The menu with Cut and Copy that Android shows by itself around selected
 * words. A page cannot tell where it is or close it, so its place is reckoned
 * from the words (`clearAndroidMenu` in `lib/floating.ts`), and letting go of
 * the words for a moment is what makes it leave.
 */

import type { Edges } from '../lib/floating.ts';
import { hasOpenOverlay } from '../lib/open-overlay.ts';
import { isCoarsePointer } from './pointer.ts';

/** Whether the system shows its own menu around selected words, over whatever is there. */
export function hasSelectionMenu(): boolean {
  const system = `${navigator.userAgent} ${navigator.platform}`;
  return isCoarsePointer() && ['Android', 'armv81'].some((name) => system.includes(name));
}

/** The editable text with the focus, in `doc` or in a page of ours inside it. */
function typingIn(doc: Document): { doc: Document; selection: Selection } | null {
  const focused = doc.activeElement;
  if (focused instanceof HTMLIFrameElement) return focused.contentDocument && typingIn(focused.contentDocument);
  const selection = doc.defaultView?.getSelection();
  return focused instanceof (doc.defaultView ?? window).HTMLElement && focused.isContentEditable && selection ? { doc, selection } : null;
}

/** Top and bottom of the selected words, in the px of `doc`; null for a caret. */
export function selectedWords(doc: Document): Edges | null {
  const typing = typingIn(doc);
  if (!typing || typing.selection.isCollapsed || !typing.selection.rangeCount) return null;
  let { top, bottom } = typing.selection.getRangeAt(0).getBoundingClientRect();
  for (let at = typing.doc; at !== doc; ) {
    const frame = at.defaultView?.frameElement;
    if (!(frame instanceof HTMLElement) || frame.offsetHeight === 0) return null;
    const box = frame.getBoundingClientRect();
    const scale = box.height / frame.offsetHeight;
    [top, bottom] = [box.top + top * scale, box.top + bottom * scale];
    at = frame.ownerDocument;
  }
  return { top, bottom };
}

const inTwoFrames = (run: () => void): void => void requestAnimationFrame(() => requestAnimationFrame(run));

/** Lets go of the selected words and takes them back. The page does not hear of it. */
function dismissSelectionMenu(doc: Document): void {
  const typing = typingIn(doc);
  if (!typing || typing.selection.isCollapsed) return;
  const { selection } = typing;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!anchorNode || !focusNode) return;
  const field = typing.doc.activeElement;
  const untouched = (): boolean =>
    typing.doc.activeElement === field && selection.isCollapsed && selection.anchorNode === anchorNode && selection.anchorOffset === anchorOffset;
  const hush = new AbortController();
  typing.doc.defaultView?.addEventListener('selectionchange', (event) => {
    if (untouched()) event.stopPropagation();
  }, { capture: true, signal: hush.signal });
  selection.collapse(anchorNode, anchorOffset);
  inTwoFrames(() => {
    hush.abort();
    if (untouched()) selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  });
}

/** Sends the system's menu away when a tap on `strip` opens a popup of ours, which it would cover. */
export function watchPopupTaps(strip: HTMLElement): () => void {
  const onClick = (event: MouseEvent): void => {
    if (event.detail === 0 || !(event.target instanceof Element) || !event.target.closest('[aria-haspopup]')) return;
    const doc = strip.ownerDocument;
    inTwoFrames(() => {
      if (hasOpenOverlay(doc)) dismissSelectionMenu(doc);
    });
  };
  strip.addEventListener('click', onClick);
  return () => strip.removeEventListener('click', onClick);
}

/** Whether the strip is being used: it has the focus, or one of the page's popups is open. */
export function stripInUse(strip: HTMLElement): boolean {
  return strip.contains(strip.ownerDocument.activeElement) || hasOpenOverlay(strip.ownerDocument);
}
