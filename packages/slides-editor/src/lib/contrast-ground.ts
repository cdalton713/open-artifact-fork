/** What words and icons stand on: the one color painted behind them, or that there is no telling. */

import {
  allRuns, composite, inPaintOrder, isPinned, nodeAt, parseBackground, parseShadows, pinnedRectOf, rotationOf, SLIDE_HEIGHT, SLIDE_WIDTH, toRgba,
  type NodePath, type Rect, type Rgba, type Slide, type SlideNode, type StyleMap,
} from '@openartifactsai/slides-core';

export interface Ground {
  color: Rgba;
  /** What painted it: the page, the element itself, a group it is in, or a box that lies under it. */
  from: 'page' | 'self' | 'group' | 'box';
}

/** Where the node at `path` is drawn, in slide px; null when it is not on the stage. */
export type Locate = (path: NodePath) => Rect | null;

const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };
/** Alpha from which a color hides what is under it, and under which it does not show. */
const SOLID = 0.98;
const CLEAR = 0.02;
/** How far, in px, a drawn box may miss an edge of the words and still count as behind all of them. */
const SLACK = 1;

const touch = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const holds = (outer: Rect, inner: Rect): boolean =>
  outer.x <= inner.x + SLACK && outer.y <= inner.y + SLACK && outer.x + outer.w >= inner.x + inner.w - SLACK && outer.y + outer.h >= inner.y + inner.h - SLACK;
const grown = (rect: Rect, by: number): Rect => ({ x: rect.x - by, y: rect.y - by, w: rect.w + 2 * by, h: rect.h + 2 * by });

/** Whether a style changes the colors of all it is on. */
function altersColors(style: StyleMap): boolean {
  const blend = style['mix-blend-mode'];
  return Number(style.opacity ?? 1) < 1 || isSet(style.filter) || isSet(style['backdrop-filter']) || (blend !== undefined && blend !== 'normal');
}

const isSet = (value: string | undefined): boolean => value !== undefined && value !== 'none';

function shadowsOf(style: StyleMap): { inset: boolean; reach: number } {
  const read = isSet(style['box-shadow']) ? parseShadows(style['box-shadow']!) : null;
  const shadows = read?.ok ? read.value.filter((shadow) => (toRgba(shadow.color)?.a ?? 1) > CLEAR) : [];
  const outer = shadows.filter((shadow) => !shadow.inset).map(({ x, y, blur, spread }) => blur + Math.max(spread, 0) + Math.max(x, -x, y, -y));
  return { inset: outer.length < shadows.length, reach: Math.max(0, ...outer) };
}

/** What a node itself paints over its box: a color, something with no one color, or nothing. */
function paintOf(node: SlideNode): Rgba | 'mixed' | null {
  if (node.kind === 'image' || node.kind === 'svg' || node.kind === 'embed' || node.kind === 'table' || node.kind === 'chart') return 'mixed';
  if (node.kind === 'shape' && (node.outline || (node.shape !== 'rect' && node.shape !== 'rounded'))) return 'mixed';
  return fillOf(node.style);
}

function fillOf(style: StyleMap): Rgba | 'mixed' | null {
  if (shadowsOf(style).inset) return 'mixed';
  if (!style.background || style['background-clip'] === 'text') return null;
  const parsed = parseBackground(style.background);
  if (!parsed.ok) return null;
  if (parsed.value.gradient || parsed.value.image) return 'mixed';
  const color = parsed.value.color ? toRgba(parsed.value.color) : null;
  return color && color.a > CLEAR ? color : null;
}

/** Whether a node or a part of it paints anything words could stand on. */
function paintsAnything(node: SlideNode): boolean {
  return paintOf(node) !== null || shadowsOf(node.style).reach > 0 || (node.kind === 'box' && node.children.some(paintsAnything));
}

interface Layer {
  node: SlideNode;
  path: NodePath;
  paint: Rgba | 'mixed' | null;
  /** How far its shadow reaches past its box, in px. */
  shadow: number;
}

/** Where a node's own styles put it when the stage does not say. */
function placed(slide: Slide, path: NodePath): Rect | null {
  let at = { x: 0, y: 0 };
  let rect: Rect | null = null;
  for (let depth = 1; depth <= path.length; depth++) {
    const node = nodeAt(slide, path.slice(0, depth));
    const own = node && isPinned(node) ? pinnedRectOf(node) : null;
    if (!own) return null;
    rect = { ...own, x: own.x + at.x, y: own.y + at.y };
    at = rect;
  }
  return rect;
}

/** All a slide paints, in the order it is painted. A part whose colors are altered is one layer with no one color. */
function layersOf(slide: Slide, chain: readonly SlideNode[]): Layer[] {
  const layers: Layer[] = [];
  const add = (nodes: readonly SlideNode[], base: NodePath): void => {
    for (const { child: node, index } of inPaintOrder(nodes)) {
      const path = [...base, index];
      const holdsWords = chain.includes(node);
      const whole = !holdsWords && (altersColors(node.style) || rotationOf(node) !== 0);
      const paint = holdsWords ? fillOf(node.style) : !whole ? paintOf(node) : paintsAnything(node) ? 'mixed' : null;
      layers.push({ node, path, paint, shadow: shadowsOf(node.style).reach });
      if (node.kind === 'box' && !whole) add(node.children, path);
    }
  };
  add(slide.children, []);
  return layers;
}

/** The part of the slide the words of `node` take: lines that do not wrap may run on across the page. */
function areaOf(node: SlideNode, rect: Rect | null): Rect {
  const page = { x: 0, y: 0, w: SLIDE_WIDTH, h: SLIDE_HEIGHT };
  if (!rect) return page;
  return node.style['white-space'] === 'nowrap' ? { ...rect, x: 0, w: SLIDE_WIDTH } : rect;
}

/**
 * The color behind the element at `path`; null when there is no one color, or something over it, a filter or a shadow
 * changes how it looks. `fill` false leaves out what the element paints itself.
 */
export function groundUnder(slide: Slide, path: NodePath, { locate, fill = true }: { locate: Locate; fill?: boolean }): Ground | null {
  const chain = path.flatMap((_, depth) => nodeAt(slide, path.slice(0, depth + 1)) ?? []);
  const node = chain[path.length - 1];
  if (!node || chain.some((link) => altersColors(link.style) || isSet(link.style['text-shadow']))) return null;
  const page = fillOf(slide.style);
  let ground: Ground | null = page === 'mixed' ? null : { color: page ? composite(page, WHITE) : WHITE, from: 'page' };
  let above = false;
  const rectOf = (at: NodePath): Rect | null => locate(at) ?? placed(slide, at);
  const area = areaOf(node, rectOf(path));
  for (const layer of layersOf(slide, chain)) {
    const { paint, shadow } = layer;
    if (layer.node === node) {
      if (paint === 'mixed') ground = null;
      else if (paint && fill) ground = laidOver(ground, paint, 'self');
      above = true;
      continue;
    }
    if (chain.includes(layer.node)) {
      if (paint === 'mixed') ground = null;
      else if (paint) ground = laidOver(ground, paint, 'group');
      continue;
    }
    if (!paint && shadow === 0) continue;
    const rect = rectOf(layer.path);
    if (rect && !touch(grown(rect, shadow), area)) continue;
    if (above) {
      const hides = paint !== null && paint !== 'mixed' && paint.a >= SOLID && shadow === 0;
      if (!hides) return null;
      continue;
    }
    ground = paint && paint !== 'mixed' && rect && holds(rect, area) ? laidOver(ground, paint, 'box') : null;
  }
  return ground;
}

function laidOver(ground: Ground | null, paint: Rgba, from: Ground['from']): Ground | null {
  if (paint.a >= SOLID) return { color: { ...paint, a: 1 }, from };
  return ground && { color: composite(paint, ground.color), from };
}

/** Whether some words of a node have a color or a highlight of their own, so that the node's color says little about them. */
export function hasOwnInk(node: SlideNode): boolean {
  if (node.kind === 'textbox' && new Set(node.blocks.map((block) => block.style.color)).size > 1) return true;
  return allRuns(node).some(({ marks }) => marks?.color !== undefined || (toRgba(marks?.look?.background ?? '')?.a ?? 0) > 0);
}
