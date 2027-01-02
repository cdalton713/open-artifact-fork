/**
 * Rich text between the model and a contentEditable element: runs are
 * written as the subset's inline tags, and whatever the browser produced
 * while typing (b/strong, i/em, u, font/span colors, links, line breaks,
 * stray divs) is read back into normalized runs and blocks.
 */

import {
  cleanMarks,
  cleanWordsLook,
  countMarks,
  defaultMarker,
  isSafeHref,
  itemKind,
  levelStyle,
  lineSpaceAbove,
  linkedHtml,
  LIMITS,
  LIST_LEVELS,
  normalizeRuns,
  parseColor,
  plainSpaces,
  runsLength,
  sliceRuns,
  withItems,
  WORDS_LOOK_PROPERTIES,
  formatStyle,
  type ListItem,
  type ListNode,
  type Marks,
  type Run,
  type TextBlock,
  type TextNode,
  type WordsLook,
  type WordsLookProperty,
} from '@openartifactsai/slides-core';
import { TAB_ATTR } from '../render/tab-stops.ts';
import { cssText, listItemStyle, markerFontStyle } from './text-lines.ts';
import { lineOrigins } from './carry-lines.ts';
import { scriptOf, scriptStyle, type Script } from './script-text.ts';

const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A tab in the editable text. */
export const TAB_HTML = `<span ${TAB_ATTR}>\t</span>`;

/** HTML of runs (marks nested href › color › b › i › u, `\n` as `<br>`). */
export function runsToHtml(runs: readonly Run[]): string {
  let html = linkedHtml(runs, (run) => {
    const m = run.marks;
    if (m?.math) {
      const style = m.color ? ` style="color:${escape(m.color)}"` : '';
      return `<span data-words="math"${style}>${escape(run.text)}</span>`;
    }
    let inner = escape(run.text).replace(/\n/g, '<br>').replace(/\t/g, TAB_HTML);
    if (m?.sup) inner = `<sup>${inner}</sup>`;
    else if (m?.sub) inner = `<sub>${inner}</sub>`;
    if (m?.u) inner = `<u>${inner}</u>`;
    if (m?.i) inner = `<i>${inner}</i>`;
    if (m?.b) inner = `<b>${inner}</b>`;
    if (m?.look) inner = wordsSpan(m.look, inner, scriptOf(m));
    const span = [m?.color ? `color:${escape(m.color)}` : '', m?.regular && !m.b ? 'font-weight:400' : ''].filter(Boolean);
    if (span.length) inner = `<span style="${span.join(';')}">${inner}</span>`;
    return inner;
  });
  // A trailing break needs a second one to show the empty line.
  if (runs.length && runs[runs.length - 1]!.text.endsWith('\n')) html += '<br>';
  return html || '<br>';
}

/** `<span data-words>` around `inner`: the look is shown by its style and kept whole in the attribute. */
function wordsSpan(look: WordsLook, inner: string, script: Script | null): string {
  let style = WORDS_LOOK_PROPERTIES.filter((property) => look[property]).map((property) => `${property}:${look[property]}`).join(';');
  if (script && look['font-size']) style += `;line-height:0;--open-artifacts-script-rise:${scriptStyle(script, look['font-size']).verticalAlign}`;
  return `<span data-words="${escape(JSON.stringify(look))}" style="${escape(style)}">${inner}</span>`;
}

/** The look a `<span data-words>` in the editable text gives its words. */
function wordsLookOf(el: HTMLElement): WordsLook | undefined {
  const kept = el.getAttribute('data-words');
  if (kept) {
    try {
      const look = cleanWordsLook(JSON.parse(kept) as WordsLook);
      if (look) return look;
    } catch {
      // Fall back to the style.
    }
  }
  const look: WordsLook = {};
  for (const property of WORDS_LOOK_PROPERTIES) {
    const value = el.style.getPropertyValue(property).trim();
    if (value) look[property] = value;
  }
  return cleanWordsLook(look);
}

/** HTML of the items of a list. */
export function itemsToHtml(list: ListNode): string {
  // Nested items are typed into flat, each with its level and kind (Tab / Shift+Tab move it).
  const attrs = typedItemAttributes(list, list.items);
  return list.items.map((item, i) => {
    const { value, style, font } = attrs[i]!;
    const index = value == null ? '' : ` value="${value}"`;
    const indent = item.level ? ` data-level="${item.level}" ${KIND_ATTR}="${itemKind(list, item)}"` : '';
    return `<li${indent}${index}${font ? ` ${MARKER_FONT_ATTR}` : ''}${style ? ` style="${escape(style)}"` : ''}>${runsToHtml(item.runs)}</li>`;
  }).join('') || '<li><br></li>';
}

/** On a nested item being typed into: `ul` or `ol`. */
const KIND_ATTR = 'data-kind';
const MARKER_FONT_ATTR = 'data-open-artifacts-marker-font';

export type TypedItem = Pick<ListItem, 'level' | 'tag'>;

function typedItemAttributes(list: ListNode, items: readonly TypedItem[], marks?: readonly OwnItem[]) {
  const counters: number[] = [];
  const kinds: Array<ListNode['tag']> = [];
  const start = list.start ?? (list.reversed ? items.filter(item => !item.level).length : 1);
  const mixed = items.some(item => item.level);
  const own = !marks && items.length === list.items.length ? list : undefined;
  return items.map((item, i) => {
    const level = item.level ?? 0;
    const kind = itemKind(list, item);
    const ordered = kind === 'ol';
    const look = own?.lineLooks?.[i] ?? undefined;
    if (kinds[level] !== kind) counters.length = Math.min(counters.length, level);
    const begun = marks ? marks[i]!.start : look?.start;
    const number = begun ?? counters[level] ?? (level ? 1 : start);
    kinds[level] = kind;
    counters.length = level + 1;
    counters[level] = number + (!level && list.reversed ? -1 : 1);
    const value = ordered && (mixed || own?.lineLooks || begun !== undefined) ? number : null;
    const gap = list.levelMargins?.[level];
    const color = list.markerColors?.[level];
    const css: string[] = [];
    if (level) css.push(`--open-artifacts-level:${level}`, formatStyle({ 'list-style-type': defaultMarker(kind, level), ...levelStyle(list, level, kind) }));
    if (color) css.push(`--open-artifacts-marker:${color}`);
    if (gap) css.push(`--open-artifacts-item-top:${gap.top}px;--open-artifacts-item-bottom:${gap.bottom}px`);
    const ownFont = marks ? marks[i]!.font : look?.font;
    const font = ownFont ? undefined : list.markerFonts?.[level];
    if (font) css.push(cssText(markerFontStyle(font)));
    const line = marks ? marks[i]!.style : cssText(listItemStyle(look, lineSpaceAbove(own?.lineSpaces, i)));
    if (line) css.push(line);
    return { value, style: css.join(';'), font: Boolean(ownFont || font) };
  });
}

/** What an item says for itself, over what its list gives it. */
export interface OwnItem {
  style: string;
  start?: number;
  /** The marker is set in a font of its own. */
  font?: boolean;
}

export function refreshListItems(element: HTMLElement, list: ListNode, own?: (item: HTMLLIElement, index: number) => OwnItem): void {
  const lines = [...element.children].filter((el): el is HTMLLIElement => el.tagName === 'LI');
  const items = lines.map(typedItem);
  const marks = own && lines.map(own);
  const attrs = typedItemAttributes(list, items, marks);
  lines.forEach((line, index) => {
    const { style, value, font } = attrs[index]!;
    if (style !== (line.getAttribute('style') ?? '')) {
      if (style) line.setAttribute('style', style);
      else line.removeAttribute('style');
    }
    line.toggleAttribute(MARKER_FONT_ATTR, font);
    if (value === null) line.removeAttribute('value');
    else if (line.value !== value || !line.hasAttribute('value')) line.value = value;
  });
}

/** The level and kind an item element carries. */
export function typedItem(li: Element): TypedItem {
  const level = itemLevel(li);
  const kind = li.getAttribute(KIND_ATTR);
  return level ? { level, ...(kind === 'ul' || kind === 'ol' ? { tag: kind } : {}) } : {};
}

/** The nesting level an item element carries (0–8). */
export function itemLevel(li: Element): number {
  const level = Number(li.getAttribute('data-level') ?? '0');
  return Number.isInteger(level) ? Math.max(0, Math.min(LIST_LEVELS - 1, level)) : 0;
}

/** The branch following the last selected parent travels with it. No level ever clips independently. */
export function shiftedList(levels: number[], first: number, last: number, by: 1 | -1, styled: boolean): number[] {
  const base = levels[last];
  if (first < 0 || base === undefined || first > last) return levels;
  if (styled && by === 1 && (first === 0 || levels[first - 1]! < levels[first]!)) return levels;
  while (last + 1 < levels.length && levels[last + 1]! > base) last++;
  const moved = levels.map((level, index) => index >= first && index <= last ? level + by : level);
  return moved.some(level => level < 0 || level >= LIST_LEVELS) ? levels : moved;
}

function beforeContent(item: HTMLElement, node: Node, at: number): boolean {
  if (!item.contains(node)) return false;
  const range = document.createRange();
  range.selectNodeContents(item);
  range.setEnd(node, at);
  return !range.toString().replace(/\u200b/g, '') && !range.cloneContents().querySelector('br');
}

/** True when the caret is at the very start of a list item. */
export function caretStartsItem(root: HTMLElement): boolean {
  const selection = window.getSelection();
  const node = selection?.isCollapsed ? selection.anchorNode : null;
  const item = (node instanceof Element ? node : node?.parentElement)?.closest('li');
  return !!item && !!node && root.contains(item) && beforeContent(item, node, selection!.anchorOffset);
}

export function startsNestedItem(list: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection?.isCollapsed || !selection.anchorNode) return false;
  const item = selection.anchorNode.parentElement?.closest('li') ?? (selection.anchorNode instanceof HTMLLIElement ? selection.anchorNode : null);
  return !!item && list.contains(item) && itemLevel(item) > 0 && beforeContent(item, selection.anchorNode, selection.anchorOffset);
}

/** The editor keeps its items flat so a move keeps the caret and selection intact. An item keeps its kind as it moves. */
export function indentItems(list: HTMLElement, by: 1 | -1, styled = false): boolean {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return false;
  const range = selection.getRangeAt(0);
  const items = Array.from(list.children).filter((item): item is HTMLLIElement => item instanceof HTMLLIElement);
  const hits = items.filter(item => range.intersectsNode(item) && (range.collapsed || !beforeContent(item, range.endContainer, range.endOffset)));
  if (!hits.length) return false;
  const levels = items.map(itemLevel);
  const moved = shiftedList(levels, items.indexOf(hits[0]!), items.indexOf(hits.at(-1)!), by, styled);
  if (moved === levels) return false;
  const kind = list.tagName === 'OL' ? 'ol' : 'ul';
  setListItems(list, items.map((item, i) => ({ ...(levels[i] ? typedItem(item) : { tag: kind }), level: moved[i] })));
  return true;
}

export function setListItems(list: HTMLElement, items: readonly TypedItem[]): void {
  Array.from(list.children).forEach((item, i) => {
    const { level, tag } = items[i] ?? {};
    if (level) item.setAttribute('data-level', String(level));
    else item.removeAttribute('data-level');
    if (level && tag) item.setAttribute(KIND_ATTR, tag);
    else item.removeAttribute(KIND_ATTR);
  });
}

function blockStyle(block: TextBlock): string {
  const style = formatStyle(block.style);
  return style ? ` style="${escape(style)}"` : '';
}

/** HTML of a text box's blocks. */
export function blocksToHtml(blocks: readonly TextBlock[]): string {
  if (blocks.length === 0) return '<p><br></p>';
  return blocks
    .map((block) => (block.kind === 'text' ? `<${block.tag}${blockStyle(block)}>${runsToHtml(block.runs)}</${block.tag}>` : `<${block.tag} style="${escape(formatStyle(block.style))}"${block.reversed ? ' reversed' : ''}${block.start !== undefined ? ` start="${block.start}"` : ''}>${itemsToHtml(block)}</${block.tag}>`))
    .join('');
}

const BLOCK_TAGS = new Set(['DIV', 'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'UL', 'OL', 'BLOCKQUOTE', 'PRE']);

/** The marks an element adds. */
function marksOf(el: HTMLElement, marks: Marks): Marks {
  const next: Marks = { ...marks };
  if (el.tagName === 'SPAN' && el.hasAttribute('data-words')) {
    if (el.getAttribute('data-words') === 'math') {
      next.math = true;
      const color = el.style.color ? parseColor(el.style.color) : undefined;
      if (color) next.color = color;
      return next;
    }
    const look = wordsLookOf(el);
    if (look) next.look = { ...next.look, ...look };
    const color = el.style.color ? parseColor(el.style.color) : undefined;
    if (color) next.color = color;
    if (/underline/.test(el.style.textDecorationLine || '')) next.u = true;
    return next;
  }
  switch (el.tagName) {
    case 'SUP':
      next.sup = true;
      delete next.sub;
      break;
    case 'SUB':
      next.sub = true;
      delete next.sup;
      break;
    case 'S':
    case 'STRIKE':
    case 'DEL':
      next.look = { ...next.look, 'text-decoration-line': 'line-through' };
      break;
    case 'B':
    case 'STRONG':
      next.b = true;
      delete next.regular;
      if (next.look) next.look = withoutLook(next.look, 'font-weight');
      break;
    case 'I':
    case 'EM':
      next.i = true;
      if (next.look) next.look = withoutLook(next.look, 'font-style');
      break;
    case 'U':
      next.u = true;
      break;
    case 'A': {
      const href = el.getAttribute('href') ?? '';
      if (isSafeHref(href)) next.href = href.trim();
      if (el.style.textDecorationLine === 'none') next.plainLink = true;
      else delete next.plainLink;
      break;
    }
    case 'FONT': {
      const color = parseColor(el.getAttribute('color') ?? '');
      if (color) next.color = color;
      break;
    }
  }
  const style = el.style;
  if (style) {
    if (style.color) {
      const color = parseColor(style.color);
      if (color) next.color = color;
    }
    const weight = style.fontWeight === 'bold' ? 700 : style.fontWeight === 'normal' ? 400 : Number(style.fontWeight);
    if (weight) {
      delete next.b;
      delete next.regular;
      if (next.look) next.look = withoutLook(next.look, 'font-weight');
      if (weight === 700) next.b = true;
      else if (weight === 400) next.regular = true;
      else next.look = { ...next.look, 'font-weight': String(weight) };
    }
    if (style.fontStyle === 'italic') next.i = true;
    else if (style.fontStyle === 'normal') delete next.i;
    const decoration = style.textDecoration || style.textDecorationLine || '';
    if (/underline/.test(decoration)) next.u = true;
    if (/line-through/.test(decoration)) next.look = { ...next.look, 'text-decoration-line': 'line-through' };
    if (style.backgroundColor && style.backgroundColor !== 'transparent' && style.backgroundColor !== 'rgba(0, 0, 0, 0)') {
      const bg = parseColor(style.backgroundColor);
      if (bg) next.look = { ...next.look, background: bg };
    }
  }
  return next;
}

/** A look without one property, or `undefined` when nothing is left. */
function withoutLook(look: WordsLook, property: WordsLookProperty): WordsLook | undefined {
  const rest = { ...look };
  delete rest[property];
  return cleanWordsLook(rest);
}

/** A line break within a link is part of it: its address changes on both lines. */
export function linkedBreaks(runs: readonly Run[]): Run[] {
  const linked = runs.map((run, i) => {
    const href = runs[i - 1]?.marks?.href;
    return href && !/[^\n]/.test(run.text) && !run.marks?.href && runs[i + 1]?.marks?.href === href ? { ...run, marks: { ...run.marks, href } } : run;
  });
  return normalizeRuns(linked);
}

/** Reads the runs of an element; nested blocks become line breaks. A tab is text only where the element has stops for it. */
export function readRuns(root: Node, tabbed = false): Run[] {
  const runs: Run[] = [];
  let begun = false;
  let open = false;
  const openLine = (): void => {
    if (begun && !open) runs.push({ text: '\n' });
    begun = open = true;
  };
  const push = (text: string, marks: Marks): void => {
    if (!text) return;
    openLine();
    runs.push({ text, ...(cleanMarks(marks) ? { marks: cleanMarks(marks)! } : {}) });
  };
  const walk = (node: Node, marks: Marks): void => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        push((child.textContent ?? '').replace(/\u200b/g, '').replace(/\u2028|\u2029/g, '\n').replace(tabbed ? /[\r\f]/g : /[\t\r\f]/g, ' '), marks);
        return;
      }
      if (!(child instanceof HTMLElement)) return;
      if (child.tagName === 'BR') {
        // A break ends its line; one that ends the line of a block, or the text, starts none after it.
        openLine();
        open = false;
        return;
      }
      if (BLOCK_TAGS.has(child.tagName)) {
        open = false;
        walk(child, marksOf(child, marks));
        open = false;
        return;
      }
      walk(child, marksOf(child, marks));
    });
  };
  walk(root, {});
  let out = linkedBreaks(normalizeRuns(runs));
  // Drop the line breaks that only separated blocks at the edges.
  while (out.length && out[0]!.text.startsWith('\n')) out = normalizeRuns([{ ...out[0]!, text: out[0]!.text.slice(1) }, ...out.slice(1)]);
  while (out.length && out[out.length - 1]!.text.endsWith('\n')) {
    const last = out[out.length - 1]!;
    out = normalizeRuns([...out.slice(0, -1), { ...last, text: last.text.slice(0, -1) }]);
  }
  return clampRuns(plainSpaces(out));
}

/** Keeps runs within the per-element limits (characters and marks). */
export function clampRuns(runs: Run[]): Run[] {
  let out = runs;
  if (runsLength(out) > LIMITS.textChars) out = sliceRuns(out, 0, LIMITS.textChars);
  while (countMarks(out) > LIMITS.inlineMarks && out.some((r) => r.marks)) {
    // Drop marks from the last marked run until the count fits.
    const i = out.map((r) => Boolean(r.marks)).lastIndexOf(true);
    out = normalizeRuns(out.map((r, j) => (j === i ? { text: r.text } : r)));
  }
  return out;
}

/** Reads list items from a `<ul>` / `<ol>` element. */
export function readItems(el: HTMLElement, tabbed = false): ListNode['items'] {
  const items = [...el.children].filter((c) => c.tagName === 'LI').map((li) => ({ runs: readRuns(li, tabbed), ...typedItem(li) }));
  return items.length ? items : [{ runs: readRuns(el, tabbed) }];
}

const wordsOf = (block: TextBlock): string => (block.kind === 'text' ? [block] : block.items).map(({ runs }) => runs.map((run) => run.text).join('')).join('\n');

/** Reads a text box's blocks from its element. */
export function readBlocks(el: HTMLElement, previous: readonly TextBlock[], tabbed = false): TextBlock[] {
  const blocks: TextBlock[] = [];
  let loose: Node[] = [];
  const flushLoose = (tag: TextNode['tag'] = 'p'): void => {
    if (loose.length === 0) return;
    const holder = document.createElement('p');
    for (const node of loose) holder.appendChild(node.cloneNode(true));
    const runs = readRuns(holder, tabbed);
    if (runs.length || (blocks.length === 0 && tag === 'p')) blocks.push({ kind: 'text', tag, style: {}, runs });
    loose = [];
  };
  const readList = (list: HTMLElement): void => {
    blocks.push({ kind: 'list', tag: list.tagName === 'UL' ? 'ul' : 'ol', style: {}, items: readItems(list, tabbed), ...listCount(list) });
  };
  el.childNodes.forEach((child) => {
    if (child instanceof HTMLElement && (child.tagName === 'UL' || child.tagName === 'OL')) {
      flushLoose();
      readList(child);
      return;
    }
    if (child instanceof HTMLElement && BLOCK_TAGS.has(child.tagName)) {
      flushLoose();
      const tag = /^H[1-3]$/.test(child.tagName) ? (child.tagName.toLowerCase() as TextNode['tag']) : 'p';
      if (!child.querySelector(':scope > ul, :scope > ol')) {
        blocks.push({ kind: 'text', tag, style: {}, runs: readRuns(child, tabbed) });
        return;
      }
      // The browser puts the list it makes of a line inside the paragraph.
      child.childNodes.forEach((part) => {
        if (part instanceof HTMLElement && (part.tagName === 'UL' || part.tagName === 'OL')) {
          flushLoose(tag);
          readList(part);
        } else loose.push(part);
      });
      flushLoose(tag);
      return;
    }
    loose.push(child);
  });
  flushLoose();
  // Keep the style of the blocks that were there, and a list's markers while its kind stays; a new one goes on like the one above.
  const origins = lineOrigins(previous.map(wordsOf), blocks.map(wordsOf));
  return blocks.map((block, i) => {
    const from = origins[i] ?? origins.slice(0, i).findLast((at) => at !== undefined);
    const before = from === undefined ? undefined : previous[from];
    if (block.kind === 'list') {
      if (before?.kind === 'list' && before.tag === block.tag) return withItems(before, block.items);
      return { ...withItems(block, block.items), style: before?.style ?? {} };
    }
    if (before?.kind !== 'text') return block;
    return { ...block, style: before.style } as TextBlock;
  });
}

/** Where an ordered list starts counting and which way, as far as it says so. */
function listCount(list: HTMLElement): Pick<ListNode, 'start' | 'reversed'> {
  if (list.tagName !== 'OL') return {};
  const start = list.getAttribute('start') ?? '';
  return { ...(/^-?\d{1,5}$/.test(start) && { start: Number(start) }), ...(list.hasAttribute('reversed') && { reversed: true }) };
}
