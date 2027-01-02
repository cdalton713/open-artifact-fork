/** Safari keeps the old tracks of a grid whose width changes with a print, until all of the text is laid out anew. */

import { bodyElements, hasColumns, isAppleBrowser } from '../print/boxes.ts';
import { Changes } from '../print/undo.ts';

export class SafariGrids {
  /** The width and the tracks each grid had when it was last laid out. */
  #seen = new WeakMap<Element, string>();
  #hasMoved = false;

  /** Lays the text out anew when a grid is not as it was. `after`: the window has its size again, if there was a print. */
  refresh(after = false): void {
    if (!isAppleBrowser() || innerWidth === 0 || (after && !this.#hasMoved)) return;
    const elements = bodyElements();
    // Text columns would break elsewhere.
    if (!after && elements.some(hasColumns)) return;
    const grids = elements.filter((element) => getComputedStyle(element).display.includes('grid'));
    const state = (grid: Element): string => `${grid.clientWidth} ${getComputedStyle(grid).gridTemplateColumns}`;
    if (grids.every((grid) => this.#seen.get(grid) === state(grid))) return;
    this.#hasMoved = true;
    const relayout = new Changes();
    relayout.sheet('*{text-orientation:sideways!important}');
    void document.body.offsetHeight;
    relayout.undo();
    for (const grid of grids) this.#seen.set(grid, state(grid));
  }

  /** The medium has changed: every grid may be another. */
  forget(): void {
    this.#seen = new WeakMap();
  }
}
