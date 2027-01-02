/** A web address that was typed, or pasted by itself, becomes a link once a space or Enter follows it. */

import { placeOf, positionAt } from './caret-offset.ts';
import { CJK_MARKS, CLOSE_BRACKETS, CLOSING_MARKS, webAddressIn } from './typed-links.ts';

const OPENS_BEFORE = '(["\'«';
/** Text in scripts after the Latin ones runs on without spaces: an address may start right behind it. */
const LAST_LATIN = 0x24f;

const mayPrecede = (letter: string): boolean => letter === '' || OPENS_BEFORE.includes(letter) || letter.charCodeAt(0) > LAST_LATIN;

/** The web address that `text` ends with, up to the marks that close a sentence, and where it starts. */
export function addressAtEnd(text: string): { start: number; address: string } | null {
  const word = text.slice(text.search(/\S*$/));
  for (const { index } of word.matchAll(/https?:\/\/(?=[^/?#])/gi)) {
    const before = word.slice(0, index);
    if (!mayPrecede(before.slice(-1))) continue;
    const address = webAddressIn(word.slice(index));
    if (!address) return null;
    // Behind a letter, an address with letters of such scripts may be an address and the words that go on after it.
    if (/[\p{L}\p{N}（]$/u.test(before) && /[^\x00-\x7f]/.test(address)) return null;
    return { start: text.length - word.length + index, address };
  }
  return null;
}

/** Whether the word before `rest` is over there: only closing marks may stand between it and a space. */
export function endsWord(rest: string): boolean {
  if (rest && CJK_MARKS.includes(rest[0]!)) return true;
  let at = 0;
  while (at < rest.length && (CLOSING_MARKS + CLOSE_BRACKETS).includes(rest[at]!)) at++;
  return at === rest.length || /\s/.test(rest[at]!);
}

export function linkTypedAddresses(el: HTMLElement, onLink: () => void, signal: AbortSignal): void {
  let typing = false;
  /** The last link made here, and how many characters past it the caret was. */
  let made: { address: string; past: number } | null = null;

  const caretPast = (link: Element | null, end: number, past: number): void => {
    const spot = past > 0 ? positionAt<Node>(el, end + past) : null;
    if (spot) document.getSelection()?.collapse(spot.node, spot.offset);
    else if (link?.parentNode) document.getSelection()?.collapse(link.parentNode, Array.prototype.indexOf.call(link.parentNode.childNodes, link) + 1);
  };

  /** Links the address that ends `spaces` characters before the caret. */
  const linkBehind = (spaces: number): void => {
    const selection = document.getSelection();
    const node = selection?.anchorNode;
    if (signal.aborted || !selection?.isCollapsed || !(node instanceof Text) || !el.contains(node) || node.parentElement?.closest('a,code')) return;
    const caret = selection.anchorOffset;
    const end = caret - spaces;
    if (end <= 0 || node.data.slice(end, caret).trim() || !endsWord(node.data.slice(end))) return;
    const found = addressAtEnd(node.data.slice(0, end));
    const place = found && placeOf(el, node, found.start + found.address.length);
    if (!found || place === null) return;
    const past = end + spaces - found.start - found.address.length;
    made = { address: found.address, past };
    selection.setBaseAndExtent(node, found.start, node, found.start + found.address.length);
    if (document.execCommand('createLink', false, found.address)) onLink();
    const links = [...el.querySelectorAll('a')];
    caretPast(links.find((link) => placeOf(el, link, link.childNodes.length) === place) ?? null, place, past);
  };

  const options = { capture: true, signal };
  el.addEventListener('input', (event) => {
    if (!(event instanceof InputEvent)) return;
    const { inputType } = event;
    if (typing && inputType === 'insertText' && !event.isComposing && [' ', '\u00a0', '\u3000'].includes(event.data ?? '')) setTimeout(() => linkBehind(1), 0);
    typing = inputType === 'insertText' || inputType === 'insertCompositionText';
    // The browser leaves the address selected when it takes the link back or makes it again.
    const selection = document.getSelection();
    if (!inputType.startsWith('history') || !made || !selection?.rangeCount || selection.toString() !== made.address) return;
    const { endContainer, endOffset, commonAncestorContainer: around } = selection.getRangeAt(0);
    const end = placeOf(el, endContainer, endOffset);
    const link = (around instanceof Element ? around : around.parentElement)?.closest('a') ?? null;
    if (end === null) return;
    if (made.past === 0 && !link) selection.collapseToEnd();
    else caretPast(link, end, made.past);
  }, options);
  el.addEventListener('keydown', (event) => {
    if (['Arrow', 'Home', 'End', 'Page'].some((key) => event.key.startsWith(key))) typing = false;
    const plainEnter = event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey;
    if (plainEnter && typing && !event.isComposing && event.keyCode !== 229) linkBehind(0);
  }, options);
  el.addEventListener('pointerdown', () => {
    typing = false;
  }, options);
  el.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (document.getSelection()?.isCollapsed && addressAtEnd(text.trim())?.start === 0) setTimeout(() => linkBehind(text.length - text.trimEnd().length), 0);
  }, options);
}
