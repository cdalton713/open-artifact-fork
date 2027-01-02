/** What a copied object looked like where it came from: its drawn size and the colour it stood on. */
import { SLIDE_HEIGHT, SLIDE_WIDTH, isPinned, isTextual, patchStyle, pinnedRectOf, type NodePath, type Rect, type Slide, type SlideNode, type StyleMap } from '@openartifactsai/slides-core';
import { alphaOf, contrast, hexOf } from '../services/theme/color.ts';
import type { Size } from './free-spot.ts';

const LARGEST_SIDE = 4096;
const READABLE = 3;
const PICTURES: ReadonlySet<SlideNode['kind']> = new Set(['image', 'svg', 'embed', 'shape']);

/** The sizes a clipboard names, one per object; null where it names none that can be used. */
export function readSizes(value: unknown, count: number): (Size | null)[] {
  const listed: unknown[] = Array.isArray(value) ? value : [];
  const side = (n: unknown): n is number => typeof n === 'number' && n > 0 && n <= LARGEST_SIDE;
  return Array.from({ length: count }, (_, i) => {
    const size = listed[i];
    if (typeof size !== 'object' || size === null || !('w' in size) || !('h' in size)) return null;
    return side(size.w) && side(size.h) ? { w: size.w, h: size.h } : null;
  });
}

function solid(style: StyleMap): string | undefined {
  const paint = style.background;
  if (paint === undefined || alphaOf(paint) <= 0.5) return undefined;
  return hexOf(paint) ?? undefined;
}

const partsOf = (node: SlideNode): readonly SlideNode[] => (node.kind === 'box' ? node.children : []);
const isBlended = (style: StyleMap): boolean => Number(style.opacity ?? 1) < 1;
const hasImagePaint = (style: StyleMap): boolean => /(?:gradient|url)\(/i.test(style.background ?? '') && style['background-clip'] !== 'text';

/** Whether a node hides what is under it. */
function covers(node: SlideNode): boolean {
  if (isBlended(node.style)) return false;
  return PICTURES.has(node.kind) || hasImagePaint(node.style) || solid(node.style) !== undefined;
}

/** Whether a node or a part of it hides what is under it. */
export function holdsCover(node: SlideNode): boolean {
  return covers(node) || (!isBlended(node.style) && partsOf(node).some(holdsCover));
}

function paints(node: SlideNode): boolean {
  const { background } = node.style;
  return (
    PICTURES.has(node.kind) || node.kind === 'table' || node.kind === 'chart' ||
    (background !== undefined && background !== 'none' && alphaOf(background) > 0) ||
    node.style['box-shadow'] !== undefined || partsOf(node).some(paints)
  );
}

/** The one colour a slide stands on, or undefined when pictures, gradients or bands of colour make it up. */
export function flatGround(slide: Slide): string | undefined {
  const paper = slide.style.background ?? '#ffffff';
  let ground = alphaOf(paper) === 1 ? (hexOf(paper) ?? undefined) : undefined;
  let across = 0;
  let down = 0;
  for (const node of slide.children) {
    if (!paints(node)) continue;
    const rect = isPinned(node) ? pinnedRectOf(node) : null;
    if (!rect) continue;
    const wide = rect.x <= 0 && rect.x + rect.w >= SLIDE_WIDTH;
    const tall = rect.y <= 0 && rect.y + rect.h >= SLIDE_HEIGHT;
    if (wide && tall) {
      const plain = node.kind === 'box' && !isBlended(node.style) && node.style.transform === undefined && !node.children.some(paints);
      ground = plain && alphaOf(node.style.background ?? '') === 1 ? (hexOf(node.style.background ?? '') ?? undefined) : undefined;
      continue;
    }
    if (rect.h >= SLIDE_HEIGHT) across += rect.w;
    if (rect.w >= SLIDE_WIDTH) down += rect.h;
    if (across >= SLIDE_WIDTH || down >= SLIDE_HEIGHT) ground = undefined;
  }
  return ground;
}

/** The words and charts in `node` that stand on nothing of its own, each with the colour it is written in. */
export function* bareWords(node: SlideNode, inherited?: string): Generator<[SlideNode, string]> {
  if (covers(node) || isBlended(node.style)) return;
  const color = node.style.color ?? inherited;
  if (isTextual(node) || node.kind === 'chart') {
    const hex = color === undefined || node.style['background-clip'] === 'text' ? null : hexOf(color);
    if (hex) yield [node, hex];
    return;
  }
  const children = partsOf(node);
  for (const child of children) if (!isPinned(child)) yield* bareWords(child, color);
  if (children.some((child) => !isPinned(child) && holdsCover(child))) return;
  for (const child of children) {
    if (!isPinned(child)) continue;
    if (holdsCover(child)) return;
    yield* bareWords(child, color);
  }
}

interface Patch {
  box: Rect;
  /** Its one colour; undefined for a picture, a gradient or a table. */
  fill?: string;
  /** The colours a table's cells put under what is over it. */
  cells?: string[];
}

/** What `node` paints for objects above it to stand on. `box` is where it is drawn, `locate` where its parts are. */
function patches(node: SlideNode, box: Rect | null, path: NodePath, locate?: (path: NodePath) => Rect | null): Patch[] {
  const at = locate?.(path) ?? box;
  if (!at) return [];
  const own: Patch[] = [];
  if (node.kind === 'table') {
    const cells = node.rows.flatMap((row) => [row.style, ...row.cells.map((cell) => cell.style)]);
    own.push({ box: at, cells: [node.style, ...cells].flatMap((style) => solid(style) ?? []) });
  } else if (covers(node)) {
    own.push({ box: at, fill: PICTURES.has(node.kind) && node.kind !== 'shape' ? undefined : solid(node.style) });
  }
  return [...own, ...partsOf(node).flatMap((child, i) => patches(child, at, [...path, i], locate))];
}

const touch = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function paintWords(node: SlideNode, faded: ReadonlySet<SlideNode>, color: string): SlideNode {
  if (faded.has(node)) return { ...node, style: patchStyle(node.style, { color }) } as SlideNode;
  if (node.kind !== 'box') return node;
  return { ...node, children: node.children.map((child) => paintWords(child, faded, color)) };
}

/** The colour words take on `slide`: the most readable one its words already have, else its own text colour. */
function wordColor(slide: Slide, ground: string): string {
  const used = slide.children
    .flatMap((node) => [...bareWords(node)])
    .filter(([node, color]) => node.kind !== 'chart' && contrast(color, ground) >= READABLE)
    .sort(([, a], [, b]) => contrast(b, ground) - contrast(a, ground));
  if (used[0]) return used[0][1];
  return defaultInk(slide, [ground]);
}

/** The colour of a slide's plain words on `grounds`: its own where it can be read there, else black or white. */
export function defaultInk(slide: Slide, grounds: readonly string[]): string {
  const worst = (color: string): number => Math.min(...grounds.map((ground) => contrast(color, ground)));
  const own = hexOf(slide.style.color ?? '#000000');
  if (own && worst(own) >= READABLE) return own;
  return worst('#ffffff') > worst('#000000') ? '#ffffff' : '#000000';
}

/**
 * Objects brought to `slide` from a slide of another colour: words and charts
 * that could be read there and cannot be read here take this slide's colour.
 */
export function readableHere(slide: Slide, nodes: readonly SlideNode[], from: string | undefined, locate?: (path: NodePath) => Rect | null): SlideNode[] {
  const ground = flatGround(slide);
  const source = from === undefined ? null : hexOf(from);
  if (ground === undefined || source === null) return [...nodes];
  const color = wordColor(slide, ground);
  const under = slide.children.flatMap((node, i) => patches(node, pinnedRectOf(node), [i], locate));
  return nodes.map((node) => {
    const box = pinnedRectOf(node);
    const beneath = box ? under.filter((patch) => touch(patch.box, box)) : [];
    const faded = new Set<SlideNode>();
    for (const [words, ink] of bareWords(node)) {
      const grounds = [ground, ...beneath.flatMap((patch) => (words.kind === 'chart' && patch.cells) || [patch.fill])];
      if (contrast(ink, source) >= READABLE && grounds.every((on) => on !== undefined && contrast(ink, on) < READABLE)) faded.add(words);
    }
    under.push(...patches(node, box, []));
    return faded.size ? paintWords(node, faded, color) : node;
  });
}
