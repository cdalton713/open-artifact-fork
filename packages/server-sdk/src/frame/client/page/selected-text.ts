/**
 * Tells the shell where the text is that the person selected, so that it can offer to comment on it. Only what they
 * selected themselves, with a mouse or the keyboard: on a touch screen the system has a bar of its own there, and what
 * a script selects is the page's business.
 */

import { fromShell, post } from './frame.ts';
import { placeOfWords, wordsRange, type SelectedText } from './selection.ts';

const SETTLED_MS = 250;

/** Shift with a key that moves the caret, or Select all. */
function selects(ev: KeyboardEvent): boolean {
  if (ev.shiftKey) return ev.key.startsWith('Arrow') || ev.key.startsWith('Page') || ev.key === 'Home' || ev.key === 'End';
  return (ev.metaKey || ev.ctrlKey) && (ev.key.toLowerCase() === 'a' || ev.code === 'KeyA');
}

type Ends = [Node | null, number, Node | null, number];
const selectionEnds = (): Ends => {
  const { anchorNode = null, anchorOffset = 0, focusNode = null, focusOffset = 0 } = getSelection() ?? {};
  return [anchorNode, anchorOffset, focusNode, focusOffset];
};
const sameEnds = (a: Ends | null): boolean => a !== null && selectionEnds().every((end, i) => end === a[i]);

/** Tells the shell where the person's selection is (`__frame_selected`, null for none) for as long as it asks. */
export function offerSelectedText(typesIn: (el: Element) => boolean): void {
  let asked = false;
  let listening = false;
  let told = 'null';
  let settling: ReturnType<typeof setTimeout> | undefined;
  /** As the person last left the selection, and as it was when they began to change it. */
  let theirs: Ends | null = null;
  let before: Ends | null = null;
  let pressing = false;

  const tell = (place: SelectedText | null): void => {
    const now = JSON.stringify(place);
    if (!asked || now === told) return;
    told = now;
    post({ __frame_selected: place });
  };
  const look = (): void => {
    if (!asked || pressing || settling !== undefined) return;
    const range = sameEnds(theirs) && document.hasFocus() ? wordsRange(typesIn) : null;
    tell(range && placeOfWords(range));
  };
  const lookSoon = (): void => {
    tell(null);
    clearTimeout(settling);
    settling = setTimeout(() => {
      settling = undefined;
      look();
    }, SETTLED_MS);
  };
  const forget = (): void => {
    theirs = before = null;
    pressing = false;
    tell(null);
  };
  /** The press or the key is over: what is selected now is theirs, if it changed. */
  const finish = (): void => {
    if (before !== null && !sameEnds(before)) theirs = selectionEnds();
    before = null;
  };

  const listen = (): void => {
    const quietly = { capture: true, passive: true };
    addEventListener('pointerdown', (ev: PointerEvent) => {
      if (!ev.isTrusted || ev.button !== 0 || ev.pointerType === 'touch') return forget();
      pressing = true;
      before = selectionEnds();
      tell(null);
    }, quietly);
    addEventListener('pointerup', () => {
      finish();
      pressing = false;
      lookSoon();
    }, quietly);
    addEventListener('keydown', (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') forget();
      else if (ev.isTrusted && !pressing && selects(ev)) before ??= selectionEnds();
    }, quietly);
    addEventListener('keyup', () => {
      if (pressing) return;
      finish();
      requestAnimationFrame(look);
    }, quietly);
    for (const type of ['pointercancel', 'contextmenu', 'pagehide']) addEventListener(type, forget, quietly);
    for (const type of ['scroll', 'resize']) addEventListener(type, lookSoon, quietly);
    for (const type of ['blur', 'focus']) addEventListener(type, lookSoon);
    document.addEventListener('selectionchange', lookSoon);
    for (const type of ['transitionend', 'animationend']) addEventListener(type, look, quietly);
  };

  fromShell.set('__frame_selected_ask', (m) => {
    if (typeof m.__frame_selected_ask !== 'boolean') return;
    asked = m.__frame_selected_ask;
    told = 'null';
    forget();
    if (!asked || listening) return;
    listening = true;
    listen();
  });
}
