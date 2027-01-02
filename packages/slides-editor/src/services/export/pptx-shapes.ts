/**
 * How shapes and connectors go into a PowerPoint file: which connectors
 * PowerPoint can draw itself, which shapes their ends rest on, and how much
 * room a shape drawn as a picture needs. Pure, over measured boxes and points.
 */

import type { ConnectorHeadSize } from '@openartifactsai/slides-core';
import type { ArrowHead, Point } from '../../render/geometry.ts';
import type { ArrowSize, ConnectorElement, ConnectorEnd, Line, SlideElement } from './ooxml.ts';

/** px per inch of a slide 13.333 in wide. */
const INCH = 144;
/** Lines thinner than this take arrowheads of this width's size, pt. */
const THINNEST_ARROW = 2.5;
/** Most pixels along the longer side of a shape drawn as a picture. */
const LONGEST_PICTURE = 2048;

/** Arrowheads are 2, 3 or 5 line widths large; the squares of the sizes halfway between them. */
function arrowStep(size: number, lineWidth: number): 'sm' | 'med' | 'lg' {
  const points = lineWidth / 2;
  const square = ((size * points) / Math.max(THINNEST_ARROW, points)) ** 2;
  return square < 6 ? 'sm' : square < 15 ? 'med' : 'lg';
}

/** The nearest arrowhead size to one written in line widths. */
export function arrowSize(size: ConnectorHeadSize | undefined, lineWidth: number): ArrowSize | undefined {
  return size && { width: arrowStep(size.width, lineWidth), length: arrowStep(size.length, lineWidth) };
}

/**
 * The dash and ends of a line drawn along a path. The canvas rounds its
 * dashes into their gaps, which the short office dashes already allow for,
 * so a dashed line ends flat here.
 */
export function lineDash(style: string | undefined, pattern: readonly number[] | undefined): Pick<Line, 'dash' | 'pattern' | 'round' | 'cap'> {
  if (pattern?.length) return { pattern, round: true, cap: 'flat' };
  if (style === 'dashed') return { dash: 'shortDash', round: true, cap: 'flat' };
  if (style === 'dotted') return { dash: 'dot', round: true, cap: 'flat' };
  return { dash: 'solid', round: true };
}

type ConnectorFrame = Pick<ConnectorElement, 'box' | 'flipH' | 'flipV' | 'run'>;

/**
 * The connector that draws a straight route or one of right angles, from its
 * points in slide px. Office connectors set off to the right and then turn
 * down; the others are that one mirrored, or on its side when the route sets
 * off up or down. Null when none runs that way.
 */
export function connectorFrame(route: readonly Point[]): ConnectorFrame | null {
  const start = route[0];
  const next = route[1];
  const end = route[route.length - 1];
  if (!start || !next || !end || route.length > 4) return null;
  const across = end[0] - start[0];
  const down = end[1] - start[1];
  const upright = route.length > 2 && Math.abs(next[0] - start[0]) < 0.01;
  const [forward, sideways] = upright ? [down, -across] : [across, down];
  if (route.length > 2 && (forward === 0 || sideways === 0)) return null;
  const w = Math.abs(forward);
  const h = Math.abs(sideways);
  return {
    box: { x: (start[0] + end[0] - w) / 2, y: (start[1] + end[1] - h) / 2, w, h, rot: upright ? 90 : undefined },
    flipH: forward < 0 || undefined,
    flipV: sideways < 0 || undefined,
    run:
      route.length === 4
        ? { kind: 'step', at: (upright ? next[1] - start[1] : next[0] - start[0]) / forward }
        : { kind: route.length === 3 ? 'corner' : 'straight' },
  };
}

/** The sides connectors attach to, in the order of a shape's connection sites. */
const SIDES: readonly Point[] = [[0, -1], [-1, 0], [0, 1], [1, 0]];

/** Connection sites from one side to the next, for the shapes connectors attach to. */
const SITE_STEPS: Record<string, number> = { rect: 1, roundRect: 1, diamond: 1, ellipse: 2 };

/** The front shape an end of a connector rests on: at the middle of one of its sides, and leaving it outward towards `next`. */
export function connectorEnd(elements: readonly SlideElement[], end: Point, next: Point): ConnectorEnd | undefined {
  for (let element = elements.length - 1; element >= 0; element--) {
    const shape = elements[element]!;
    if (shape.type !== 'shape' || shape.box.rot || !('preset' in shape.geometry)) continue;
    if (shape.fill.type === 'none' && !shape.line) continue;
    const { x, y, w, h } = shape.box;
    const side = SIDES.findIndex(([ox, oy]) => {
      const gapX = x + (w * (1 + ox)) / 2 - end[0];
      const gapY = y + (h * (1 + oy)) / 2 - end[1];
      const leaves = (next[0] - end[0]) * ox + (next[1] - end[1]) * oy > 0;
      return leaves && Math.abs(gapX * ox + gapY * oy) <= 0.04 * INCH && Math.abs(gapX * oy) + Math.abs(gapY * ox) <= 0.01 * INCH;
    });
    if (side >= 0) return { element, site: side * SITE_STEPS[shape.geometry.preset]! };
  }
  return undefined;
}

/** Attaches connectors to the shapes their ends rest on, once every element of the slide is placed. */
export function attachConnectors(elements: readonly SlideElement[], routes: ReadonlyMap<ConnectorElement, readonly Point[]>): void {
  for (const [connector, route] of routes) {
    connector.start = connectorEnd(elements, route[0]!, route[1]!);
    connector.end = connectorEnd(elements, route[route.length - 1]!, route[route.length - 2]!);
  }
}

/** How far paths written in percent of a box reach outside it, px. */
export function outlineOverhang(paths: readonly string[], width: number, height: number): number {
  let overhang = 0;
  for (const path of paths) {
    const numbers = (path.match(/-?[\d.]+/g) ?? []).map(Number);
    numbers.forEach((value, i) => {
      overhang = Math.max(overhang, (Math.max(-value, value - 100) / 100) * (i % 2 ? height : width));
    });
  }
  return overhang;
}

/** Room around a shape drawn as a picture, so neither a thick outline nor what reaches past its box is cut off. */
export function shapeOutset(shape: { outline?: string; lines?: readonly string[] }, stroke: number, width: number, height: number): number {
  return Math.ceil(stroke / 2 + outlineOverhang([...(shape.outline ? [shape.outline] : []), ...(shape.lines ?? [])], width, height));
}

/** Room around a connector drawn as a picture: how far its ends, turns and arrowheads reach outside its box. */
export function connectorOutset(points: readonly Point[], heads: readonly ArrowHead[], headSize: ConnectorHeadSize | undefined, stroke: number, width: number, height: number): number {
  const reach = heads.length ? Math.max(headSize?.width ?? 0, headSize?.length ?? 0, 4) * stroke : 0;
  const beyond = points.reduce((most, [x, y]) => Math.max(most, -x, -y, x - width, y - height), 0);
  return Math.ceil(beyond + reach + stroke / 2);
}

/** Pixels per slide px of a shape drawn as a picture. */
export function pictureScale(width: number, height: number): number {
  return Math.min(2, LONGEST_PICTURE / Math.max(width, height, 1));
}
