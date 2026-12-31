/** Pages made for a sheet of their own size (`@page { size: … }`) that is wider than the paper the shell prints on. */

import { ancestors, bodyElements, clippers, cutsOff, hasOwnText, isSeen, isWebKit, scrolls, seenTexts, topOf, zoomOf } from './boxes.ts';
import { paperWish } from './rules.ts';
import type { Sheets } from './sheets.ts';
import { Changes } from './undo.ts';

/** Text that shows only partly, counted by the box that cuts it off; `null` is the window. */
type CutText = Map<Element | null, number>;

const widthOf = (element: Element): number => element.getBoundingClientRect().width;
const clipperAcross = (element: Element): HTMLElement | null => ancestors(element).find((at) => getComputedStyle(at).overflowX !== 'visible') ?? null;
const total = (cut: CutText): number => [...cut.values()].reduce((sum, count) => sum + count, 0);

/** The text in the window that is cut off at the window's side. `anywhere`: also what other boxes cut, and out of the window. */
function textCutAcross(elements: Element[], anywhere: boolean): CutText {
  const cut: CutText = new Map();
  for (const element of elements) {
    if (!hasOwnText(element) || element.closest('table')) continue;
    const { left, right } = element.getBoundingClientRect();
    if (!anywhere && (right < 0 || left > innerWidth)) continue;
    const clipper = clipperAcross(element);
    const box = clipper && clipper !== document.body ? clipper.getBoundingClientRect() : { left: 0, right: innerWidth };
    const [from, to] = [Math.max(0, box.left), Math.min(innerWidth, box.right)];
    const isCutLeft = left < from - 1 && (anywhere || from < 1);
    const isCutRight = right > to + 1 && (anywhere || to > innerWidth - 1);
    if (!isCutLeft && !isCutRight) continue;
    // In a box that scrolls sideways within the window it can still be reached.
    if (ancestors(element).some((at) => at !== document.body && scrolls(getComputedStyle(at).overflowX) && at.getBoundingClientRect().right <= innerWidth + 1)) continue;
    cut.set(clipper, (cut.get(clipper) ?? 0) + 1);
  }
  return cut;
}

const countCutBelow = (elements: Element[]): number =>
  elements.filter((element) => {
    if (!hasOwnText(element) && !element.matches('img, svg, canvas, video')) return false;
    const { bottom } = element.getBoundingClientRect();
    return ancestors(element).some((at) => cutsOff(getComputedStyle(at).overflowY) && bottom > at.getBoundingClientRect().bottom + 4);
  }).length;

/** The root has a height of its own, which a part of 100 % follows. */
function rootHeight(): number | null {
  const root = document.documentElement;
  const probe = document.createElement('i');
  probe.style.cssText = 'display:block;height:100%';
  const { height } = root.getBoundingClientRect();
  root.append(probe);
  const isSet = probe.offsetHeight > 0 && Math.abs(height - innerHeight) > 2;
  probe.remove();
  return isSet ? height : null;
}

/**
 * Scales a page down that was made for wider sheets than these, when less of it is cut off then. `readRules` makes the
 * page's rules hold as on paper while that is found out. `enlargesText`: the browser does not scale text along.
 */
export function fitPageWidth(changes: Changes, paperHeight: number, enlargesText: boolean, readRules: (changes: Changes) => void): void {
  const { size } = paperWish();
  if (!size || size[0] <= innerWidth + 1 || enlargesText || (isWebKit() && size[1] > size[0])) return;
  const [width, height] = size;
  const asOnPaper = new Changes();
  readRules(asOnPaper);
  const elements = bodyElements().slice(1).filter(isSeen);
  const cut = textCutAcross(elements, false);
  if (cut.size > 0 || elements.some((element) => Math.abs(widthOf(element) - width) < 3)) {
    // A page much longer than its sheet is wide is no single sheet, whose height would have to fit as well.
    const zoom = Math.min(innerWidth / width, height < 2 * width ? paperHeight / height : 1);
    const wide = elements.filter((element) => Math.abs(widthOf(element) - innerWidth) < 2 && ancestors(element).every((at) => widthOf(at) <= innerWidth + 2));
    const cutBelow = countCutBelow(elements);
    const ownHeight = rootHeight();
    const steps = new Changes();
    steps.force(document.documentElement, { width: 'auto', 'min-width': '0', ...(ownHeight !== null && { height: `${ownHeight * zoom}px`, 'min-height': '0' }) });
    steps.force(document.body, { zoom: String(zoom), width: `${width}px`, 'box-sizing': 'border-box', 'margin-inline': 'auto' });
    const { left, right } = document.body.getBoundingClientRect();
    const cutNow = textCutAcross(elements, true);
    const isInside = left >= -2 && right <= innerWidth + 2;
    const isBetter = cut.size === 0 || [...cut].some(([clipper, count]) => (cutNow.get(clipper) ?? 0) < count);
    const losesBelow = countCutBelow(elements) - cutBelow > total(cut) - total(cutNow);
    if (isInside && isBetter && !losesBelow && wide.every((element) => widthOf(element) >= zoom * width - 2)) changes.absorb(steps);
    else steps.undo();
  }
  asOnPaper.undo();
}

/** The proportions of an A4 sheet on its side: no sheet is printed flatter. */
const FLATTEST = 210 / 297;

/** The height of a sheet for this page: less than the paper's when it asks for a sheet that is wider than high. */
export function askedSheetHeight(paperHeight: number): number {
  const [width, height] = paperWish().size ?? [0, 0];
  if (width <= height) return paperHeight;
  return Math.min(paperHeight, Math.floor(innerWidth * Math.max(height / width, FLATTEST)));
}

/**
 * A page that draws its own sheets below one another, each of the size it asks for: one sheet of paper for each. Null
 * when it does not.
 */
export function fitDrawnSheets(height: number, changes: Changes): Sheets | null {
  const { size } = paperWish();
  const breaksByItself = isWebKit() || CSS.supports('-moz-appearance', 'none');
  if (breaksByItself || !size || size[0] <= innerWidth + 1 || zoomOf(document.documentElement) !== 1) return null;
  const expected = (size[1] * innerWidth) / size[0];
  const drawn: { top: number; rect: DOMRect }[] = [];
  const counts = new Set<number>();
  for (const element of bodyElements().slice(1)) {
    const rect = element.getBoundingClientRect();
    if (rect.width <= innerWidth * 0.9 || Math.abs(rect.height / expected - 1) >= 0.25) continue;
    drawn.push({ top: topOf(element), rect });
    counts.add(Math.round(height / rect.height));
  }
  for (const count of counts) {
    if (count < 2) continue;
    const share = height / count;
    const tops: number[] = [];
    for (let index = 0; index < count; index++) {
      const own = drawn.find(({ top, rect }) => Math.abs(top - index * share) < 4 && Math.abs(rect.height / share - 1) < 0.03);
      if (own) tops.push(own.top);
    }
    if (tops.length < count) continue;
    const step = (tops.at(-1)! - tops[0]!) / (count - 1);
    if (height > count * step + 2) return null;
    const sheet = Math.floor(step);
    const { body } = document;
    const zoom = zoomOf(body);
    changes.force(body, { zoom: String((zoom * sheet) / step), width: `${widthOf(body) / zoom}px`, 'box-sizing': 'border-box' });
    return { height: count * sheet, sheet };
  }
  return null;
}

/** Nothing of the page, no box and no line of text, reaches below this height. */
export function endsBefore(height: number): boolean {
  if (bodyElements().some((element) => element.getBoundingClientRect().bottom + scrollY > height + 1)) return false;
  return ![...seenTexts()].some(({ box, range }) => {
    const middles = [...range.getClientRects()].filter(({ width }) => width > 0).map(({ y, height: line }) => y + line / 2);
    return Math.max(...middles) + scrollY > height && getComputedStyle(box).overflowY === 'visible' && clippers(box).length === 0;
  });
}
