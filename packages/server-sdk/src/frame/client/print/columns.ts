/**
 * Text columns in Safari, which prints them wrongly in a page that is one tall window: a box with columns is shown in one,
 * and a wall of cards as a grid of as many.
 */

import { childrenOf, cutsOff, documentAndShadows, hasColumns, isAppleBrowser, isInFlow, isSeen, mentions, PICTURES, scrolls, sharedSize } from './boxes.ts';
import { channelsOf } from './colors.ts';
import { Changes } from './undo.ts';

/** Marks on the boxes, so that a rule with no weight can lay them out: one that the page hides stays hidden. */
const ONE_COLUMN = '--oa-one-column';
const WALL = '--oa-card-wall';
const MARK_RULES = `:where([style*="${ONE_COLUMN}"]:not([hidden])){display:flow-root}:where([style*="${WALL}"]:not([hidden])){display:grid}`;

/** The boxes around an element, those outside of its shadow root included. */
function* around(element: Element): Generator<HTMLElement> {
  let at: Element | null = element;
  while (at) {
    const root: Node = at.getRootNode();
    at = at.assignedSlot ?? at.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    if (at instanceof HTMLElement) yield at;
  }
}

const isUnset = (value: string): boolean => value === '' || value === 'none';
const groundOf = (element: Element): string => {
  const { backgroundColor, backgroundImage } = getComputedStyle(element);
  return channelsOf(backgroundColor)[3] === 0 && isUnset(backgroundImage) ? '' : `${backgroundColor} ${backgroundImage}`;
};

/** One can see where the element ends: it has a ground, an edge, or something of its own placed there. */
function showsItsEnd(element: Element): boolean {
  const ground = groundOf(element);
  // The body's ground is the page's, unless the root has another.
  const isPageGround = element === document.body && ['', ground].includes(groundOf(document.documentElement));
  if (ground && !isPageGround) return true;
  const { borderLeftWidth, borderRightWidth, borderBottomWidth, boxShadow, outlineStyle } = getComputedStyle(element);
  if ([borderLeftWidth, borderRightWidth, borderBottomWidth].some((width) => parseFloat(width) > 0) || !isUnset(boxShadow) || !isUnset(outlineStyle)) return true;
  return ['::before', '::after'].some((pseudo) => {
    const { content, position } = getComputedStyle(element, pseudo);
    return !/^(?:none|normal|)$/.test(content) && position !== 'static';
  });
}

/** A picture, or a box that stands for one: its height follows its width. */
function isFigure(element: Element): boolean {
  if (element.getBoundingClientRect().height <= 48) return false;
  const { aspectRatio, backgroundImage, backgroundSize } = getComputedStyle(element);
  if (element.matches(PICTURES) || aspectRatio !== 'auto' || backgroundImage.includes('gradient')) return true;
  return !isUnset(backgroundImage) && mentions(backgroundSize, 'cover', 'contain', '%');
}

/** A box with columns as it was, and how it can be shown without them. */
interface Columned {
  box: HTMLElement;
  parts: { element: HTMLElement; height: number }[];
  pictures: { element: Element; width: number }[];
  gap: number;
  count: number;
  /** `text`: it runs on in one column. `wall`: cards that a grid can hold. `null`: neither will do. */
  kind: 'text' | 'wall' | null;
}

function readColumns(box: HTMLElement): Columned {
  const style = getComputedStyle(box);
  const gap = parseFloat(style.columnGap === 'normal' ? style.fontSize : style.columnGap);
  const inner = box.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  const count = Math.min(Number(style.columnCount) || Infinity, Math.floor((inner + gap) / (parseFloat(style.columnWidth) + gap)) || Infinity);
  const inside = [...box.querySelectorAll<HTMLElement>('*')];
  const figures = inside.filter(isFigure);
  const parts = childrenOf(box).filter((part) => part.getClientRects().length > 0);
  const track = (inner - gap * (count - 1)) / count;
  const isCard = (part: HTMLElement): boolean => {
    const partStyle = getComputedStyle(part);
    if (!isInFlow(partStyle) || 2 * part.getBoundingClientRect().width <= track) return false;
    if (partStyle.columnSpan === 'all') return true;
    return part.offsetHeight <= box.clientHeight + 1 && (showsItsEnd(part) || figures.some((figure) => part.contains(figure)));
  };
  const hasLooseText = [...box.childNodes].some((node) => node instanceof Text && /\S/.test(node.data));
  const hasShadow = [box, ...inside].some((element) => element.shadowRoot || element.localName === 'slot');
  const isWall = parts.length > 1 && !hasLooseText && parts.every(isCard);
  return {
    box,
    gap,
    count,
    parts: parts.map((element) => ({ element, height: element.offsetHeight })),
    pictures: inside.filter((element) => element.matches(PICTURES)).map((element) => ({ element, width: element.getBoundingClientRect().width })),
    kind: hasShadow ? null : figures.length === 0 ? 'text' : isWall ? 'wall' : null,
  };
}

function showWithoutColumns({ box, parts, gap, count, kind }: Columned, changes: Changes): void {
  changes.force(box, { 'column-count': 'auto', 'column-width': 'auto' });
  if (getComputedStyle(box).display === 'block') changes.force(box, { [ONE_COLUMN]: '1' });
  for (const element of box.querySelectorAll('*')) {
    const { breakAfter, breakBefore } = getComputedStyle(element);
    if (breakAfter === 'column') changes.force(element, { 'break-after': 'auto' });
    if (breakBefore === 'column') changes.force(element, { 'break-before': 'auto' });
  }
  if (kind !== 'wall') return;
  changes.force(box, { [WALL]: '1', 'grid-template-columns': `repeat(${count}, minmax(0, 1fr))`, 'align-items': 'start', 'row-gap': '0px', 'column-gap': `${gap}px` });
  for (const { element } of parts) if (getComputedStyle(element).columnSpan === 'all') changes.force(element, { 'grid-column': '1 / -1' });
}

/** The box looks right by itself without its columns. */
function isWellShown({ box, parts, pictures, kind }: Columned): boolean {
  if (kind !== 'text') return getComputedStyle(box).display === 'grid';
  const isLonger = parts.some(({ element, height }) => element.offsetHeight > height + 1);
  const isWider = pictures.some(({ element, width }) => element.getBoundingClientRect().width > width + 1);
  return !isLonger && !isWider;
}

const hidden = (element: Element): number => element.scrollHeight - element.clientHeight;
/** From top to bottom, to a pixel. */
const covers = (one: DOMRect, other: DOMRect): boolean => Math.max(one.top - other.top, other.bottom - one.bottom) <= 1;
/** One stands in the way of the other when it grows. */
const isAboveOrBelow = (one: DOMRect, other: DOMRect): boolean => sharedSize(one, other)[0] > 1;

/** Where everything stood that the columns can move, to find out what a change spoils. */
class Surroundings {
  #boxes: HTMLElement[];
  #outer: Map<HTMLElement, HTMLElement[]>;
  #all: Set<HTMLElement>;
  /** What stands in the flow of the page, down to what scrolls or has columns itself. */
  #flow: HTMLElement[] = [];
  #before: Map<Element, DOMRect>;
  #hidden: Map<Element, number>;
  #places: { element: Element; left: number; top: number }[];

  constructor(boxes: HTMLElement[]) {
    this.#boxes = boxes;
    this.#outer = new Map(boxes.map((box) => [box, [...around(box)]]));
    this.#all = new Set([...this.#outer.values()].flat());
    this.#collect(document.body);
    const held = [...boxes, ...this.#all];
    this.#before = this.#measure();
    this.#hidden = new Map(held.map((element) => [element, hidden(element)]));
    this.#places = held.map((element) => ({ element, left: element.scrollLeft, top: element.scrollTop }));
  }

  /** Opens what scrolls around the columns, as it will be on paper. */
  open(changes: Changes): void {
    for (const element of this.#all) if (element !== document.documentElement && element.getRootNode() === document && hidden(element) > 0 && scrolls(getComputedStyle(element).overflowY)) changes.force(element, { height: 'auto', 'max-height': 'none' });
  }

  scrollBack(): void {
    for (const { element, left, top } of this.#places) element.scrollTo({ left, top, behavior: 'instant' });
  }

  /** Whether something shrinks, is cut off, or lies on something else now. `mains`: the boxes the page is shown in, which grow. */
  isSpoiled(mains: Set<HTMLElement>): boolean {
    const now = this.#measure();
    const boxes = new Set(this.#boxes);
    const before = (element: Element): DOMRect => this.#before.get(element)!;
    if (this.#flow.some((element) => !this.#all.has(element) && !boxes.has(element) && now.get(element)!.height < before(element).height - 1)) return true;
    return this.#boxes.some((box) => {
      if (this.#hidesMore(box)) return true;
      const outer = this.#outer.get(box)!;
      const main = outer.findIndex((element) => mains.has(element));
      if (outer.slice(0, main === -1 ? undefined : main).some((element) => this.#cuts(element, box, now))) return true;
      return this.#flow.some((other) => {
        if (other === box || outer.includes(other) || !isAboveOrBelow(before(other), before(box))) return false;
        // A ground laid behind the box has to be behind all of it still.
        if (covers(before(other), before(box))) return !covers(now.get(other)!, now.get(box)!);
        const [, sharedNow] = sharedSize(now.get(other)!, now.get(box)!);
        return sharedNow > Math.max(0, sharedSize(before(other), before(box))[1]) + 1;
      });
    });
  }

  #cuts(outer: HTMLElement, box: HTMLElement, now: Map<Element, DOMRect>): boolean {
    const { overflowX, overflowY } = getComputedStyle(outer);
    if (cutsOff(overflowX) && box.offsetWidth > outer.clientWidth + 1) return true;
    const [was, is] = [this.#before.get(outer), now.get(outer)];
    if (!was || !is) return false;
    const hasEnd = overflowY !== 'visible' || showsItsEnd(outer);
    const held = covers(was, this.#before.get(box)!) || cutsOff(overflowY);
    if (hasEnd && held && !covers(is, now.get(box)!)) return true;
    if (!this.#hidesMore(outer)) return false;
    // It runs out of its box: that is seen when the box has an end, or when something follows it.
    return hasEnd || this.#flow.some((other) => !outer.contains(other) && this.#before.get(other)!.top >= was.bottom - 1 && isAboveOrBelow(this.#before.get(other)!, was));
  }

  #hidesMore(element: Element): boolean {
    return hidden(element) > (this.#hidden.get(element) ?? 0) + 1;
  }
  #measure(): Map<Element, DOMRect> {
    return new Map([...this.#flow, ...this.#boxes].map((element) => [element, element.getBoundingClientRect()]));
  }
  #collect(element: HTMLElement): void {
    const isAround = this.#all.has(element);
    const { position, display, overflowY } = getComputedStyle(element);
    if (!isAround && (/fixed|sticky/.test(position) || (!isSeen(element) && display !== 'contents'))) return;
    this.#flow.push(element);
    if (!isAround && (overflowY !== 'visible' || this.#boxes.includes(element))) return;
    const inShadow = element.shadowRoot ? [...element.shadowRoot.children].filter((child) => child instanceof HTMLElement) : [];
    for (const child of [...childrenOf(element), ...inShadow]) this.#collect(child);
  }
}

/** The page's columns while it is laid out for paper. In another browser than Safari they stay as they are. */
export class TextColumns {
  #folded = new Changes();

  /** Shows the page without columns, unless that would spoil something. `opens`: what scrolls around them will be open. */
  unfold(mains: Set<HTMLElement>, opens: boolean): void {
    this.fold();
    if (!isAppleBrowser()) return;
    const boxes = documentAndShadows()
      .flatMap((root) => [...root.querySelectorAll('*')])
      .filter((element) => element instanceof HTMLElement && hasColumns(element)) as HTMLElement[];
    if (boxes.length === 0) return;
    const surroundings = new Surroundings(boxes);
    const columned = boxes.map(readColumns);
    this.#folded.sheet(MARK_RULES);
    for (const each of columned) showWithoutColumns(each, this.#folded);
    const opened = new Changes();
    const isWell = columned.every(isWellShown);
    if (opens) surroundings.open(opened);
    const isSpoiled = !isWell || surroundings.isSpoiled(mains);
    opened.undo();
    if (!isSpoiled) return;
    this.fold();
    surroundings.scrollBack();
  }

  /** The columns as the page has them. */
  fold(): void {
    this.#folded.undo();
  }
}
