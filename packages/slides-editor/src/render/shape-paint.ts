import type { CSSProperties } from 'react';
import { composite, contrastRatio, parseBackground, plainFill, toRgba, type Rgba, type ShapeNode } from '@openartifactsai/slides-core';
import { SHAPE_POLYGONS } from './geometry.ts';

/**
 * How a shape drawn as an SVG paints its gradient: a CSS background cut to
 * the shape, so its angle and center are measured on the shape's own box.
 * Null when the fill is a plain color, which the SVG paints itself.
 */
export function shapeGradientPaint(node: ShapeNode): CSSProperties | null {
  const { background } = node.style;
  const fill = background ? parseBackground(background) : null;
  if (!fill?.ok || !fill.value.gradient) return null;
  const paint: CSSProperties = { position: 'absolute', inset: 0, background };
  if (!node.outline) {
    const corners = (SHAPE_POLYGONS[node.shape] ?? '').split(' ').map((corner) => corner.split(',').map((n) => `${n}%`).join(' '));
    return { ...paint, clipPath: `polygon(${corners.join(', ')})` };
  }
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none"><path d="${node.outline}"/></svg>`;
  return { ...paint, mask: `url("data:image/svg+xml,${encodeURIComponent(drawing)}") 0 0 / 100% 100% no-repeat` };
}

const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };

/** The color of a shape's words that have none of their own, by its fill (a gradient's middle stop) over the slide's background. */
export function shapeInk(fill?: string, background?: string): string {
  const under = composite(toRgba(plainFill(background) ?? '') ?? WHITE, WHITE);
  const top = toRgba(plainFill(fill) ?? '');
  const surface = top ? composite(top, under) : under;
  return contrastRatio(WHITE, surface) >= contrastRatio(BLACK, surface) ? '#fff' : '#000';
}
