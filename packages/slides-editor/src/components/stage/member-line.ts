/** The way a connector, a line or a rule runs across the slide, to show it picked together with other elements. */

import { nodeAt, rotationOf, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { arrowRoom, isStroke, strokeEnds } from '../../lib/multi-resize.ts';
import { drawnConnector } from '../../render/anchors.ts';
import { connectorData, connectorGeometry, type ConnectorPath, type Point } from '../../render/geometry.ts';
import { elementOf, measure, measureBox } from './geometry.ts';
import type { StageContext } from './gestures.ts';

export interface StageLine {
  /** The route, in slide coordinates. */
  route: ConnectorPath;
  /** How far its arrowheads reach, in slide px. */
  reach: number;
}

const turned = (transform: string | undefined): boolean => Boolean(transform && transform !== 'none');

/** The line at `path`, or undefined for an element with a body, and for a line in a box that turns it (its frame shows there). */
export function measureLine(ctx: StageContext, slide: Slide, path: NodePath): StageLine | undefined {
  const node = nodeAt(slide, path);
  const el = elementOf(ctx.root, path);
  if (!node || !el || !isStroke(node)) return undefined;
  if (path.some((_, depth) => depth > 0 && turned(nodeAt(slide, path.slice(0, depth))?.style.transform))) return undefined;
  if (node.kind === 'connector') {
    const at = measure(ctx.root, el, ctx.scale);
    const drawn = connectorGeometry(drawnConnector(el, node), at.w, at.h);
    return { route: { ...drawn, points: drawn.points.map(([x, y]): Point => [at.x + x, at.y + y]) }, reach: arrowRoom({ ...node, headStart: 'none' }) || arrowRoom(node) };
  }
  const box = measureBox(ctx.root, el, ctx.scale, rotationOf(node), turned(node.style.transform));
  const ends = strokeEnds(node, { path, rect: box, rotation: box.rotation });
  return ends ? { route: { points: ends.map(({ x, y }): Point => [x, y]), heads: [] }, reach: 0 } : undefined;
}

/** The path data of a line at a stage zoom. */
export function lineData({ route }: StageLine, scale: number): string {
  return connectorData({ ...route, points: route.points.map(([x, y]): Point => [x * scale, y * scale]) });
}
