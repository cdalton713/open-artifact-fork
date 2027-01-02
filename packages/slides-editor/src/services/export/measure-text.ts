/** Reads from the page how its text is set: how many lines it takes, and how wide the markers of its lists are. */

import { parseAngle } from './css.ts';
import { markerHanging, markerSpan, type MarkerRuler, type OutsideMarker } from './measure-lists.ts';
import { countRows, flowOf } from './text-lines.ts';

const number = (value: string): number => Number.parseFloat(value) || 0;

export interface Drawn {
  degrees: number;
  sx: number;
  sy: number;
}

/** How far an element is turned and how large it is drawn, by its own transforms and those around it up to `top`. */
export function turnAndScale(el: Element, top: Element | null = null, styleOf: (el: Element) => CSSStyleDeclaration = getComputedStyle): Drawn {
  const drawn: Drawn = { degrees: 0, sx: 1, sy: 1 };
  for (let at: Element | null = el; at && at !== top; at = at.parentElement) {
    const { transform, rotate, scale } = styleOf(at);
    if (transform && transform !== 'none') {
      try {
        const m = new DOMMatrixReadOnly(transform);
        drawn.degrees += (Math.atan2(m.b, m.a) * 180) / Math.PI;
        drawn.sx *= Math.hypot(m.a, m.b);
        drawn.sy *= Math.hypot(m.c, m.d);
      } catch {
        // An unreadable transform: treat as none.
      }
    }
    if (rotate && rotate !== 'none') drawn.degrees += parseAngle(rotate.trim().split(/\s+/).pop() ?? '') ?? 0;
    if (scale && scale !== 'none') {
      const [a = 1, b = a] = scale.trim().split(/\s+/).map(Number);
      if (Number.isFinite(a) && Number.isFinite(b)) {
        drawn.sx *= a;
        drawn.sy *= b;
      }
    }
  }
  return drawn;
}

/** What stands in an element without being part of its lines. */
const APART = 'ul, ol, [data-open-artifacts-cell-picture]';

/**
 * How many lines the words of an element take, itself turned by `degrees` and drawn at `scale`. A formula is one box,
 * whatever rows it has within, and a nested list has lines of its own.
 */
export function lineCount(el: HTMLElement, degrees: number, scale: number): number {
  const middles: [number, number][] = [];
  const add = (rects: Iterable<DOMRect>): void => {
    for (const { x, y, width, height } of rects) if (width > 0 && height > 0) middles.push([x + width / 2, y + height / 2]);
  };
  const range = document.createRange();
  const visit = (parent: Node): void => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE && child.nodeValue?.trim()) {
        range.selectNodeContents(child);
        add(range.getClientRects());
      } else if (child instanceof HTMLElement && child.dataset.mathSource) {
        add([child.getBoundingClientRect()]);
      } else if (child instanceof Element && !child.matches(APART)) {
        visit(child);
      }
    }
  };
  visit(el);
  const style = getComputedStyle(el);
  return countRows(middles, degrees, flowOf(style.writingMode), ((number(style.lineHeight) || number(style.fontSize) * 1.2) * scale) / 2);
}

/** {@link lineCount} of an element as it stands in the page. */
export function linesOnPage(el: HTMLElement): number {
  const { degrees, sy } = turnAndScale(el);
  return lineCount(el, degrees, sy);
}

/** The lines of a text while its box is `change` px wider than it is. */
function linesResized(el: HTMLElement, change: number, lines: () => number): number {
  const { width, minWidth, maxWidth } = el.style;
  const own = getComputedStyle(el);
  const sides = own.boxSizing === 'border-box' ? 0 : [own.paddingLeft, own.paddingRight, own.borderLeftWidth, own.borderRightWidth].reduce((sum, side) => sum + number(side), 0);
  el.style.width = el.style.minWidth = el.style.maxWidth = `${el.offsetWidth - sides + change}px`;
  try {
    return lines();
  } finally {
    Object.assign(el.style, { width, minWidth, maxWidth });
  }
}

/** Whether the lines of a text break where they just fit: `slack` px more would take one off, though as much less adds none. */
export function breaksClosely(el: HTMLElement, slack: number, lines: () => number): boolean {
  const now = lines();
  return now > 1 && linesResized(el, slack, lines) < now && linesResized(el, -slack, lines) === now;
}

/** Whether a text breaks as it does now in a box `lost` px narrower. */
export function holdsNarrower(el: HTMLElement, lost: number, lines: () => number): boolean {
  return lost <= 0 || linesResized(el, -lost, lines) === lines();
}

let canvas: CanvasRenderingContext2D | null | undefined;

/** A ruler for the markers of one list item. `officeFont` is the font its words get in the file. */
function markerRuler(item: HTMLElement, officeFont: string | undefined): MarkerRuler {
  const { fontStyle, fontWeight, fontSize, fontFamily, letterSpacing, wordSpacing } = getComputedStyle(item, '::marker');
  const wide = (text: string, family: string): number => {
    const span = document.createElement('span');
    span.textContent = text;
    Object.assign(span.style, {
      position: 'fixed', visibility: 'hidden', whiteSpace: 'pre', fontVariantNumeric: 'tabular-nums',
      fontStyle, fontWeight, fontSize, letterSpacing, wordSpacing, fontFamily: family,
    });
    document.body.append(span);
    const { width } = span.getBoundingClientRect();
    span.remove();
    return width;
  };
  canvas ??= document.createElement('canvas').getContext('2d');
  if (canvas) canvas.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
  return {
    ascent: canvas?.measureText('x').fontBoundingBoxAscent ?? number(fontSize),
    drawn: (text) => wide(text, fontFamily),
    widest: (text) => Math.max(...[fontFamily, ...(officeFont ? [`"${officeFont}", Arial`] : []), 'Arial'].map((family) => wide(text, family))),
  };
}

export interface HungItem {
  item: HTMLElement;
  marker: OutsideMarker;
  /** The size and the font of its words in the file. */
  size: number;
  font?: string;
}

/** How far the markers of one list hang to the left of its words ({@link markerHanging}). */
export function listHanging(gutter: number, hung: readonly HungItem[], lineByLine: boolean): number {
  const fonts = new Map<string, HungItem[]>();
  for (const one of hung) {
    const { font } = getComputedStyle(one.item, '::marker');
    const key = `${font}/${one.font ?? ''}`;
    fonts.set(key, [...(fonts.get(key) ?? []), one]);
  }
  const spans = Array.from(fonts.values(), (items) => markerSpan(items.map(({ marker }) => marker), markerRuler(items[0]!.item, items[0]!.font)));
  const widest = { drawn: Math.max(0, ...spans.map(({ drawn }) => drawn)), number: Math.max(0, ...spans.map(({ number }) => number)) };
  return markerHanging(gutter, widest, Math.max(0, ...hung.map(({ size }) => size)), lineByLine);
}
