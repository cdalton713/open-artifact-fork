/**
 * Tab stops: a text with `data-tabs` lines the words after each tab up at its stops. The browser only
 * knows evenly spaced tabs, so each tab is drawn with no width of its own and padded to where its words belong.
 */

import { useEffect, useLayoutEffect, type RefObject } from 'react';
import { formatTextTabs, parseTextTabs, type TextTabStop } from '@openartifactsai/slides-core';
import { SLIDE_CLASS } from './css.ts';

/** Holds the stops of a text on its element, for the layout and the exports. */
export const TABS_ATTR = 'data-open-artifacts-tabs';
/** A drawn tab. */
export const TAB_ATTR = 'data-open-artifacts-tab';

/** Slack that keeps rounding from wrapping words set against the right edge. */
const SLACK = 0.2;

/** The words after a tab, up to the next tab or the end of the line. */
export interface TabbedWords {
  width: number;
  /** How far in the decimal mark sits. */
  point?: number;
}

/** The stop a tab at `x` goes to: the next one not yet used on its line, or one font size on when none is left. */
export function nextStop(x: number, used: number, stops: readonly TextTabStop[], fontSize: number): TextTabStop {
  return stops.find((stop) => stop.at > Math.max(x + 0.5, used)) ?? { at: x + fontSize };
}

/** How wide a tab at `x` is drawn for its words to meet `stop` inside `room` px. */
export function tabWidth(x: number, stop: TextTabStop, words: TabbedWords, room: number): number {
  const before = !stop.to ? 0 : stop.to === 'c' ? words.width / 2 : stop.to === 'd' ? (words.point ?? words.width) : words.width;
  return Math.max(0, Math.min(stop.at, room) - SLACK - before - x);
}

/** Where the decimal mark of a number is in `text`, or -1. */
export function decimalPoint(text: string, lang?: string): number {
  let mark = '.';
  try {
    mark = new Intl.NumberFormat(lang || 'en', { numberingSystem: 'latn' }).formatToParts(0.5).find((part) => part.type === 'decimal')?.value ?? '.';
  } catch {
    // An unknown language tag writes numbers the English way.
  }
  for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at + 1)) if (/\p{Nd}/u.test(text[at + 1] ?? '')) return at;
  return -1;
}

export function tabsAttribute(tabs: readonly TextTabStop[] | undefined): Record<string, string> {
  const written = formatTextTabs(tabs);
  return written ? { [TABS_ATTR]: written } : {};
}

/** Pads every tab under `root` to its stop. */
export function alignTabs(root: HTMLElement): void {
  const texts = [...root.querySelectorAll<HTMLElement>(`[${TABS_ATTR}]`)];
  if (root.hasAttribute(TABS_ATTR)) texts.push(root);
  for (const el of texts) {
    const tabs = [...el.querySelectorAll<HTMLElement>(`[${TAB_ATTR}]`)];
    if (tabs.length) upright(el, () => alignText(el, tabs));
  }
}

/** Runs `measure` with the turns of `el` and the elements around it taken off, so that boxes lie along the text. */
function upright(el: HTMLElement, measure: () => void): void {
  const turned: { style: CSSStyleDeclaration; rotate: string; transform: string }[] = [];
  for (let at: HTMLElement | null = el; at && !at.classList.contains(SLIDE_CLASS); at = at.parentElement) {
    const { style } = at;
    if (!style.rotate && !/rotate|skew|matrix/.test(style.transform)) continue;
    turned.push({ style, rotate: style.rotate, transform: style.transform });
    style.rotate = 'none';
    style.transform = 'none';
  }
  try {
    measure();
  } finally {
    for (const { style, rotate, transform } of turned) Object.assign(style, { rotate, transform });
  }
}

function alignText(el: HTMLElement, tabs: readonly HTMLElement[]): void {
  for (const tab of tabs) tab.style.paddingInlineStart = '';
  const style = getComputedStyle(el);
  const scale = el.getBoundingClientRect().width / el.offsetWidth;
  if (!(scale > 0)) return;
  const px = (value: string): number => parseFloat(value) || 0;
  const rtl = style.direction === 'rtl';
  const fromStart = ['start', 'justify', rtl ? 'right' : 'left'].includes(style.textAlign);
  const stops = fromStart ? parseTextTabs(el.getAttribute(TABS_ATTR) ?? undefined) ?? [] : [];
  const inset = px(style.borderInlineStartWidth) + px(style.paddingInlineStart);
  const gap = px(style.columnGap);
  const room = el.offsetWidth - inset - px(style.borderInlineEndWidth) - px(style.paddingInlineEnd);
  const column = (room + gap) / (parseInt(style.columnCount, 10) || 1);
  const lang = el.closest<HTMLElement>('[lang]')?.lang;

  let used = -Infinity;
  let line: DOMRect | undefined;
  tabs.forEach((tab, i) => {
    const box = el.getBoundingClientRect();
    const here = tab.getBoundingClientRect();
    if (!line || !sameLine(line, here)) used = -Infinity;
    line = here;
    const offset = (rtl ? box.right - here.right : here.left - box.left) / scale - inset;
    const x = offset > 0 ? offset % column : offset;
    const stop = nextStop(x, used, stops, px(style.fontSize));
    used = stop.at;
    const words = stop.to ? wordsAfter(tab, tabs[i + 1], stop.to === 'd', lang) : { width: 0 };
    const measured = { width: words.width / scale, point: words.point === undefined ? undefined : words.point / scale };
    tab.style.paddingInlineStart = `${tabWidth(x, stop, measured, column - gap)}px`;
  });
}

const sameLine = (a: DOMRect, b: DOMRect): boolean => Math.abs(a.top + a.bottom - b.top - b.bottom) < Math.max(a.height, b.height);

/** Measures the words from `tab` to the next one, on the line the tab is on. */
function wordsAfter(tab: HTMLElement, next: HTMLElement | undefined, toPoint: boolean, lang: string | undefined): TabbedWords {
  const here = tab.getBoundingClientRect();
  const holder = tab.closest('li, p, h1, h2, h3, div');
  if (!holder) return { width: 0 };
  const walker = tab.ownerDocument.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
  let width = 0;
  let written = '';
  let point: number | undefined;
  const widthOf = (text: Text, from: number, to: number): number => {
    const range = tab.ownerDocument.createRange();
    range.setStart(text, from);
    range.setEnd(text, to);
    return [...range.getClientRects()].filter((r) => sameLine(r, here)).reduce((sum, r) => sum + r.width, 0);
  };
  walker.currentNode = tab;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (next?.contains(node)) break;
    const from = tab.contains(node) ? 1 : 0;
    if (toPoint && point === undefined) {
      const at = decimalPoint(written + node.data.slice(from), lang);
      if (at >= 0) point = width + widthOf(node, from, Math.max(from, from + at - written.length));
      written += node.data.slice(from);
    }
    width += widthOf(node, from, node.data.length);
  }
  return { width, point };
}

/** Keeps a text's tabs at their stops as it renders, resizes and its fonts load. */
export function useTabStops(ref: RefObject<HTMLElement | null>, deps: readonly unknown[]): void {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (ref.current) alignTabs(ref.current);
  }, deps);
  useEffect(() => {
    const el = ref.current;
    if (!el?.hasAttribute(TABS_ATTR)) return;
    const align = (): void => alignTabs(el);
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(align);
    observer?.observe(el);
    const { fonts } = el.ownerDocument;
    fonts.addEventListener('loadingdone', align);
    return () => {
      observer?.disconnect();
      fonts.removeEventListener('loadingdone', align);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
