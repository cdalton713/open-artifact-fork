/**
 * Links whose words are their own address. Typing in such words moves the
 * address with them, and typing after a link leaves it unless the words
 * still belong to it.
 */

import { linkAround } from './editor-link.ts';

const ADDRESS_MAX = 2048;
const EMAIL_READ_MAX = 320;

const LATIN_WORD = /[\p{Script=Latin}\d]/u;
const OPENER = /[\p{Ps}\p{Pi}<"]/u;
const TRAILER = /[\p{P}>\s]/u;
/** Sentence marks and brackets of Chinese and Japanese text: no address contains one. */
export const CJK_MARKS = '。、，．！？：；「」『』【】《》〈〉〔〕［］';
export const CLOSING_MARKS = '.,;:!?"\'”“’»›…،؛؟';
const END_MARKS = CLOSING_MARKS + CJK_MARKS;
const OPEN_BRACKETS = '([（';
export const CLOSE_BRACKETS = ')]）';

const isMail = (address: string): boolean => address.slice(0, 7).toLowerCase() === 'mailto:';

/** The email address some words come down to, without the brackets, quotes and marks around it. */
export function emailIn(words: string): string | null {
  const letters = [...words.slice(0, EMAIL_READ_MAX)];
  let at = 0;
  const take = (fits: (letter: string) => boolean): string => {
    const from = at;
    while (at < letters.length && fits(letters[at]!)) at++;
    return letters.slice(from, at).join('');
  };
  take((letter) => OPENER.test(letter));
  const name = take((letter) => LATIN_WORD.test(letter) || "_+.'’-".includes(letter));
  if (!name || ".'’-".includes(name[0]!) || letters[at++] !== '@') return null;
  const hostFrom = at;
  const labels = take((letter) => LATIN_WORD.test(letter) || '.-'.includes(letter)).split('.');
  const gap = labels.indexOf('');
  const host = (gap < 0 ? labels : labels.slice(0, gap)).join('.');
  if (!host.includes('.')) return null;
  at = hostFrom + [...host].length;
  take((letter) => TRAILER.test(letter));
  return at === letters.length ? `${name}@${host}`.replaceAll('’', "'") : null;
}

const countOf = (text: string, marks: string): number => [...text].filter((letter) => marks.includes(letter)).length;

/** The web address some words start with, when they are one word; the marks that close a sentence are not part of it. */
export function webAddressIn(words: string): string | null {
  const scheme = ['http://', 'https://'].find((start) => words.slice(0, start.length).toLowerCase() === start);
  if (!scheme || /\s/.test(words)) return null;
  let end = words.length;
  let unopened = countOf(words, CLOSE_BRACKETS) - countOf(words, OPEN_BRACKETS);
  for (; end > scheme.length; end--) {
    const last = words[end - 1]!;
    if (END_MARKS.includes(last)) continue;
    if (unopened <= 0 || !CLOSE_BRACKETS.includes(last)) break;
    unopened--;
  }
  const address = words.slice(0, end);
  if (address.length > ADDRESS_MAX || end === scheme.length || '/?#'.includes(address[scheme.length]!)) return null;
  return countOf(address, CJK_MARKS) ? null : address;
}

function hasDottedHost(address: string): boolean {
  const host = address.slice(address.indexOf('://') + 3).split(/[/?#]/)[0]!;
  const dot = host.indexOf('.');
  return dot > 0 && dot < host.length - 1 && host[dot + 1] !== '.';
}

/** Whether a link's words are the address it opens. */
export function showsOwnAddress(words: string, address: string): boolean {
  if (words === address) return true;
  return isMail(address) && emailIn(words)?.toLowerCase() === address.slice(7).split('?')[0]!.toLowerCase();
}

/**
 * The address of a link that showed its own, now that its words changed: the
 * one they say, or `first`, the one it had before this typing, when they say none.
 */
export function addressForWords(words: string, first: string, had: ReadonlySet<string>): string {
  if (isMail(first)) {
    const email = first.length + words.length <= ADDRESS_MAX ? emailIn(words) : null;
    if (!email) return first;
    const query = first.indexOf('?');
    return `mailto:${email}${query < 0 ? '' : first.slice(query)}`;
  }
  const web = webAddressIn(words);
  if (!web || (hasDottedHost(first) && !hasDottedHost(words))) return first;
  // Closing marks stay when the address had them before.
  return had.has(words) || first.endsWith(words.slice(web.length)) ? words : web;
}

/** Whether words typed right after a link are still its words. */
export function continuesLink(link: { address: string; words: string; goesOn: boolean; isWholeBox: boolean }): boolean {
  if (link.goesOn) return true;
  if (!link.isWholeBox || link.words === link.address) return false;
  return !(isMail(link.address) && /^\S+@\S+$/.test(link.words));
}

/** Whether a space typed in a link ends it: it shows its own address, unless its words are being replaced. */
export function spaceEndsLink(link: { address: string; words: string; replaced: boolean }): boolean {
  if (/^https?:\/\/\S/i.test(link.words) && !/\s/.test(link.words)) return true;
  return isMail(link.address) && (!link.replaced || /^\S+@\S+$/.test(link.words));
}

interface Followed {
  words: string;
  address: string;
  first: string;
  had: Set<string>;
}

const linksIn = (el: HTMLElement): HTMLAnchorElement[] => [...el.querySelectorAll('a')];
const addressOf = (link: HTMLAnchorElement): string => link.getAttribute('href') ?? '';

/** Follows the words of the links in `el` while it is typed in; `after` tells whether they are being typed further. */
function followLinks(el: HTMLElement): { before(): void; after(): boolean } {
  const followed = new WeakMap<HTMLAnchorElement, Followed>();
  let known: HTMLAnchorElement[] = [];
  let caret: readonly [Node | null | undefined, number | undefined] | null = null;
  const caretNow = (): readonly [Node | null | undefined, number | undefined] => {
    const selection = document.getSelection();
    return [selection?.anchorNode, selection?.anchorOffset];
  };
  const recall = (link: HTMLAnchorElement): Followed | undefined => {
    const entry = followed.get(link);
    return entry && entry.address === addressOf(link) && !link.querySelector('br') ? entry : undefined;
  };
  const note = (moved: boolean): void => {
    known = linksIn(el);
    for (const link of known) {
      const words = link.textContent ?? '';
      const address = addressOf(link);
      const entry = recall(link);
      if (!entry && !showsOwnAddress(words, address)) continue;
      const first = entry && !moved ? entry.first : address;
      followed.set(link, { words, address, first, had: new Set(entry?.had).add(address) });
    }
  };
  note(true);
  return {
    before() {
      const [node, offset] = caretNow();
      note(!document.getSelection()?.isCollapsed || node !== caret?.[0] || offset !== caret?.[1]);
    },
    after() {
      const links = linksIn(el);
      // A link that was split or drawn again is another link: it keeps the address it has.
      const redrawn = links.some((link) => !known.includes(link));
      let typedOn = false;
      for (const link of links) {
        const entry = recall(link);
        const words = link.textContent ?? '';
        if (entry?.words === words) continue;
        if (!entry || redrawn) {
          followed.delete(link);
          continue;
        }
        const address = addressForWords(words, entry.first, entry.had);
        if (address !== entry.address) link.setAttribute('href', address);
        followed.set(link, { ...entry, address });
        typedOn = true;
      }
      caret = caretNow();
      note(false);
      return typedOn;
    },
  };
}

const LINE = 'p,h1,h2,h3,li,td,th,div';

/** The link the caret stands at the end of, with what decides whether typing goes on in it. */
function linkBeforeCaret(el: HTMLElement): { link: HTMLAnchorElement; goesOn: boolean; isWholeBox: boolean } | null {
  const selection = document.getSelection();
  if (!selection?.isCollapsed || !selection.anchorNode || !el.contains(selection.anchorNode)) return null;
  let last: Node = selection.anchorNode.childNodes[selection.anchorOffset - 1] ?? selection.anchorNode;
  while (last.lastChild) last = last.lastChild;
  const link = last.parentElement?.closest('a');
  if (!link || !el.contains(link)) return null;
  const rest = document.createRange();
  rest.selectNode(link);
  if (link.contains(selection.anchorNode)) rest.setStart(selection.anchorNode, selection.anchorOffset);
  else rest.collapse(false);
  if (rest.toString()) return null;
  const same = linksIn(el).filter((other) => addressOf(other) === addressOf(link));
  const next = same[same.indexOf(link) + 1];
  let goesOn = false;
  if (next) {
    const between = document.createRange();
    between.setStartAfter(link);
    between.setEndBefore(next);
    goesOn = !between.toString() && !between.cloneContents().querySelector('br') && next.closest(LINE) === link.closest(LINE);
  }
  return { link, goesOn, isWholeBox: same.map((other) => other.textContent).join('') === el.textContent };
}

/** Firefox settles, as the caret comes to the end of a link, that typing leaves it. */
const settlesEarly = (): boolean => /Gecko\/\d/.test(navigator.userAgent);

/** Wires both rules to an edited element. */
export function watchLinks(el: HTMLElement, signal: AbortSignal): void {
  const follow = followLinks(el);
  // Set while the words of a link are typed or replaced, until the caret goes elsewhere.
  let [inLink, replaced, settled] = [false, false, false];
  let giveBack: (() => void) | null = null;
  let composing = false;
  const caretMoves = (): void => {
    inLink = replaced = settled = false;
  };
  /** Browsers type past the end of anything with an address: for this one input, or all of a composition, `link` has none. */
  const typeInside = (link: HTMLAnchorElement): void => {
    const address = addressOf(link);
    link.removeAttribute('href');
    if (!settled && settlesEarly()) document.getSelection()?.collapse(link, link.childNodes.length);
    settled = true;
    giveBack = () => {
      giveBack = null;
      link.setAttribute('href', address);
    };
    if (!composing) setTimeout(() => giveBack?.(), 0);
  };
  const typed = (): void => {
    giveBack?.();
    if (follow.after()) inLink = true;
  };
  const capture = { capture: true, signal };
  el.addEventListener('compositionstart', () => {
    composing = true;
  }, capture);
  el.addEventListener('compositionend', () => {
    composing = false;
    typed();
  }, capture);
  el.addEventListener('beforeinput', (event) => {
    if (composing && giveBack) return;
    giveBack?.();
    follow.before();
    const selection = document.getSelection();
    if (!selection?.rangeCount) return;
    const { startContainer, endContainer, collapsed } = selection.getRangeAt(0);
    if (!collapsed) inLink = replaced = Boolean(linkAround<Node>(endContainer, endContainer, el));
    else if (/^\s/.test(event.data ?? '')) {
      const link = linkAround<Node>(startContainer, startContainer, el);
      if (link instanceof HTMLAnchorElement && spaceEndsLink({ address: addressOf(link), words: link.textContent ?? '', replaced })) inLink = false;
    }
    if (!event.inputType.startsWith('insert') || !collapsed) return;
    const place = linkBeforeCaret(el);
    if (!place) return;
    const { link } = place;
    if (inLink || continuesLink({ ...place, address: addressOf(link), words: link.textContent ?? '' })) typeInside(link);
    else if (link.contains(selection.anchorNode)) {
      const outside = document.createRange();
      outside.setStartAfter(link);
      selection.collapse(outside.startContainer, outside.startOffset);
    }
  }, capture);
  for (const type of ['paste', 'cut'] as const) el.addEventListener(type, () => follow.before(), capture);
  el.addEventListener('input', () => {
    if (!composing || !giveBack) typed();
  }, capture);
  el.addEventListener('pointerdown', caretMoves, capture);
  el.addEventListener('keydown', (event) => {
    if (['Arrow', 'Home', 'End', 'Page', 'Enter'].some((key) => event.key.startsWith(key))) caretMoves();
    else if (['Backspace', 'Delete'].includes(event.key)) settled = false;
  }, capture);
}
