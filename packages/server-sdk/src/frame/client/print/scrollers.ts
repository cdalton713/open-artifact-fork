/** Boxes that scroll show all they hold on paper. A page that is itself one big scroller grows with it. */

import { ancestors, bodyElements, bottomOf, clippers, cutsOff, holdsBack, isPlaced, isSeen, pageHeight, paints, PICTURES, scrolls } from './boxes.ts';
import type { FoldedPanels } from './panels.ts';
import { Changes, styleOf } from './undo.ts';

const isField = (element: Element): boolean => element.matches('textarea, select');

/** Whether an absolutely placed part of the box reaches below its end: such a part does not hold it open. */
const hasPartBelow = (box: HTMLElement): boolean =>
  [...box.querySelectorAll<HTMLElement>('*')].some((part) => part.offsetParent === box && part.offsetTop + part.offsetHeight > box.clientHeight && getComputedStyle(part).position === 'absolute');

/**
 * Gives every box that scrolls down the height of what it holds. `opened` collects them; one that is in it already is
 * opened again. `leaves`: boxes that keep the height they were given for print.
 */
export function openScrollers(changes: Changes, opened: Set<Element>, leaves: (element: HTMLElement) => boolean): void {
  let known: number;
  do {
    known = opened.size;
    for (const box of bodyElements()) {
      const style = styleOf(box);
      if (!style || isField(box) || leaves(box) || box.scrollHeight <= box.clientHeight || !scrolls(getComputedStyle(box).overflowY)) continue;
      const isNew = !opened.has(box);
      const { clientHeight } = box;
      const { height } = getComputedStyle(box);
      if (isNew) {
        opened.add(box);
        const before = ['height', 'max-height', 'min-height'].map((name) => [name, style.getPropertyValue(name), style.getPropertyPriority(name)] as const);
        changes.add(() => before.forEach((declaration) => style.setProperty(...declaration)));
      }
      style.setProperty('height', 'auto');
      style.setProperty('max-height', 'none');
      if (isNew && box.clientHeight < clientHeight && hasPartBelow(box)) style.setProperty('min-height', height);
    }
    // An open box may hold others that only scroll now.
  } while (opened.size > known);
}

/** A page longer than this many windows scrolls itself, and none of its boxes stands for it. */
const SCROLLED_PAGE = 1.25;
/** The least part of the window that a box takes in which the page is shown. */
const MAIN_SHARE = 0.3;

/** The boxes the page is shown in, when the page itself does not scroll. */
export function mainScrollers(windowHeight: number): HTMLElement[] {
  if (pageHeight() > windowHeight * SCROLLED_PAGE) return [];
  const least = windowHeight * MAIN_SHARE;
  return bodyElements().filter((box) => {
    if (box.clientHeight < least || !box.firstChild || isField(box) || box.closest('svg') || !isSeen(box)) return false;
    const { overflowY } = getComputedStyle(box);
    // One that cuts off nothing yet may do so once the page is as narrow as paper.
    if (!scrolls(overflowY) && (!cutsOff(overflowY) || holdsBack(box))) return false;
    const around = clippers(box);
    if (around.some((at) => !scrolls(getComputedStyle(at).overflowY) && at.scrollHeight > 2 * at.clientHeight)) return false;
    const visible = { top: 0, left: 0, right: innerWidth, bottom: windowHeight };
    for (const rect of [box, ...around].map((at) => at.getBoundingClientRect())) {
      visible.top = Math.max(visible.top, rect.top);
      visible.left = Math.max(visible.left, rect.left);
      visible.right = Math.min(visible.right, rect.right);
      visible.bottom = Math.min(visible.bottom, rect.bottom);
    }
    return visible.right > visible.left && visible.bottom - visible.top >= least;
  });
}

const isCut = (box: Element): boolean => holdsBack(box) || clippers(box).some((at) => bottomOf(at) + 1 < bottomOf(box));

/**
 * Whether a scroller draws only the rows in view: there is a stretch longer than `gap` with nothing in it, and such
 * stretches are more than half of what it holds.
 */
export function drawsOnlyRowsInView(box: HTMLElement, gap: number): boolean {
  if (getComputedStyle(box).flexDirection.includes('reverse')) return false;
  const spans: { top: number; bottom: number }[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Element) {
      if (node.matches(PICTURES) || (node.childElementCount === 0 && node.clientHeight <= gap)) spans.push(node.getBoundingClientRect());
    } else if (node.nodeValue?.trim()) {
      range.selectNodeContents(node);
      spans.push(range.getBoundingClientRect());
    }
  }
  const drawn = spans.filter(({ top, bottom }) => bottom > top).sort((one, other) => one.top - other.top);
  if (drawn.length === 0) return false;
  const rect = box.getBoundingClientRect();
  const scale = rect.height / box.offsetHeight || 1;
  const start = rect.top - box.scrollTop * scale;
  const end = start + box.scrollHeight * scale;
  let at = start;
  let [widest, empty] = [0, 0];
  for (const { top, bottom } of [...drawn, { top: end, bottom: end }]) {
    const space = top - at;
    widest = Math.max(widest, space);
    if (space > gap / 2) empty += space;
    at = Math.max(at, bottom);
  }
  return widest > gap && empty > (end - start) / 2;
}

/** The numbers in a computed value; none in `none`. */
const numbersIn = (value: string | undefined): number[] => value?.match(/-?[\d.]+/g)?.map(Number) ?? [];

/** A transform moves, turns or scales the element. */
export function isMoved({ transform, translate, scale, rotate }: CSSStyleDeclaration): boolean {
  if (transform && transform !== 'none' && !new DOMMatrixReadOnly(transform).isIdentity) return true;
  return [...numbersIn(translate), ...numbersIn(rotate)].some((amount) => amount !== 0) || numbersIn(scale).some((factor) => factor !== 1);
}

/** The element's size does not follow from what it holds, or a transform moves it. */
export const hasSizeOfItsOwn = (style: CSSStyleDeclaration): boolean => isMoved(style) || `${style.contain} ${style.containerType}`.split(/\s+/).some((word) => word === 'size' || word === 'strict');

/** Something that is not fixed to the window stands beside or below the lower end of the box. */
function hasSomethingBelow(box: Element): boolean {
  const { top, right, bottom, left } = box.getBoundingClientRect();
  const isNextToEnd = (rect: DOMRect): boolean => rect.height > 0 && rect.top > top + 1 && rect.bottom > bottom - 2 && rect.right > left + 1 && rect.left < right - 1;
  const isFixed = (element: Element): boolean => [element, ...ancestors(element)].some((at) => getComputedStyle(at).position === 'fixed' && !at.contains(box));
  const others = [...document.body.querySelectorAll('*')].filter((element) => !element.contains(box) && !box.contains(element));
  return others.some((element) => isNextToEnd(element.getBoundingClientRect()) && !isFixed(element));
}

function canGrow(element: HTMLElement): boolean {
  const style = getComputedStyle(element);
  if (!styleOf(element) || /paint|content/.test(style.contain) || hasSizeOfItsOwn(style)) return false;
  return !isPlaced(style) || (element.clientWidth >= innerWidth / 2 && !hasSomethingBelow(element));
}

/** What an element needs besides `height: auto` to grow with what it holds. */
export function growing(element: Element): Record<string, string> {
  const style = getComputedStyle(element);
  const parent = getComputedStyle(element.parentElement!);
  return {
    ...(parent.display.includes('flex') && parent.flexDirection.includes('column') && { 'flex-basis': 'auto', 'flex-shrink': '0' }),
    ...(style.display.includes('grid') && { 'grid-template-rows': style.gridTemplateRows.replace(/(?<!\S)([\d.]+px)(?!\S)/g, 'minmax($1, auto)') }),
  };
}

/** A painted surface with nothing on it but a word or two. */
export const isBlankSurface = (element: Element): boolean =>
  paints(getComputedStyle(element)) && !element.querySelector(PICTURES) && (element.textContent ?? '').trim().length < 20;

export const holdsLargePicture = (element: Element): boolean =>
  [element, ...element.querySelectorAll(PICTURES)].some((part) => part.matches(PICTURES) && part.clientHeight >= 100);

const overflowsBy = (element: Element, by: number): boolean => element.scrollHeight > element.clientHeight + by;

/** Notes how the rest of the page stands. The result says whether something there is spoiled now that boxes have grown. */
function watchTheRest(grown: Set<Element>): () => boolean {
  const heightOf = (element: Element): number => element.getBoundingClientRect().height;
  const rest = [...document.body.querySelectorAll('*')].filter((element) => !grown.has(element)).map((element) => ({ element, height: heightOf(element), fitted: !overflowsBy(element, 40) }));
  return () =>
    rest.some(({ element, height, fitted }) => {
      const gain = heightOf(element) - height;
      if (Math.abs(gain) <= 1) return false;
      // Stretched along with the box it stands in: only a picture looks wrong then.
      if (gain > 1 && element.parentElement && grown.has(element.parentElement)) return fitted && holdsLargePicture(element);
      return isBlankSurface(element) || (element.matches(PICTURES) && height >= 100) || (gain < -1 && overflowsBy(element, 1));
    });
}

/**
 * Lets the main scrollers that hold something back grow with all that is around them. When a list draws only its rows in
 * view, or something else is spoiled by it, all stay as they are.
 */
export function growMainScrollers(mains: Set<HTMLElement>, changes: Changes, windowHeight: number, panels: FoldedPanels): void {
  const cut = [...mains].filter(isCut);
  for (const main of cut) mains.delete(main);
  const chains = cut.map((main) => [main, ...ancestors(main)]).filter((chain) => chain.every(canGrow));
  if (chains.length === 0) return;
  const inside = chains.flatMap(([main]) => [main!, ...main!.querySelectorAll<HTMLElement>('*')]);
  if (inside.some((box) => holdsBack(box) && overflowsBy(box, windowHeight) && drawsOnlyRowsInView(box, windowHeight))) return mains.clear();
  const grown = new Set<HTMLElement>(chains.flat());
  const heights = new Map([...grown].map((element) => [element, getComputedStyle(element).height]));
  panels.watch(grown);
  const isSpoiled = watchTheRest(grown);
  const steps = new Changes();
  for (const element of grown) {
    const { scrollTop } = element;
    steps.add(() => element.scrollTo({ top: scrollTop, behavior: 'instant' }));
  }
  for (const chain of chains) {
    let holdsPlaced = false;
    for (const element of chain) {
      const style = getComputedStyle(element);
      const placed = isPlaced(style);
      steps.force(element, {
        height: 'auto',
        'min-height': heights.get(element)!,
        'max-height': 'none',
        'aspect-ratio': 'auto',
        // A placed box does not stretch those around it, which must not cut it off either.
        ...(holdsPlaced && { 'overflow-x': 'visible', 'overflow-y': 'visible' }),
        ...(placed && { position: 'absolute', top: style.top, bottom: 'auto' }),
        ...growing(element),
      });
      holdsPlaced ||= placed;
    }
  }
  if (isSpoiled()) {
    mains.clear();
    steps.undo();
  } else changes.absorb(steps);
}
