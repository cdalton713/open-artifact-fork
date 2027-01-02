/**
 * Highlighting and clearing the formatting of selected words, on the DOM of
 * the element being edited.
 */

import { FORMATTING_TAGS, highlightStyle, isHighlightColor, parseColor } from '../highlight.ts';

/** The styles "Clear formatting" takes off a piece of formatting it keeps. */
const CLEARED = ['color', 'font-size', 'font-family', 'font-weight', 'font-style', 'letter-spacing', 'text-transform', 'text-decoration'];
/** A wrapper carrying only these is formatting and nothing else, so clearing removes it. */
const LOOKS = new Set(['style', 'class', 'color', 'face', 'size']);
/** Text of zero-width characters only shows nothing. */
const UNSEEN = /^[\u200b-\u200d\u2060\ufeff]*$/;

/** What the selection says about highlighting. */
export interface Marked {
  /** `all` when every word of the element is selected; absent with no words selected. */
  selected?: 'some' | 'all';
  /** Every selected word is highlighted. */
  highlighted: boolean;
}

interface Piece {
  node: Text;
  from: number;
  to: number;
}

/** A text node whose words show and can be changed. */
function editable(node: Text): boolean {
  const parent = node.parentElement;
  if (!parent?.isContentEditable || parent.closest('svg') || UNSEEN.test(node.data)) return false;
  const range = node.ownerDocument.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect().width > 0;
}

function texts(root: HTMLElement): Text[] {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const out: Text[] = [];
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) if (editable(node)) out.push(node);
  return out;
}

/** The selected stretch of each text node. */
function piecesOf(nodes: readonly Text[], range: Range): Piece[] {
  return nodes.flatMap((node) => {
    if (!range.intersectsNode(node)) return [];
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : node.length;
    return from < to ? [{ node, from, to }] : [];
  });
}

/** The selection, when it holds words inside `root`. */
function selectedRange(root: HTMLElement): Range | null {
  const selection = getSelection();
  const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  return range && !range.collapsed && root.contains(range.commonAncestorContainer) ? range : null;
}

/** Whether an element paints a highlight behind its words. */
function highlights(element: Element): boolean {
  const style = getComputedStyle(element);
  if (isHighlightColor(style.backgroundColor)) return true;
  return FORMATTING_TAGS.has(element.localName) && style.display === 'inline' && (parseColor(style.backgroundColor)?.[3] ?? 0) !== 0;
}

function highlighted(node: Node, root: HTMLElement): boolean {
  for (let at = node.parentElement; at && at !== root; at = at.parentElement) if (highlights(at)) return true;
  return false;
}

export function markedState(root: HTMLElement): Marked {
  const range = selectedRange(root);
  if (!range) return { highlighted: false };
  const nodes = texts(root).filter((node) => node.data.trim() !== '');
  const pieces = piecesOf(nodes, range);
  if (!pieces.length) return { highlighted: false };
  const all = pieces.length === nodes.length && pieces.every((piece) => piece.node.data.slice(0, piece.from).trim() === '' && piece.node.data.slice(piece.to).trim() === '');
  return { selected: all ? 'all' : 'some', highlighted: pieces.every((piece) => highlighted(piece.node, root)) };
}

/** Splits text nodes at the ends of the selection; returns the selected text nodes. */
function cut(root: HTMLElement, range: Range): Text[] {
  return piecesOf(texts(root), range).map(({ node, from, to }) => {
    if (to < node.length) node.splitText(to);
    return from > 0 ? node.splitText(from) : node;
  });
}

/** Moves what `element` holds before `first` and after `last` into copies of it beside it. */
function isolate(element: Element, first: Text, last: Text): void {
  const range = element.ownerDocument.createRange();
  const move = (side: 'before' | 'after'): void => {
    const part = range.extractContents();
    if (!part.textContent && !part.querySelector('br, img, svg')) return;
    const copy = element.cloneNode(false) as Element;
    copy.append(part);
    element[side](copy);
  };
  if (element.contains(last)) {
    range.setStartAfter(last);
    range.setEnd(element, element.childNodes.length);
    move('after');
  }
  if (element.contains(first)) {
    range.setStart(element, 0);
    range.setEndBefore(first);
    move('before');
  }
}

const unwrap = (element: Element): void => element.replaceWith(...element.childNodes);

/** Takes a highlight's paint off an element, and the element with it when nothing else is left. */
function unpaint(element: HTMLElement): void {
  const parent = element.parentElement!;
  const { color } = element.style;
  if (color && (parseColor(getComputedStyle(element).color)?.[3] === 0 || getComputedStyle(element).color === getComputedStyle(parent).color)) element.style.removeProperty('color');
  for (const property of ['background', 'background-color', '-webkit-text-fill-color']) element.style.removeProperty(property);
  if (element.getAttribute('style') === '') element.removeAttribute('style');
  if (!element.attributes.length && (element.localName === 'span' || element.localName === 'mark')) unwrap(element);
  else if (highlights(element)) element.style.setProperty('background-color', 'transparent');
}

/** Removes highlighting (`highlight`), or all formatting (`clear`), from the selected text nodes. */
function strip(root: HTMLElement, nodes: readonly Text[], mode: 'highlight' | 'clear'): void {
  const depths = new Map<HTMLElement, number>();
  for (const node of nodes) {
    const chain: HTMLElement[] = [];
    for (let at = node.parentElement; at && at !== root; at = at.parentElement) chain.push(at);
    chain.reverse().forEach((element, depth) => depths.set(element, depth));
  }
  // Outermost first: a wrapper split in two carries its own wrappers with it.
  for (const [element] of [...depths].sort((a, b) => a[1] - b[1])) {
    const painted = highlights(element);
    if (mode === 'highlight' && !painted) continue;
    const formatting = FORMATTING_TAGS.has(element.localName);
    const wrapper = formatting && getComputedStyle(element).display === 'inline' && [...element.attributes].every((attribute) => LOOKS.has(attribute.name));
    if (mode === 'clear' && !wrapper && !painted) {
      if (formatting) {
        for (const property of CLEARED) element.style.removeProperty(property);
        if (element.getAttribute('style') === '') element.removeAttribute('style');
      }
      continue;
    }
    isolate(element, nodes[0]!, nodes[nodes.length - 1]!);
    if (mode === 'clear' && wrapper) unwrap(element);
    else unpaint(element);
  }
}

/** Puts a highlight around each selected text node that has none. */
function paint(root: HTMLElement, nodes: readonly Text[]): void {
  for (const node of nodes) {
    if (highlighted(node, root)) continue;
    const span = root.ownerDocument.createElement('span');
    for (const [property, value] of Object.entries(highlightStyle(getComputedStyle(node.parentElement!).color))) span.style.setProperty(property, value);
    node.replaceWith(span);
    span.append(node);
  }
}

/** Changes the selected words and keeps them selected. */
function change(root: HTMLElement, apply: (nodes: Text[]) => void): void {
  const range = selectedRange(root);
  if (!range) return;
  const nodes = cut(root, range);
  if (!nodes.length) return;
  apply(nodes);
  const last = nodes[nodes.length - 1]!;
  getSelection()?.setBaseAndExtent(nodes[0]!, 0, last, last.length);
}

/** Highlights the selected words; when all of them already are, takes the highlight off. */
export function toggleHighlight(root: HTMLElement): void {
  change(root, (nodes) => {
    if (nodes.every((node) => highlighted(node, root))) strip(root, nodes, 'highlight');
    else paint(root, nodes);
  });
}

/** Removes the formatting of the selected words; formatting around them stays. */
export function clearFormatting(root: HTMLElement): void {
  change(root, (nodes) => strip(root, nodes, 'clear'));
}
