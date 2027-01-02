/**
 * Placement of the toolbar that floats next to the selection.
 *
 * Across, it is centered over the selection and kept inside the visible
 * stage (see `stripMiddle` for when it stays put instead).
 *
 * The toolbar sits 10px above the selection when there is room between the
 * top of the visible stage and the selection; otherwise 10px below it.
 * When neither fits (a selection taller than the view), it goes where it
 * covers least of the line being typed into: above the caret's line, below
 * it, or pinned to the top or the bottom of the view.
 *
 * A strip that would sit over the selection and hide other words or a picture
 * there goes under it instead, if that is clear (see `clearerSide`).
 *
 * All values are client (viewport) pixels.
 */

import { isTextual, nodeAt, rotationOf, type NodePath, type Slide, type SlideNode } from '@openartifactsai/slides-core';

/** What the placement needs to know. */
export interface FloatingLayout {
  /** Top and bottom of the selection. */
  selTop: number;
  selBottom: number;
  /** The toolbar's height. */
  menuH: number;
  /** The visible band of the stage the toolbar must stay in. */
  bandTop: number;
  bandBottom: number;
  /** The caret's box while typing (read only when needed), or null. */
  caret: () => { top: number; bottom: number; lineTop?: number } | null;
}

/** Where the toolbar goes. */
export interface FloatingPlacement {
  top: number;
  placed: 'above' | 'below';
  /** The toolbar covers part of the selection. */
  overlaps: boolean;
}

/** Gap between the toolbar and the selection (or the caret's line). */
const GAP = 10;
/** Margin inside the band. */
const MARGIN = 8;

/** Places the toolbar vertically. */
export function placeFloatingToolbar(layout: FloatingLayout): FloatingPlacement {
  const highest = layout.bandTop + MARGIN;
  const lowest = Math.max(highest, layout.bandBottom - MARGIN - layout.menuH);

  const above = Math.max(highest, layout.selTop - layout.menuH - GAP);
  if (above + layout.menuH + MARGIN <= layout.selTop) return { top: Math.min(above, lowest), placed: 'above', overlaps: false };

  const below = layout.selBottom + GAP;
  if (below <= lowest) return { top: Math.max(highest, below), placed: 'below', overlaps: false };

  // The selection fills the view: stay clear of the caret's line if possible.
  const caret = layout.caret();
  if (caret === null || caret.top >= highest + layout.menuH + GAP) return { top: highest, placed: 'above', overlaps: true };
  const underCaret = Math.max(highest, caret.bottom + GAP);
  if (underCaret <= lowest) return { top: underCaret, placed: 'below', overlaps: true };

  // How much of [from, caret.bottom] a toolbar at `top` covers.
  const covered = (top: number, from: number): number => Math.max(0, Math.min(top + layout.menuH, caret.bottom) - Math.max(top, from));
  const lineTop = caret.lineTop ?? caret.top;
  const preferTop = (covered(highest, lineTop) - covered(lowest, lineTop) || covered(highest, caret.top) - covered(lowest, caret.top)) <= 0;
  return preferTop ? { top: highest, placed: 'above', overlaps: true } : { top: lowest, placed: 'below', overlaps: true };
}

/** Places the toolbar horizontally: its middle at `middle`, kept 8px inside the band. Returns its left edge. */
export function placeFloatingAcross(middle: number, width: number, bandLeft: number, bandRight: number): number {
  const first = bandLeft + MARGIN;
  const last = Math.max(first, bandRight - MARGIN - width);
  return Math.round(Math.min(last, Math.max(first, middle - width / 2)));
}

/** Where the strip was last put, for one selection. */
export interface StripSpot {
  /** Which selection it was over. */
  key: string;
  /** The selection's left edge and width then. */
  left: number;
  width: number;
  /** The strip's middle then. */
  middle: number;
}

/**
 * Where the strip's middle goes for a selection spanning `left`..`left + width`.
 *
 * Normally over the selection's middle. While the strip is held (the pointer
 * or the focus is on it, one of its menus is open, or the text under it is
 * being typed) it stays for the same selection, so it never slides away from
 * the pointer: a selection that moved takes it along, one that changed size
 * leaves it where it was.
 */
export function stripMiddle(last: StripSpot | null, key: string, left: number, width: number, held: boolean): number {
  if (!held || last === null || last.key !== key) return left + width / 2;
  const resized = Math.abs(width - last.width) >= 0.5;
  return resized ? last.middle : last.middle + left - last.left;
}

/** Top and bottom of something on screen. */
export interface Edges {
  top: number;
  bottom: number;
}

/** A box on screen, client px. */
export interface ScreenBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** What Android's own menu is taken to cover above and below the selected words. */
const MENU_ABOVE = 64;
const MENU_BELOW = 28;

/**
 * How far to move the toolbar at `strip` (down is positive) so that Android's
 * menu around the selected `words` does not cover it: up over the menu, or
 * else down under it, within `room`. A move that still does (`last`) is kept,
 * and with no room either way the toolbar stays.
 */
export function clearAndroidMenu(strip: Edges, words: Edges | null, room: Edges, last: number): number {
  if (words === null || strip.top >= words.top || strip.top === strip.bottom) return 0;
  const menu: Edges = { top: words.top - MENU_ABOVE, bottom: words.bottom + MENU_BELOW };
  const fits = (shift: number): boolean => strip.top + shift >= room.top && strip.bottom + shift <= room.bottom;
  const over = (shift: number): boolean => fits(shift) && strip.bottom + shift <= menu.top;
  const under = (shift: number): boolean => fits(shift) && strip.top + shift >= menu.bottom;
  if ((last <= 0 && over(last)) || under(last)) return last;
  if (strip.bottom <= menu.top) return 0;
  const up = Math.floor(menu.top - strip.bottom);
  const down = Math.ceil(menu.bottom - strip.top);
  return over(up) ? up : under(down) ? down : 0;
}

/** The strip's top under a selection that ends at `bottom`. */
export function underSelection(bottom: number): number {
  return bottom + GAP;
}

/** True when a toolbar of `height` fits under a selection that ends at `bottom`. */
export function sideFits(bottom: number, height: number, band: Pick<ScreenBox, 'bottom'>): boolean {
  return underSelection(bottom) + height <= band.bottom - MARGIN;
}

/** What the side of a selection is chosen by. */
export interface StripSides {
  /** The selection: what hangs from it (a picture's reflection) included. */
  over: ScreenBox;
  band: ScreenBox;
  /** The strip's size. */
  width: number;
  height: number;
  /** The lines of words and the pictures on the slide; those within the selection do not count. */
  words: readonly ScreenBox[];
  pictures: readonly ScreenBox[];
}

/** How far the strip may reach over a line or a picture before it hides it. */
const TOUCH = 3;

/**
 * The side of the selection where the strip hides less: the first of above and
 * below where it fits and hides neither words nor pictures, else the first
 * where it hides no words, else above.
 */
export function clearerSide({ over, band, width, height, words, pictures }: StripSides): 'above' | 'below' {
  const beside = (box: ScreenBox): boolean => box.right < over.left || box.left > over.right;
  const middle = (box: ScreenBox): number => (box.top + box.bottom) / 2;
  const otherWords = words.filter((box) => beside(box) || middle(box) < over.top || middle(box) > over.bottom);
  const otherPictures = pictures.filter((box) => beside(box) || box.bottom < over.top || box.top > over.bottom);

  const left = placeFloatingAcross((over.left + over.right) / 2, width, band.left, band.right);
  const hides = (top: number, boxes: readonly ScreenBox[]): boolean =>
    boxes.some((box) => box.left < left + width && box.right > left && box.top < top + height - TOUCH && box.bottom > top + TOUCH);

  const first = band.top + MARGIN;
  const last = band.bottom - MARGIN - height;
  const high = over.top - GAP - height;
  const roomOver = Math.round(high) >= first;
  const roomUnder = underSelection(over.bottom) <= last;
  const low = Math.max(first, Math.min(underSelection(over.bottom), last));
  // A side without room puts the strip on the other one; `own` says it is where it was asked to be, off the selection.
  const sides = [
    { side: 'above', own: roomOver, top: roomOver ? high : low },
    { side: 'below', own: roomUnder || (!roomOver && over.bottom <= last), top: roomUnder || !roomOver ? low : high },
  ] as const;
  const clear = sides.find(({ own, top }) => own && !hides(top, otherWords) && !hides(top, otherPictures));
  return (clear ?? sides.find(({ top }) => !hides(top, otherWords)))?.side ?? 'above';
}

/** How much of a picture's height its reflection takes under it before it has faded. */
const REFLECTION_REACH = 0.45;

/** How far the reflection of the selected picture reaches under it, for a picture `height` tall on screen. */
export function reflectionUnder(nodes: readonly SlideNode[], height: number): number {
  const picture = nodes.length === 1 ? nodes[0]! : null;
  return picture?.kind === 'image' && picture.reflection && !picture.video && !rotationOf(picture) ? REFLECTION_REACH * height : 0;
}

/**
 * True for a selection whose strip never looks for a clearer side: a table's,
 * and one with text whose last element is a frame of the slide with a height
 * of its own (its words may end far above its foot).
 */
export function keepsSide(slide: Slide, selection: readonly NodePath[]): boolean {
  const nodes = selection.flatMap((path) => nodeAt(slide, path) ?? []);
  if (nodes.length === 1 && nodes[0]!.kind === 'table') return true;
  const last = selection.at(-1);
  if (last?.length !== 1 || !nodes.some(isTextual)) return false;
  const style = nodeAt(slide, last)?.style ?? {};
  return Boolean((style.height && style.height !== 'auto') || (style.top && style.bottom));
}
