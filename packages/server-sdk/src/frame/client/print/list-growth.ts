/**
 * Lets lists that scroll inside the page grow to all they hold. Unlike the scrollers a page is shown in they stand
 * between other things, so each one is tried: a list whose growing spoils something else goes back to its height.
 */

import { ancestors, bodyElements, clippers, cutsOff, holdsBack, isPlaced, isSeen, mentions, pageHeight, paints, PICTURES, scrolls } from './boxes.ts';
import type { FoldedPanels } from './panels.ts';
import { drawsOnlyRowsInView, growing, holdsLargePicture, isBlankSurface, isMoved } from './scrollers.ts';
import { Changes, styleOf } from './undo.ts';

export interface GrownLists {
  lists: Set<HTMLElement>;
  /** All that has a height set for the print: the lists, what is around them, and what must not stretch along with them. */
  held: Set<HTMLElement>;
}

/** Pictures and boxes less high than this may change. */
const LARGE_PX = 100;
/** Something this high may be an icon. */
const ICON_PX = 40;

/** Some of the element is to be seen, or can be scrolled to sideways. */
export function isWithinReach(element: Element): boolean {
  if (!isSeen(element)) return false;
  const around = clippers(element).map((box) => ({ box, rect: box.getBoundingClientRect(), style: getComputedStyle(box) }));
  const goesSideways = ({ box, style }: { box: Element; style: CSSStyleDeclaration }): boolean => scrolls(style.overflowX) && box.scrollWidth > box.clientWidth;
  const own = element.getBoundingClientRect();
  const edges = { top: own.top, bottom: own.bottom, left: Math.max(0, own.left), right: around.some(goesSideways) ? Infinity : innerWidth };
  edges.right = Math.min(edges.right, own.right);
  for (const each of around) {
    if (cutsOff(each.style.overflowY)) {
      edges.top = Math.max(edges.top, each.rect.top);
      edges.bottom = Math.min(edges.bottom, each.rect.bottom);
    }
    if (goesSideways(each)) continue;
    edges.left = Math.max(edges.left, each.rect.left);
    edges.right = Math.min(edges.right, each.rect.right);
  }
  return edges.bottom > edges.top && edges.right > edges.left;
}

export const isCutShort = (list: Element): boolean => {
  const { bottom } = list.getBoundingClientRect();
  return holdsBack(list) || clippers(list).some((box) => box.getBoundingClientRect().bottom + 1 < bottom);
};

/** The lists that scroll by themselves. A box that snaps from one part to the next shows slides, not a list. */
export const findLists = (): HTMLElement[] =>
  bodyElements().filter((element) => {
    const { overflowY, scrollSnapType } = getComputedStyle(element);
    if (element === document.body || !scrolls(overflowY) || /^(?:y|block|both)/.test(scrollSnapType)) return false;
    if (!element.firstChild || element.matches('textarea, select') || element.closest('svg')) return false;
    const isInWindow = clippers(element).every((box) => !cutsOff(getComputedStyle(box).overflowY) || box.scrollHeight <= box.clientHeight * 1.25);
    return isInWindow && isWithinReach(element);
  });

/** Rows of one height by which a grid is a calendar, where the place of something says when it is. */
const CALENDAR_ROWS = 7;

function hasPlaceInCalendar(element: Element): boolean {
  const { gridRowStart, gridRowEnd } = getComputedStyle(element);
  if (!/^\d+$/.test(gridRowStart) || !/^(?:span )?\d+$/.test(gridRowEnd)) return false;
  const count = new Map<string, number>();
  for (const row of getComputedStyle(element.parentElement!).gridTemplateRows.split(' ')) count.set(row, (count.get(row) ?? 0) + 1);
  return Math.max(...count.values()) >= CALENDAR_ROWS;
}

function canGrowInFlow(element: HTMLElement): boolean {
  const style = getComputedStyle(element);
  if (!styleOf(element) || isPlaced(style) || isMoved(style)) return false;
  return !mentions(style.contain, 'paint', 'strict', 'content') && style.containerType !== 'size' && !hasPlaceInCalendar(element);
}

/** The content goes on in another column once the element is full. */
function fillsColumns(element: Element): boolean {
  const { flexDirection, flexWrap, columnCount, columnWidth } = getComputedStyle(element);
  return (flexDirection === 'column' && flexWrap === 'wrap') || /\d/.test(columnCount + columnWidth);
}

const isInColumn = (element: Element): boolean => 'flex-basis' in growing(element);

/** A flex row stretches its parts, and this one ends before the row does all the same. */
function endsBeforeItsRow(element: HTMLElement): boolean {
  const row = element.parentElement!;
  const { display, alignItems, paddingTop, paddingBottom } = getComputedStyle(row);
  const { alignSelf } = getComputedStyle(element);
  if (!display.includes('flex') || isInColumn(element) || !mentions(alignSelf === 'auto' ? alignItems : alignSelf, 'normal', 'stretch')) return false;
  return element.offsetHeight < row.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom) - 1;
}

/** The text that takes room in the element: not what is hidden, and not a short note placed over it. */
function textInFlow(element: Element): string {
  const parts = [...element.childNodes].map((node) => {
    if (node instanceof Text) return node.data;
    if (!(node instanceof Element) || node.matches(PICTURES)) return '';
    const style = getComputedStyle(node);
    const isNote = isPlaced(style) && (!isSeen(node) || (!scrolls(style.overflowY) && (node.textContent ?? '').replace(/\s+/g, ' ').length < 200));
    return style.display === 'none' || isNote ? '' : textInFlow(node);
  });
  return parts.join('').replace(/\s+/g, ' ');
}

/** A picture as a background, in the flow, with little text on it. */
function isBackgroundPicture(element: Element): boolean {
  const style = getComputedStyle(element);
  return style.backgroundImage.includes('url(') && !isPlaced(style) && (element.textContent ?? '').trim().length < 200;
}

const isAbsolute = (element: Element): boolean => getComputedStyle(element).position === 'absolute';

/** What an absolutely placed element takes its place from. */
function containingBlock(element: Element): HTMLElement {
  return ancestors(element).find((box) => getComputedStyle(box).position !== 'static') ?? document.body;
}

/** How something stood before any list grew. */
interface Stand {
  element: HTMLElement;
  top: number;
  bottom: number;
  left: number;
  height: number;
  /** The same as a style. */
  heightValue: string;
  /** How much longer its content was. */
  excess: number;
}

function standOf(element: HTMLElement): Stand {
  const { top, bottom, left, height } = element.getBoundingClientRect();
  return { element, top, bottom, left, height, heightValue: getComputedStyle(element).height, excess: element.scrollHeight - element.clientHeight };
}

/** A list with all that is around it, up to the body: they grow together. */
type Chain = [list: HTMLElement, ...around: HTMLElement[]];

/** One try after another with fewer lists, until what has grown spoils nothing. */
class Trial {
  #chains: Chain[];
  #growing: Set<Element> = new Set();
  /** Scrollers that draw only the rows in view, and would draw none or all of them at another height. */
  #windowed: Set<Element>;
  #longest: number;
  #stands: Stand[];
  #standBy: Map<Element, Stand>;
  #pageStarts: Element[];
  #placed: Stand[];
  /** Painted parts that hold hardly any text, and may stretch all the same. */
  #mayStretch = new Set<HTMLElement>();

  constructor(chains: Chain[], windowed: Set<Element>, longest: number) {
    this.#chains = chains;
    this.#windowed = windowed;
    this.#longest = longest;
    this.#stands = bodyElements().map(standOf);
    this.#standBy = new Map(this.#stands.map((stand) => [stand.element, stand]));
    this.#pageStarts = this.#stands.map(({ element }) => element).filter((element) => getComputedStyle(element).breakBefore === 'page');
    this.#placed = this.#stands.filter(({ element }) => isAbsolute(element) && isSeen(element));
  }

  run(changes: Changes): GrownLists | null {
    while (this.#chains.length > 0) {
      this.#growing = new Set(this.#chains.flat());
      const attempt = new Changes();
      const held = new Set<HTMLElement>();
      grow(this.#chains, attempt);
      const uncovered = new Set(this.#chains.filter((chain) => this.#uncoversSomething(chain)));
      const pictures = this.#stands.filter((stand) => this.#isPictureBesideList(stand));
      const refilled = [...this.#growing].filter((element) => this.#hasOtherColumns(element));
      const spoiled = this.#stands.filter((stand) => this.#isSpoiled(stand));
      for (const branch of new Set(spoiled.map(({ element }) => this.#branchOf(element)))) {
        held.add(branch);
        attempt.force(branch, { height: this.#standBy.get(branch)!.heightValue, ...(isInColumn(branch) && { 'flex-basis': 'auto', 'flex-grow': '0', 'flex-shrink': '0' }) });
      }
      const beyondHelp = [...pictures, ...spoiled.filter(({ element }) => this.#isBeyondHelp(element)), ...this.#stands.filter((stand) => this.#isSpoiled(stand))];
      const stopping = new Set<Element | null>([...refilled, ...beyondHelp.map(({ element }) => this.#branchOf(element).parentElement)]);
      const isTooLong = pageHeight() > this.#longest;
      const passes = (chain: Chain): boolean => !isTooLong && !uncovered.has(chain) && !isCutShort(chain[0]) && !chain.some((element) => stopping.has(element));
      const passing = this.#chains.filter(passes);
      if (passing.length === this.#chains.length) {
        changes.absorb(attempt);
        for (const element of this.#chains.flat()) held.add(element);
        return { lists: new Set(this.#chains.map(([list]) => list)), held };
      }
      const failing = this.#chains.filter((chain) => !passing.includes(chain));
      const isBesideFailing = (branch: HTMLElement): boolean => failing.some((chain) => chain.some((element) => element === branch.parentElement));
      const bare = spoiled
        .filter(({ element }) => !isBlankSurface(element) && this.#isBare(element))
        .map(({ element }) => this.#branchOf(element))
        .filter((branch) => !this.#mayStretch.has(branch) && isBesideFailing(branch));
      attempt.undo();
      if (bare.length > 0) {
        // Those in a list first: it may be enough.
        const inLists = bare.filter((branch) => failing.some(([list]) => list.contains(branch)));
        for (const branch of inLists.length > 0 ? inLists : bare) this.#mayStretch.add(branch);
        continue;
      }
      this.#chains = passing;
      for (const branch of [...this.#mayStretch]) if (isBesideFailing(branch)) this.#mayStretch.delete(branch);
    }
    return null;
  }

  /** The element, or what it is in, that stands directly in something that grows. */
  #branchOf(element: HTMLElement): HTMLElement {
    let branch = element;
    while (branch.parentElement && !this.#growing.has(branch.parentElement)) branch = branch.parentElement;
    return branch;
  }

  /** Painted, with next to nothing on it that takes room. */
  #isBare(element: Element): boolean {
    if (!paints(getComputedStyle(element))) return false;
    const pictures = [...element.querySelectorAll(PICTURES)];
    const [only] = pictures;
    const isIcon = pictures.length === 1 && this.#standBy.get(only!)!.height <= ICON_PX;
    return (pictures.length === 0 || isIcon) && textInFlow(element).trim().length < 20;
  }

  /** Has another height now, and looks wrong with it. */
  #isSpoiled({ element, height: before, excess }: Stand): boolean {
    if (this.#growing.has(element)) return false;
    const { height } = element.getBoundingClientRect();
    const gain = height - before;
    if (Math.abs(gain) <= 1) return false;
    const isSlight = height > 0 && Math.abs(gain) <= Math.max(ICON_PX, before / 8);
    if (isSlight && this.#chains.some(([list]) => list.contains(element))) return false;
    if (this.#windowed.has(element)) return element.clientHeight >= element.scrollHeight;
    if (before >= LARGE_PX && isBackgroundPicture(element)) return true;
    if (gain > 1 && element.parentElement && this.#growing.has(element.parentElement)) return excess <= 40 && holdsLargePicture(element);
    if (element.matches(PICTURES) && before >= LARGE_PX) return true;
    if (gain < -1 && element.scrollHeight > element.clientHeight + 1) return true;
    const branch = this.#branchOf(element);
    return !isAbsolute(branch) && (isBlankSurface(element) || (!this.#mayStretch.has(branch) && this.#isBare(element)));
  }

  /** To give it back its height does not help. */
  #isBeyondHelp(element: HTMLElement): boolean {
    const branch = this.#branchOf(element);
    return this.#windowed.has(element) || isAbsolute(branch) || this.#pageStarts.some((start) => branch.contains(start));
  }

  /** A picture that fills what grows, beside a list: it would be drawn at another size. */
  #isPictureBesideList({ element, height }: Stand): boolean {
    if (!element.matches(PICTURES) || height < LARGE_PX || this.#growing.has(element) || !isSeen(element)) return false;
    const branch = this.#branchOf(element);
    const box = branch.parentElement!;
    if (this.#chains.some(([list]) => list === box) || height < this.#standBy.get(box)!.height * 0.75) return false;
    const { position } = getComputedStyle(branch);
    return position === 'absolute' || (position !== 'fixed' && branch === element && element.matches('canvas, svg'));
  }

  #hasOtherColumns(element: Element): boolean {
    return fillsColumns(element) && this.#stands.some((stand) => stand.element.parentElement === element && Math.abs(stand.element.getBoundingClientRect().left - stand.left) > 1);
  }

  /** Something placed over the end of what grows, like a bar with buttons or a shade, no longer reaches as far past it. */
  #uncoversSomething(chain: Chain): boolean {
    return this.#placed.some(({ element, top, bottom }) => {
      const block = containingBlock(element);
      const covered = chain[chain.findIndex((box) => box !== element && box.contains(element)) - 1];
      if (!covered || !chain.includes(block)) return false;
      const isLimited = getComputedStyle(block).overflowY !== 'visible';
      const endOf = (part: { bottom: number }, around: { bottom: number }): number => (isLimited ? Math.min(part.bottom, around.bottom) : part.bottom);
      const [before, now] = [this.#standBy.get(covered)!, covered.getBoundingClientRect()];
      const past = bottom - endOf(before, this.#standBy.get(block)!);
      if (past < -1) return false;
      const rect = element.getBoundingClientRect();
      const isDecoration = !element.matches(PICTURES) && !(element.textContent ?? '').trim();
      if (isDecoration && (top > before.top + 1 || rect.width < now.width - 1)) return false;
      const isOver = rect.left < now.right - 1 && rect.right > now.left + 1;
      return isOver && rect.bottom - endOf(now, block.getBoundingClientRect()) < past - 1;
    });
  }
}

function grow(chains: Chain[], changes: Changes): void {
  const styles = new Map<HTMLElement, Record<string, string>>();
  for (const element of new Set(chains.flat())) {
    const { height, width, aspectRatio, contain } = getComputedStyle(element);
    const { scrollTop } = element;
    changes.add(() => element.scrollTo({ top: scrollTop, behavior: 'instant' }));
    const rest = contain.split(/\s+/).filter((word) => word !== 'size');
    styles.set(element, {
      height: 'auto',
      'min-height': height,
      'max-height': 'none',
      'aspect-ratio': 'auto',
      ...(/\d/.test(aspectRatio) && { width }),
      ...(endsBeforeItsRow(element) && { 'align-self': 'start' }),
      ...(contain.split(/\s+/).includes('size') && { contain: rest.join(' ') || 'none' }),
      ...growing(element),
    });
  }
  for (const [element, own] of styles) changes.force(element, own);
}

/**
 * Lets those of the lists that are cut short grow, unless the page would get longer than `longest`. `changes`: what is
 * taken back to close them; `whole`: what holds until the print is over. Null: none has grown.
 */
export function growLists(lists: HTMLElement[], limits: { windowHeight: number; longest: number }, panels: FoldedPanels, changes: Changes, whole: Changes): GrownLists | null {
  const cutShort = lists.filter((list) => isWithinReach(list) && isCutShort(list));
  if (cutShort.length === 0) return null;
  const elements = bodyElements();
  for (const element of elements) {
    const { transitionDuration, transitionDelay } = getComputedStyle(element);
    if (/[1-9]/.test(transitionDuration + transitionDelay)) whole.force(element, { 'transition-duration': '0s', 'transition-delay': '0s' });
  }
  const { windowHeight, longest } = limits;
  const windowed = new Set<Element>(
    elements.filter((element) => element.scrollHeight > element.clientHeight + windowHeight && getComputedStyle(element).overflowY !== 'visible' && drawsOnlyRowsInView(element, windowHeight)),
  );
  const chains = cutShort
    .filter((list) => ![...windowed].some((element) => list.contains(element)))
    .map((list): Chain => [list, ...ancestors(list)])
    .filter((chain) => chain.every((element) => canGrowInFlow(element) && !windowed.has(element)));
  if (chains.length === 0) return null;
  const letGo = panels.watch(new Set(chains.flat()));
  const grown = new Trial(chains, windowed, longest).run(changes);
  if (grown) changes.add(letGo);
  else letGo();
  return grown;
}
