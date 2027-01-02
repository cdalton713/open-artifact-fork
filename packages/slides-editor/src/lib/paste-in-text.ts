import { isSafeHref, type Run, type TextBlock } from '@openartifactsai/slides-core';
import { keepSpaces, type CopiedWords } from './copy-words.ts';
import { outermostLink } from './editor-link.ts';
import { blocksOfLines, lineText, runsOfLines, type PasteLine } from './paste-lines.ts';
import { wordsOfPaste } from './paste-words.ts';
import { blocksToHtml, itemLevel, runsToHtml } from './richtext.ts';

/**
 * Pasting into a text while it is typed into. The browser inserts the words, so its undo takes the whole paste back.
 */

/** What can stand at the caret: list items of one list, blocks, or words with line breaks. */
export type PasteSpot = { kind: 'item'; tag: 'ul' | 'ol'; level: number; empty: boolean } | { kind: 'block' } | { kind: 'words' };

/** What goes in: markup, or only words. */
export type Insertion = { html: string } | { text: string };

const isMarked = (lines: readonly PasteLine[]): boolean => lines.some((line) => line.runs.some((run) => run.marks !== undefined));

/** Whether words copied out of a text have more to them than plain text says. */
const saysMore = ({ lines }: CopiedWords): boolean => isMarked(lines) || lines.some((line) => line.list !== undefined);

const itemsOf = (blocks: readonly TextBlock[]): { runs: Run[]; level: number }[] =>
  blocks.flatMap((block) => (block.kind === 'text' ? [{ runs: block.runs, level: 0 }] : block.items.map(({ runs, level = 0 }) => ({ runs, level }))));

const breaksInside = (lines: readonly PasteLine[]): boolean => lines.some((line) => lineText(line).includes('\n'));

/** How `lines` go in at `spot`; undefined when they are too long for it. */
export function insertionOf(lines: readonly PasteLine[], spot: PasteSpot, headings = false): Insertion | undefined {
  if (spot.kind === 'words') return { html: keepSpaces(runsToHtml(runsOfLines(lines))) };
  if (spot.kind === 'block') {
    if (lines.length === 1 && !lines[0]!.list) return { html: keepSpaces(runsToHtml(lines[0]!.runs)) };
    const blocks = blocksOfLines(lines, { headings });
    return blocks && { html: keepSpaces(blocksToHtml(blocks)) };
  }
  const blocks = blocksOfLines(lines.filter((line) => lineText(line) !== ''));
  if (!blocks) return undefined;
  const items = itemsOf(blocks);
  if (!spot.empty && !isMarked(lines) && !breaksInside(lines)) return { text: items.map(({ runs }) => runs.map((run) => run.text).join('')).join('\n') };
  if (items.length === 1) return { html: keepSpaces(runsToHtml(items[0]!.runs)) };
  const list: TextBlock = { kind: 'list', tag: spot.tag, style: {}, items: items.map(({ runs, level }) => ({ runs, level: spot.level + level })) };
  return { html: keepSpaces(blocksToHtml([list])) };
}

function spotAt(el: HTMLElement, node: Node): PasteSpot {
  const item = (node instanceof Element ? node : node.parentElement)?.closest('li');
  const list = item && el.contains(item) ? item.parentElement : el;
  if (list?.tagName === 'UL' || list?.tagName === 'OL') {
    return { kind: 'item', tag: list.tagName === 'OL' ? 'ol' : 'ul', level: item ? itemLevel(item) : 0, empty: !item?.textContent };
  }
  return { kind: el.classList.contains('open-artifacts-textbox') ? 'block' : 'words' };
}

/** A caret at the end of a link stands after it: what goes in there is not part of the link. */
function leaveLinkEnd(el: HTMLElement, selection: Selection): void {
  const caret = selection.getRangeAt(0);
  const link = caret.collapsed && outermostLink<Node>(caret.startContainer, el);
  if (!link || !link.parentNode) return;
  const rest = caret.cloneRange();
  rest.setEndAfter(link);
  if (rest.toString() === '') selection.collapse(link.parentNode, [...link.parentNode.childNodes].indexOf(link as ChildNode) + 1);
}

const itemAt = (node: Node): HTMLElement | null => (node instanceof Element ? node : node.parentElement)?.closest('li') ?? null;

/** The markup from one point of the selection's items to the edge of the item it is in. */
function markupBeside(selected: Range, item: HTMLElement, side: 'before' | 'after'): string {
  const part = document.createRange();
  part.selectNodeContents(item);
  if (side === 'before') part.setEnd(selected.startContainer, selected.startOffset);
  else part.setStart(selected.endContainer, selected.endOffset);
  const holder = document.createElement('div');
  holder.append(part.cloneContents());
  return holder.innerHTML;
}

/** Puts the caret `count` characters before the end of `item`. */
function caretFromEnd(selection: Selection, item: HTMLElement, count: number): void {
  const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
  let left = (item.textContent ?? '').length - count;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const { length } = node.textContent ?? '';
    if (left <= length) return selection.collapse(node, left);
    left -= length;
  }
}

/**
 * Firefox breaks lines inside a list item, where other browsers start an item for each. There the selected items are
 * replaced with those the lines make, all at once so that one undo takes them back.
 */
function pasteItems(selection: Selection, lines: readonly string[]): boolean {
  const selected = selection.getRangeAt(0);
  const [first, last] = [itemAt(selected.startContainer), itemAt(selected.endContainer)];
  const list = first?.parentElement;
  if (!first || !last || !list || last.parentElement !== list) return false;
  const after = markupBeside(selected, last, 'after');
  const words = lines.map((line) => (line ? keepSpaces(runsToHtml([{ text: line }])) : ''));
  words[0] = markupBeside(selected, first, 'before') + words[0];
  words.push(words.pop() + after);
  const items = words.map((inner) => {
    const item = first.cloneNode() as HTMLElement;
    item.innerHTML = inner || '<br>';
    return item.outerHTML;
  });
  const rest = document.createElement('div');
  rest.innerHTML = after;
  // The end of a list alone, or one whose items don't look alike, leaves an empty item when it is replaced.
  const all = [...list.children];
  const kept = last === all.at(-1) ? all.slice(0, all.indexOf(first)) : [];
  const count = all.length - (all.indexOf(last) - all.indexOf(first) + 1) + items.length;
  selected.setStartBefore(kept[0] ?? first);
  selected.setEndAfter(last);
  const markup = [...kept.map((item) => item.outerHTML), ...items].join('');
  if (!document.execCommand('insertHTML', false, `<ul>${markup}</ul>`)) return false;
  const end = selection.anchorNode && itemAt(selection.anchorNode);
  const left = end?.parentElement && end.parentElement.children.length > count ? end.nextElementSibling : null;
  if (end && left && !left.textContent) {
    selection.setBaseAndExtent(end, end.childNodes.length, left, 0);
    document.execCommand('delete');
  }
  if (end && rest.textContent) caretFromEnd(selection, end, rest.textContent.length);
  return true;
}

/** Whether more words follow the caret on its line. */
function wordsFollow(el: HTMLElement, caret: Range): boolean {
  const at = caret.endContainer instanceof Element ? caret.endContainer : caret.endContainer.parentElement;
  const line = at?.closest('li,p,h1,h2,h3');
  const rest = caret.cloneRange();
  rest.collapse(false);
  rest.setEndAfter((line && el.contains(line) ? line : el).lastChild ?? el);
  const walker = document.createTreeWalker(rest.cloneContents(), NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeName === 'BR') return false;
    if (node.nodeType === Node.TEXT_NODE && node.textContent) return !node.textContent.startsWith('\n');
  }
  return false;
}

export interface TextPaste {
  text: string;
  html: string;
  /** Only the words were asked for. */
  plain: boolean;
  /** Words copied out of a text of a deck, with all their marks. */
  copied?: CopiedWords;
}

/** Pastes at the caret of `el`, a text being edited. An address over selected words links them (`link`). */
export function pasteIntoText(el: HTMLElement, { text, html, plain, copied }: TextPaste, link: (href: string) => void): void {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !el.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
  if (!selection.isCollapsed && isSafeHref(text.trim())) {
    link(text.trim());
    return;
  }
  leaveLinkEnd(el, selection);
  const spot = spotAt(el, selection.getRangeAt(0).startContainer);
  const own = copied && saysMore(copied) ? copied.lines : undefined;
  const lines = plain ? undefined : copied ? own : wordsOfPaste(text, html, spot.kind === 'item');
  const made = lines && insertionOf(lines, spot, copied !== undefined);
  if (!made || 'text' in made || !document.execCommand('insertHTML', false, made.html)) {
    const words = made && 'text' in made ? made.text : text;
    const split = spot.kind === 'item' && navigator.userAgent.includes('Firefox/') ? words.split(/\r?\n/) : [];
    if (split.length < 2 || !pasteItems(selection, split)) document.execCommand('insertText', false, words);
  }
  if (!plain && copied?.closed && wordsFollow(el, selection.getRangeAt(0))) {
    document.execCommand(spot.kind === 'words' ? 'insertLineBreak' : 'insertParagraph');
  }
}
