/** The picture that goes along with a copy: whether there is one, what it shows and how large it is. */

import {
  countElements,
  isPinned,
  isTextual,
  nodeText,
  pinnedRectOf,
  readPx,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type ImageNode,
  type NodePath,
  type Rect,
  type Slide,
  type SlideNode,
} from '@openartifactsai/slides-core';
import { isCodeFrame } from './frame-picture.ts';
import type { Size } from './free-spot.ts';

/** The longest side of a picture copied straight from its file. */
const LONGEST_SIDE = 4096;
/** Decoration beside words: anything with a side no longer than this. */
const SMALL = 16;
/** Slide px left around copied objects, for what they draw outside their boxes. */
const MARGIN = 24;
/** Copied objects are drawn larger than on the slide, up to this long and twice their size. */
const DRAWN_SIDE = 2000;

const holds = (node: SlideNode, test: (node: SlideNode) => boolean): boolean => test(node) || (node.kind === 'box' && node.children.some((child) => holds(child, test)));
const anyHolds = (nodes: readonly SlideNode[], test: (node: SlideNode) => boolean): boolean => nodes.some((node) => holds(node, test));

const isWords = (node: SlideNode): boolean =>
  node.kind === 'table' || node.kind === 'chart' || ((isTextual(node) || node.kind === 'shape') && nodeText(node).trim() !== '');

function isDrawn(node: SlideNode): boolean {
  switch (node.kind) {
    case 'shape':
    case 'connector':
    case 'rule':
    case 'image':
    case 'svg':
    case 'icon':
    case 'embed':
      return true;
    case 'box':
    case 'text':
    case 'list':
    case 'textbox':
      return node.style.background !== undefined && !holds(node, isWords);
    default:
      return false;
  }
}

function isDecoration(node: SlideNode): boolean {
  if (node.kind === 'connector') return false;
  if (node.kind === 'icon' || node.kind === 'rule' || (node.kind === 'shape' && node.shape === 'line')) return true;
  return (['width', 'height', 'max-width', 'max-height'] as const).some((side) => (readPx(node.style[side]) ?? Infinity) <= SMALL);
}

/** Whether a copy of `nodes` carries a picture: something in them is drawn, and it is more than decoration beside words. */
export function hasPicture(nodes: readonly SlideNode[]): boolean {
  const besideWords = anyHolds(nodes, isWords);
  return anyHolds(nodes, (node) => isDrawn(node) && !(besideWords && isDecoration(node)));
}

const isVectorFile = (src: string | undefined): boolean => src !== undefined && (src.startsWith('data:image/svg') || src.toLowerCase().endsWith('.svg'));

/** Whether the picture of `nodes` has no page behind them. `address`: where a source is served from. */
export function isSeeThrough(nodes: readonly SlideNode[], address: (src: string) => string): boolean {
  return !anyHolds(nodes, (node) => isWords(node) || node.kind === 'embed' || (node.kind === 'image' && node.src !== undefined && address(node.src).startsWith('data:image/svg')));
}

/** Whether `nodes` draw letters, for which a picture has to bring the deck's typefaces. */
export const holdsLetters = (nodes: readonly SlideNode[]): boolean => anyHolds(nodes, (node) => isWords(node) || node.kind === 'svg');

/** How long, in ms, a copy waits for its picture. One that takes the place of the words may take its time. */
export function pictureWait(pageFocused: boolean, besideWords: boolean): number {
  if (!pageFocused) return 2000;
  return besideWords ? 4000 : Infinity;
}

/** Whether a picture looks on the slide as its file does, once cropped. `address`: where the file is loaded from. */
export function looksLikeFile(node: ImageNode, address: string): boolean {
  const changed = node.video ?? node.flip ?? node.outline ?? node.reflection ?? node.contactShadow ?? node.crop?.down;
  return changed === undefined && node.style['object-fit'] !== 'fill' && !isVectorFile(address);
}

/** The part of a picture's file its frame shows, in the file's px, and the size to copy it at. */
export function shownPart(node: ImageNode, frame: Size, file: Size): { from: Rect; w: number; h: number } {
  const from: Rect = { x: 0, y: 0, ...file };
  if ((node.style['object-fit'] ?? 'cover') === 'cover') {
    const { zoom, x, y } = node.crop ?? { zoom: 1, x: 50, y: 50 };
    const scale = Math.max((frame.w * zoom) / file.w, (frame.h * zoom) / file.h);
    from.w = frame.w / scale;
    from.h = frame.h / scale;
    from.x = ((file.w - from.w) * x) / 100;
    from.y = ((file.h - from.h) * y) / 100;
  }
  const longest = Math.max(from.w, from.h);
  const pixels = (side: number): number => Math.round(longest > LONGEST_SIDE ? (side / longest) * LONGEST_SIDE : side) || 1;
  return { from, w: pixels(from.w), h: pixels(from.h) };
}

/** The area of the slide that shows everything in `boxes`; null when none of it is on the slide. */
export function pictureArea(boxes: readonly Rect[]): Rect | null {
  const drawn = boxes.filter((box) => box.w + box.h > 0);
  const x = Math.max(0, Math.min(...drawn.map((box) => box.x)) - MARGIN);
  const y = Math.max(0, Math.min(...drawn.map((box) => box.y)) - MARGIN);
  const w = Math.min(SLIDE_WIDTH, Math.max(...drawn.map((box) => box.x + box.w)) + MARGIN) - x;
  const h = Math.min(SLIDE_HEIGHT, Math.max(...drawn.map((box) => box.y + box.h)) + MARGIN) - y;
  return w >= 1 && h >= 1 ? { x, y, w, h } : null;
}

/** Pixels per slide px for a picture of `area`. */
export const pictureScale = (area: Size): number => Math.min(2, Math.max(1, DRAWN_SIDE / Math.max(area.w, area.h)));

function isPaper(node: SlideNode): boolean {
  const rect = node.kind === 'box' && countElements(node.children) === 0 ? pinnedRectOf(node) : null;
  return rect !== null && rect.x <= 0 && rect.y <= 0 && rect.x + rect.w >= SLIDE_WIDTH && rect.y + rect.h >= SLIDE_HEIGHT;
}

/** The slide with what a picture of `paths` is drawn from. */
export interface PictureSlide {
  slide: Slide;
  /** Where the copied objects are on it. */
  paths: NodePath[];
  /** Where the empty boxes that paint the whole page are on it, for a picture with the page behind. */
  paper: NodePath[];
  /** The place on the whole slide of each child left. */
  places: number[];
}

/** Leaves out the placed objects a picture of `paths` does not show. What is laid out in the page stays, as its places depend on it, and a code frame may draw around any words. */
export function pictureSlide(slide: Slide, paths: readonly NodePath[], seeThrough: boolean): PictureSlide {
  const wanted = new Set(paths.map((path) => path[0]));
  const needsAll = anyHolds(slide.children.filter((_, i) => wanted.has(i)), isCodeFrame);
  const isBehind = (node: SlideNode, i: number): boolean => !seeThrough && !wanted.has(i) && isPinned(node) && isPaper(node);
  const places = slide.children.flatMap((node, i) => (needsAll || wanted.has(i) || !isPinned(node) || isBehind(node, i) ? [i] : []));
  return {
    slide: { ...slide, children: places.map((i) => slide.children[i]!) },
    paths: paths.map(([top, ...rest]) => [places.indexOf(top!), ...rest]),
    paper: places.flatMap((place, i) => (isBehind(slide.children[place]!, place) ? [[i]] : [])),
    places,
  };
}
