/**
 * Grouping elements that share a row or a column without pinning them. The
 * new box lays its members out the way the container did, which works only
 * when nothing about them depends on what is left outside the box.
 */

import { isPinned, type SlideNode, type StyleMap } from './model.ts';

/** A container: the slide itself or a box. */
export interface FlowParent {
  style: StyleMap;
  children: readonly SlideNode[];
}

type Edge = 'top' | 'right' | 'bottom' | 'left';

/** The four sides of a `margin` value. */
export function marginEdges(value: string | undefined): Record<Edge, string> {
  const [top = '0px', right = top, bottom = top, left = right] = value?.trim().split(/\s+/) ?? [];
  return { top, right, bottom, left };
}

interface FlexValues {
  grow: number;
  shrink: number;
  /** The base size: a px length, a percentage or `auto`. */
  basis: string;
}

/** What an element does with spare room and with a lack of it. */
export function flexOf(style: StyleMap): FlexValues {
  let values: FlexValues = { grow: 0, shrink: 1, basis: 'auto' };
  const words = style.flex?.trim().split(/\s+/) ?? [];
  if (words[0] === 'none') values = { ...values, shrink: 0 };
  else if (words[0] === 'auto') values = { ...values, grow: 1 };
  else if (words.length) {
    const numbers = words.filter((word) => !Number.isNaN(Number(word))).map(Number);
    values = { grow: numbers[0] ?? 1, shrink: numbers[1] ?? 1, basis: words.find((word) => Number.isNaN(Number(word))) ?? '0px' };
  }
  const own = (value: string | undefined, fallback: number): number => (value === undefined ? fallback : Number(value));
  return { grow: own(style['flex-grow'], values.grow), shrink: own(style['flex-shrink'], values.shrink), basis: style['flex-basis'] ?? values.basis };
}

const inRow = (style: StyleMap): boolean => Boolean(style['flex-direction']?.startsWith('row'));

/** Whether the children at `indices` can become one box in their container with everything staying where it is. */
export function canGroupInFlow(parent: FlowParent, indices: readonly number[]): boolean {
  const { style } = parent;
  if (style.display === 'grid' || style['flex-wrap'] === 'wrap') return false;
  if (style['justify-content']?.startsWith('space-') || style['align-items'] === 'baseline') return false;
  const flowing = parent.children.map((_, i) => i).filter((i) => !isPinned(parent.children[i]!));
  const first = flowing.indexOf(indices[0]!);
  if (first < 0 || indices.some((index, i) => flowing[first + i] !== index)) return false;

  const row = inRow(style);
  const [along, across] = row ? (['width', 'height'] as const) : (['height', 'width'] as const);
  const [alongEdges, acrossEdges] = row
    ? ([['left', 'right'], ['top', 'bottom']] as const)
    : ([['top', 'bottom'], ['left', 'right']] as const);
  const members = indices.map((i) => {
    const own = parent.children[i]!.style;
    return { style: own, flex: flexOf(own), margin: marginEdges(own.margin) };
  });
  if (members.some((m) => alongEdges.some((edge) => m.margin[edge] === 'auto') || m.style[along]?.endsWith('%'))) return false;
  if (style['align-items'] && style['align-items'] !== 'stretch') {
    const placesItself = members.some((m) =>
      (m.style['align-self'] ?? 'auto') !== 'auto' || m.style[across]?.endsWith('%') || acrossEdges.some((edge) => m.margin[edge] === 'auto'));
    if (placesItself) return false;
  }
  if (members.every((m) => m.flex.grow === 0)) return !row || members.every((m) => m.flex.basis === 'auto' || m.flex.shrink === 0);
  return row && members.every((m) =>
    m.flex.grow > 0 && parseFloat(m.flex.basis) === 0 &&
    !m.style['min-width'] && !m.style['max-width'] &&
    Object.values(m.margin).every((edge) => !edge.startsWith('-')));
}

/** The style of the box around those children: the container's direction, alignment and gap, and its share of the spare room. */
export function flowGroupStyle(parent: FlowParent, indices: readonly number[]): StyleMap {
  const { style } = parent;
  const out: StyleMap = {};
  for (const key of ['display', 'flex-direction', 'align-items', 'gap'] as const) {
    if (style[key]) out[key] = style[key];
  }
  const grow = indices.reduce((sum, i) => sum + flexOf(parent.children[i]!.style).grow, 0);
  if (grow > 0) {
    // The gaps inside the box come off the spare room first, as they did outside it.
    const gap = parseFloat(style.gap?.trim().split(/\s+/).at(-1) ?? '0') || 0;
    out.flex = `${Math.round(grow * 100) / 100} 1 ${gap * (indices.length - 1)}px`;
  }
  return out;
}
