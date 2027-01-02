/** What the box of an element takes: which pictures have none, whether a fill can go, and what its corners are written as. */
import type { SlideNode } from '@openartifactsai/slides-core';
import { parseStroke } from '../render/geometry.ts';

/** A picture cut to an outline: a border or rounded corners would be cut away with the rest of its box. */
export const isOutlinedPicture = (node: SlideNode): boolean => node.kind === 'image' && node.outline !== undefined;

const isFilled = (node: SlideNode): boolean => node.style.background !== undefined && node.style.background !== 'transparent';
const isStroked = (node: SlideNode): boolean => parseStroke(node.style.border) !== undefined;

/** Whether an element is still seen once its fill is gone. A shape with no stroke is drawn by its fill alone. */
export const canLoseFill = (node: SlideNode): boolean => isFilled(node) && (node.kind !== 'shape' || isStroked(node));

/**
 * What can be done about the fill of the selected elements: 'none' has one, it can go ('removable'), or the shape
 * selected last speaks for shapes of which none would be left to see ('needed').
 */
export function fillState(nodes: readonly SlideNode[]): 'none' | 'removable' | 'needed' {
  if (!nodes.some(isFilled)) return 'none';
  return nodes.at(-1)!.kind !== 'shape' || nodes.some((node) => node.kind === 'shape' && canLoseFill(node)) ? 'removable' : 'needed';
}

/** Four corner radii as a `border-radius`. Corners that differ stop at `partMax`; where that makes them equal, the least one given is meant. */
export function cornersCss(corners: readonly number[], unit: 'px' | '%', partMax: number): string {
  const same = (values: readonly number[]): boolean => values.every((value) => value === values[0]);
  const one = (value: number): string => (value ? `${value}${unit}` : '');
  if (same(corners)) return one(corners[0] ?? 0);
  const held = corners.map((corner) => Math.min(corner, partMax));
  return same(held) ? one(Math.min(...corners)) : held.map((corner) => `${corner}${unit}`).join(' ');
}
