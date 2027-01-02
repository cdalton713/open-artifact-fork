/**
 * Which elements stack on top of one another (positioned out of the flow,
 * or drawn inside a graphic), and what that changes: the order the layers
 * list shows siblings in, where a dropped row goes in the source, and how
 * far one step forward or backward reaches.
 *
 * Source order paints later siblings on top, so the list shows stacked
 * siblings last first; siblings in the flow keep their reading order.
 */

import type { CanvasNote } from '@openartifactsai/design-core';
import { elementChildren, type HtmlElement } from '@openartifactsai/dc';

/** Whether an element is positioned out of the flow. */
export type Positioned = (element: HtmlElement) => boolean;
export type Stacked = (element: HtmlElement) => boolean;

/** Positioned elements, everything inside a graphic, and a condition or loop made only of those. */
export function isStacked(element: HtmlElement, positioned: Positioned): boolean {
  for (let up = element.parent; up; up = up.parent) if (up.tag === 'svg') return true;
  if (element.tag !== 'sc-if' && element.tag !== 'sc-for') return positioned(element);
  const children = elementChildren(element);
  return children.length > 0 && children.every((child) => isStacked(child, positioned));
}

/**
 * Siblings (in source order) as the layers list shows them, top row first:
 * the stacked ones written after the first one in the flow, last first; the
 * flow as it reads; then the stacked ones written before it, last first.
 */
export function layerOrder(siblings: readonly HtmlElement[], stacked: Stacked): HtmlElement[] {
  const start = Math.max(0, siblings.findIndex((element) => !stacked(element)));
  const on = siblings.slice(start).filter(stacked).reverse();
  const flow = siblings.filter((element) => !stacked(element));
  return [...on, ...flow, ...siblings.slice(0, start).reverse()];
}

/** A stacked sibling with the flow both before and after it in the source. */
function sandwiched(siblings: readonly HtmlElement[], element: HtmlElement | undefined, stacked: Stacked): boolean {
  if (!element || !stacked(element)) return false;
  const at = siblings.indexOf(element);
  return at >= 0 && siblings.slice(0, at).some((other) => !stacked(other)) && siblings.slice(at + 1).some((other) => !stacked(other));
}

export interface LayerDrop {
  /** The target's siblings, itself among them, in source order. */
  siblings: readonly HtmlElement[];
  dragged: readonly HtmlElement[];
  target: HtmlElement;
  /** The side of the target's row. */
  where: 'before' | 'after';
  stacked: Stacked;
  hidden?: (element: HtmlElement) => boolean;
}

/** A place in the source. */
export interface SourcePlace {
  target: HtmlElement;
  position: 'before' | 'after';
}

/** Where a row dropped beside another goes in the source; `null` when the list could not show it there. */
export function layerDrop({ siblings, dragged, target, where, stacked, hidden }: LayerDrop): SourcePlace | null {
  const shown = layerOrder(siblings, stacked);
  const beside = shown[shown.indexOf(target) + (where === 'before' ? -1 : 1)];
  if (beside && dragged.includes(beside)) return null;
  const others = shown.filter((element) => !dragged.includes(element));
  const flow = others.filter((element) => !stacked(element));
  const own = dragged.filter((element) => siblings.includes(element));
  // Elements in the flow move among the flow as their rows read.
  if (!dragged.every(stacked) && flow.length && (own.length || flow.some((element) => !hidden?.(element)))) {
    return stacked(target) ? null : { target, position: where };
  }
  const slot = others.indexOf(target) + (where === 'after' ? 1 : 0);
  // Below the row of the layer it comes out of, it would still paint above that layer.
  const holder = others.findIndex((element) => dragged.some((inner) => isInside(inner, element)));
  if (holder >= 0 && slot > holder) return null;
  const above = sandwiched(siblings, others[slot - 1], stacked);
  const below = sandwiched(siblings, others[slot], stacked);
  // The places between two runs of the flow are only for what already sits in one.
  if (above && !own.some((element) => sandwiched(siblings, element, stacked))) return null;
  const last = flow[flow.length - 1];
  if (below && !above) return last ? { target: last, position: 'after' } : null;
  if (stacked(target)) return { target, position: where === 'before' ? 'after' : 'before' };
  // Beside a row of the flow: only the two ends of the flow are places for a stacked layer.
  if (where === 'after') return target === last && own.length ? { target: flow[0]!, position: 'before' } : null;
  if (target !== flow[0]) return null;
  const upper = others[slot - 1];
  return upper ? { target: upper, position: 'before' } : { target: last!, position: 'after' };
}

function isInside(inner: HtmlElement, outer: HtmlElement): boolean {
  for (let node = inner.parent; node; node = node.parent) if (node === outer) return true;
  return false;
}

/**
 * The sibling a run of selected siblings moves past in one step. With only
 * stacked layers selected the flow does not count: the run trades places
 * with a stacked sibling right beside it, else stops just short of the next
 * one, or goes to the end when there is none that way.
 */
export function stepNeighbour(siblings: readonly HtmlElement[], run: readonly HtmlElement[], direction: -1 | 1, stacked: Stacked, stackedOnly: boolean): HtmlElement | null {
  const beyond = direction > 0 ? siblings.slice(siblings.indexOf(run[run.length - 1]!) + 1) : siblings.slice(0, siblings.indexOf(run[0]!)).reverse();
  if (!beyond.length) return null;
  if (!stackedOnly) return beyond[0]!;
  const next = beyond.findIndex(stacked);
  if (next === 0) return beyond[0]!;
  return next < 0 ? beyond[beyond.length - 1]! : beyond[next - 1]!;
}

/** Whether the selected siblings are already as far that way as they go; stacked ones do not count for the flow. */
export function atStackEnd(siblings: readonly HtmlElement[], selected: readonly HtmlElement[], direction: -1 | 1, stacked: Stacked): boolean {
  const counted = selected.some(stacked) ? siblings : siblings.filter((element) => !stacked(element));
  const end = direction > 0 ? counted.slice(-selected.length) : counted.slice(0, selected.length);
  return end.every((element) => selected.includes(element));
}

/**
 * The step an arrow key takes for what cannot be nudged: stacked layers go
 * forward with Up and Right; elements in the flow go earlier with Up and Left.
 */
export function arrowStep(dx: number, dy: number, stacked: boolean): -1 | 1 {
  if (stacked) return dx > 0 || dy < 0 ? 1 : -1;
  return dx > 0 || dy > 0 ? 1 : -1;
}

/**
 * The order the layers list shows canvas objects in: newest first, then the
 * sections from the smallest up.
 */
export function noteRowOrder(notes: Readonly<Record<string, CanvasNote>>, ids: readonly string[]): string[] {
  const newest = [...ids].reverse();
  const area = (id: string): number => (notes[id]?.w ?? 0) * (notes[id]?.h ?? 0);
  const section = (id: string): boolean => notes[id]?.kind === 'section';
  return [...newest.filter((id) => !section(id)), ...newest.filter(section).sort((a, b) => area(a) - area(b))];
}

/** A row of the layers list, as a Shift-click range sees it. */
export interface ListRow {
  key: string;
  kind: 'element' | 'board' | 'note';
  /** The artboard of an element's row. */
  board?: string;
  level: number;
  selected: boolean;
}

/**
 * The rows a Shift-click on `target` selects: those of its kind (elements of
 * its artboard only) from the anchor to it, as the list reads, leaving out
 * rows inside one already taken. The anchor is the last row clicked without
 * Shift while it stays selected, else the last selected row of the kind.
 * `null` when there is nothing to reach from.
 */
export function rowRange(rows: readonly ListRow[], anchor: string | null, target: string): ListRow[] | null {
  const to = rows.find((row) => row.key === target);
  if (!to) return null;
  const alike = rows.filter((row) => row.kind === to.kind && (to.kind !== 'element' || row.board === to.board));
  const selected = alike.filter((row) => row.selected);
  const from = selected.find((row) => row.key === anchor) ?? selected.at(-1);
  if (!from) return null;
  const ends = [alike.indexOf(from), alike.indexOf(to)];
  let holder = Infinity;
  return alike.slice(Math.min(...ends), Math.max(...ends) + 1).filter((row) => {
    if (row.level > holder) return false;
    holder = row.level;
    return true;
  });
}
