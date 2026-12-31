/** The size of text in parts of the page that are scaled for paper, where the browser does not simply scale it along. */

import { enlargesZoomedText, isTouchWebKit, smallestTextSize } from '../page/touch-text.ts';
import { bodyElements, wholeZoomOf } from './boxes.ts';
import { styleOf, type Changes } from './undo.ts';

/** What this browser does with the text of a scaled part. */
export interface TextScaling {
  /** It draws the text larger again. */
  enlarges: boolean;
  /** It never draws text smaller than this many pixels; 0: any size. */
  smallest: number;
}
export function textScaling(): TextScaling {
  const enlarges = enlargesZoomedText();
  return { enlarges, smallest: enlarges ? 0 : smallestTextSize() };
}

/** Text whose size is written out by `TextSizes` now. */
const sized = new WeakSet<Element>();

/** Lets the browser choose the size of the text in every scaled part, but where it is written out. */
export function leaveTextToBrowser(changes: Changes): void {
  for (const element of [document.documentElement, ...bodyElements()]) if (!sized.has(element) && getComputedStyle(element).zoom !== '1') changes.force(element, { '-webkit-text-size-adjust': 'auto' });
}

/** The text of a part with every size written out, so that it follows the scale of the part. */
export class TextSizes {
  #texts: { style: CSSStyleDeclaration; size: number; follows: boolean }[];
  #zoomAround: number;
  #smallest: number;
  /**
   * How many times smaller the letters are written so that none is held at the browser's smallest size: the part itself
   * has to be scaled that much less.
   */
  readonly shrunk: number;

  /** `share`: how much of the part's width shows, which is about what it will be scaled to. */
  constructor(part: HTMLElement, changes: Changes, smallest: number, share: number) {
    this.#zoomAround = part.parentElement ? wholeZoomOf(part.parentElement) : 1;
    this.#smallest = smallest;
    const inside = [...part.querySelectorAll<HTMLElement>(':not(svg *)')].filter((element) => styleOf(element));
    this.#texts = inside.map((element) => ({ style: styleOf(element)!, size: parseFloat(getComputedStyle(element).fontSize), follows: element.localName !== 'svg' }));
    const held = this.#texts.map(({ size }) => size).filter((size) => smallest > 0 && size * this.#zoomAround * share < smallest + 1);
    this.shrunk = held.length > 0 ? Math.max(1, Math.max(...held) / (smallest - 0.1)) : 1;
    for (const element of [part, ...inside]) sized.add(element);
    changes.add(() => [part, ...inside].forEach((element) => sized.delete(element)));
    // When it is taken back the sizes have to count before the transitions do, or the text would move to them.
    for (const element of inside) changes.force(element, { 'transition-property': 'none' });
    changes.add(() => void part.offsetWidth);
    inside.forEach((element, index) => changes.force(element, { 'font-size': `${this.#texts[index]!.size}px` }));
  }

  /** Writes the sizes for a part at this zoom, all of them times `scale`. */
  write(zoom: number, scale: number): void {
    const factor = scale * (this.#smallest ? 1 / this.shrunk : this.#zoomAround * zoom);
    for (const { style, size, follows } of this.#texts) style.setProperty('font-size', `${follows ? size * factor : size}px`, 'important');
  }
}

const BORDERS = ['top', 'right', 'bottom', 'left'].map((side) => `border-${side}-width`);
/** The least width of a line on paper, in the pixels of the device. */
const LEAST_LINE = 2;

/**
 * Safari on a phone loses the thin lines of a table with collapsed borders when the table is scaled down. The result
 * draws them wide enough for a zoom.
 */
export function keepTableLines(part: HTMLElement, changes: Changes): (zoom: number) => void {
  if (!isTouchWebKit() || devicePixelRatio <= LEAST_LINE) return () => undefined;
  const lined = [part, ...part.querySelectorAll<HTMLElement>(':not(svg *)')].flatMap((element) => {
    const computed = getComputedStyle(element);
    if (!styleOf(element) || computed.borderCollapse !== 'collapse' || !computed.display.startsWith('table')) return [];
    const widths = BORDERS.map((name) => [name, parseFloat(computed.getPropertyValue(name))] as const).filter(([, width]) => width > 0);
    return widths.length ? [{ element, widths }] : [];
  });
  if (lined.length === 0) return () => undefined;
  const thinnest = Math.min(...lined.flatMap(({ widths }) => widths.map(([, width]) => width)));
  return (zoom) => {
    const least = LEAST_LINE / devicePixelRatio;
    if (thinnest * zoom >= least) return;
    // Up to the next whole device pixel, and a little over it for the rounding.
    const wider = Math.ceil((least / zoom) * devicePixelRatio) / devicePixelRatio + 0.01 - thinnest;
    for (const { element } of lined) changes.force(element, { 'transition-property': 'none' });
    changes.add(() => void part.offsetWidth);
    for (const { element, widths } of lined) changes.force(element, Object.fromEntries(widths.map(([name, width]) => [name, `${width + wider}px`])));
  };
}
