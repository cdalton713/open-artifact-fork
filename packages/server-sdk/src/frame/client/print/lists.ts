/** The lists that the print has opened, while the page may still load more into them and draw its charts. */

import { pageHeight } from './boxes.ts';
import { growLists, type GrownLists } from './list-growth.ts';
import type { FoldedPanels } from './panels.ts';
import { Changes } from './undo.ts';

/** A list that has got longer so often has no end: it loads more whenever its end is in view. */
const MOST_REFILLS = 3;
/** The page is laid out again so often for charts that are drawn once their list is open. */
const MOST_ROUNDS = 4;
/** Drawings less high than this are icons. */
const LEAST_DRAWING_PX = 100;

/** The height of all drawings in here together. */
function drawingsHeight(root: ParentNode = document): number {
  const heights = [...root.querySelectorAll('canvas, svg')].map((drawing) => drawing.getBoundingClientRect().height);
  return heights.filter((height) => height >= LEAST_DRAWING_PX).reduce((sum, height) => sum + height, 0);
}

function contentHeight(list: Element): number {
  const range = document.createRange();
  range.selectNodeContents(list);
  return range.getBoundingClientRect().height;
}

export class OpenLists {
  #grown: GrownLists = { lists: new Set(), held: new Set() };
  /** What closing the lists takes back. */
  #changes = new Changes();
  #heights = new Changes();
  #whole: Changes;
  #panels: FoldedPanels;
  #Observer: typeof ResizeObserver;
  #observer: ResizeObserver | undefined;
  #refills = 0;
  #rounds = 0;
  #drawnHeight = 0;

  /** `whole`: what holds until the print is over. `Observer`: the browser's own, which the page may have replaced. */
  constructor(whole: Changes, panels: FoldedPanels, Observer: typeof ResizeObserver) {
    this.#whole = whole;
    this.#panels = panels;
    this.#Observer = Observer;
  }

  get grown(): ReadonlySet<HTMLElement> {
    return this.#grown.lists;
  }
  /** Whether the element has a height that was set for the print. */
  isHeld(element: HTMLElement): boolean {
    return this.#grown.held.has(element);
  }

  /** Lets the lists grow, as long as that does not make the page longer than `longest`. */
  grow(lists: HTMLElement[], windowHeight: number, longest: number): void {
    if (this.#hasLargerDrawings) this.#refills = MOST_REFILLS;
    if (this.#refills >= MOST_REFILLS) return;
    if (this.#rounds === 0) this.#drawnHeight = drawingsHeight();
    const grown = growLists(lists, { windowHeight, longest }, this.#panels, this.#changes, this.#whole);
    if (!grown) return;
    this.#grown = grown;
    this.#rounds += 1;
  }

  /** Closes the lists should the page load more into them again and again. */
  watchRefills(): void {
    if (this.grown.size === 0) return;
    /** The page without what is in the lists, but with the drawings there: those grow only once. */
    const restHeight = (): number => [...this.grown].reduce((rest, list) => rest - contentHeight(list) + drawingsHeight(list), pageHeight());
    let height = restHeight();
    const observer = new this.#Observer(() => {
      const before = height;
      height = restHeight();
      if (height > before + 1) this.#refills += 1;
      if (this.#refills < MOST_REFILLS) return;
      observer.disconnect();
      setTimeout(() => this.close());
    });
    observer.observe(document.body);
    this.#observer = observer;
    this.#changes.add(() => observer.disconnect());
  }

  stopWatching(): void {
    this.#observer?.disconnect();
  }

  get #hasLargerDrawings(): boolean {
    return this.#rounds > 0 && drawingsHeight() > this.#drawnHeight + 1;
  }

  /** Charts are still to be drawn at the size they have now: the page is laid out once more after that. */
  get isChartDue(): boolean {
    return this.grown.size > 0 ? this.#drawnHeight > 0 && this.#rounds < MOST_ROUNDS : this.#hasLargerDrawings;
  }

  /** Lets nothing that was opened get higher than it is now by more than `spare`. */
  holdHeights(spare: number): void {
    // A panel that opens on paper makes what is around the lists longer.
    const boxes = [...(this.#panels.any ? this.#grown.lists : this.#grown.held)].filter((box) => box !== document.body);
    const heights = boxes.map((box) => getComputedStyle(box).height);
    boxes.forEach((box, index) => this.#heights.force(box, { 'max-height': `calc(${heights[index]} + ${spare}px)` }));
    this.#changes.add(() => this.#heights.undo());
  }

  close(): void {
    this.#changes.undo();
    this.#grown = { lists: new Set(), held: new Set() };
  }

  /** For the next print. */
  reset(): void {
    this.close();
    this.#refills = 0;
    this.#rounds = 0;
  }
}
