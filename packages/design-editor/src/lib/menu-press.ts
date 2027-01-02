/**
 * What a right click on the canvas does to the selection before the menu
 * opens. Elements are picked in the artboard being worked in; any other
 * artboard is taken whole.
 */

import { elementGroupsOf, elementsIn, selectedBoardsOf, type ElementSelection, type Selection } from './selection.ts';

/**
 * The artboard being worked in: the fragment that holds the selected
 * elements, else the one worked in last (`last`), else the first of the
 * page. `framed` are the page's artboards that draw a frame, in file order.
 */
export function boardWorkedIn(selection: Selection, last: string | null, framed: readonly string[]): string | null {
  if (selection.kind === 'elements' && !framed.includes(selection.board)) return selection.board;
  return last !== null && framed.includes(last) ? last : (framed[0] ?? null);
}

/** Whether elements of more than one artboard are selected: only the selection itself has a menu then. */
export function spansBoards(selection: Selection): boolean {
  return elementGroupsOf(selection).length > 1;
}

/**
 * Of the elements under the pointer, innermost first, the outermost locked
 * one. The search ends at a selected element that is not locked.
 */
export function lockedUnder<T>(chain: readonly T[], isLocked: (each: T) => boolean, isSelected: (each: T) => boolean): T | null {
  let found: T | null = null;
  for (const each of chain) {
    if (isLocked(each)) found = each;
    else if (isSelected(each)) break;
  }
  return found;
}

/** A right click on an artboard. The functions look under the pointer. */
export interface MenuPress {
  selection: Selection;
  board: string;
  /** The artboard being worked in (see `boardWorkedIn`). */
  workedIn: string | null;
  /** The artboard itself is locked. */
  locked: boolean;
  /** The artboard draws no frame. */
  fragment: boolean;
  /** Whether the pointer is on a selected element of the artboard. */
  onSelected(): boolean;
  /** Null for a reader, who cannot unlock it. */
  lockedElement(): ElementSelection | null;
  element(): ElementSelection | null;
}

/** What the menu is for. `selection`: what is selected already; `none`: no menu opens. */
export type MenuTarget = { kind: 'selection' } | { kind: 'board' } | { kind: 'element'; item: ElementSelection } | { kind: 'none' };

export function menuTarget(press: MenuPress): MenuTarget {
  const { selection, board } = press;
  const boards = selectedBoardsOf(selection);
  const whole = boards.includes(board);
  if (spansBoards(selection)) return { kind: whole || press.onSelected() ? 'selection' : 'none' };
  const worked = press.workedIn === board;
  const closed = press.locked || boards.length > 1 || (press.fragment && !worked);
  // A locked element is found in any artboard: its menu unlocks it.
  const item = closed ? null : (press.lockedElement() ?? (worked && !whole ? press.element() : null));
  if (!item) return { kind: whole ? 'selection' : 'board' };
  return elementsIn(selection, board).some((each) => each.tid === item.tid) ? { kind: 'selection' } : { kind: 'element', item };
}
