/**
 * What Safari prints wrongly: a gradient that lets something through comes out solid, a conic one or a mask not at all. As
 * a picture each of them is printed as it looks.
 */

import type { TransitionLog } from '../page/transition-log.ts';
import { hasText, isAppleBrowser } from './boxes.ts';
import { isFaint } from './colors.ts';
import { fillsLetters, isPattern, letterColor, letterColors, PSEUDO, writePlain } from './gradient-text.ts';
import { paintStill, type Paint } from './still-paint.ts';
import { Changes, tried } from './undo.ts';

const SVG = 'http://www.w3.org/2000/svg';
const HTML = 'http://www.w3.org/1999/xhtml';
/** What draws a shape or a box as a picture, though it changes nothing about it. */
const SAME = '<feMerge><feMergeNode/></feMerge>';
const FILTER_ID = 'oa-print-as-picture';

const MOST_ELEMENTS = 20_000;
const MOST_PICTURES = 300;
/** When the pictures are loaded: at once, and again when the layout for paper has been made. */
const LOAD_AT_MS = [0, 300];

/** Writes a computed `background-image` with each of its gradients changed. */
function mapGradients(image: string, change: (gradient: string) => string): string {
  let written = '';
  let from = 0;
  for (const { index } of image.matchAll(/[a-z-]+-gradient\(/g)) {
    if (index < from) continue;
    // Up to the bracket that closes it: its colours have brackets of their own.
    let [at, open] = [image.indexOf('(', index) + 1, 1];
    for (; open > 0 && at < image.length; at++) open += image[at] === '(' ? 1 : image[at] === ')' ? -1 : 0;
    written += image.slice(from, index) + change(image.slice(index, at));
    from = at;
  }
  return written + image.slice(from);
}
const letsThrough = (css: string): boolean => css.includes('rgba') || css.includes('transparent') || css.includes('/ ');

const escaped = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

/** A box with these declarations as a CSS picture. */
function pictureOf(declarations: string): string {
  const box = `<div style="${escaped(`box-sizing:border-box;height:100%;${declarations}`)}"/>`;
  const filter = `<filter id="same" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">${SAME}</filter>`;
  const svg = `<svg xmlns="${SVG}">${filter}<foreignObject width="100%" height="100%"><div xmlns="${HTML}" style="height:100%;filter:url(#same)">${box}</div></foreignObject></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
const pictureIn = (paint: Paint): string[] => [...Object.values(paint).join(' ').matchAll(/url\("(data:image\/svg\+xml,[^"]*foreignObject[^"]*)"\)/g)].map(([, address]) => address!);

/** All that says how a box with nothing in it looks. */
const isBoxPaint = (name: string): boolean => name === 'color' || /^(?:background|mask|-webkit-mask|padding)/.test(name) || /^border-.*-(?:color|width|style|radius)$/.test(name);

/** What a box needs on paper. `isEmpty`: all of it is one picture then. */
function paintOf(style: CSSStyleDeclaration, isEmpty: boolean): Paint {
  if (fillsLetters(style)) return {};
  const { backgroundImage, color } = style;
  const mask = style.getPropertyValue('mask-image');
  const paint: Paint = {};
  const becomesPicture = isEmpty && !backgroundImage.includes('url(');
  // A mask of stripes or dots draws something: without it a box with content would be solid.
  const drawsPattern = !becomesPicture && mask.startsWith('linear') && isPattern(mask);
  if (mask.includes('gradient(') && !mask.includes('url(') && !drawsPattern) {
    if (becomesPicture) {
      const declarations = Array.from(style).filter(isBoxPaint).map((name) => `${name}:${style.getPropertyValue(name)}`);
      return { 'mask-image': 'none', 'border-color': 'transparent', background: `${pictureOf(declarations.join(';'))} 0 0/100% 100% no-repeat border-box` };
    }
    paint['mask-image'] = 'none';
  }
  const asPicture = (gradient: string): string => pictureOf(`${/currentcolor/i.test(gradient) ? `color:${color};` : ''}background:${gradient}`);
  const image = mapGradients(backgroundImage, (gradient) => (/^(?:repeating-)?conic/.test(gradient) || letsThrough(gradient) ? asPicture(gradient) : gradient));
  if (image !== backgroundImage) paint['background-image'] = image;
  return paint;
}

/** The SVG gradient a fill or a stroke names lets something through. It may take its stops from another one. */
function fadesInto(paint: string): boolean {
  const LINKS = 4;
  let id = /^url\("[^"]*#([^"]+)"/.exec(paint)?.[1];
  for (let link = 0; id && link <= LINKS; link++) {
    const gradient: Element | null = document.getElementById(id);
    const stops = [...(gradient?.querySelectorAll('stop') ?? [])].map((stop) => getComputedStyle(stop));
    if (stops.length > 0) return stops.some(({ stopOpacity, stopColor }) => Number(stopOpacity) < 1 || letsThrough(stopColor));
    id = gradient instanceof SVGGradientElement ? gradient.href.baseVal.slice(1) : undefined;
  }
  return false;
}

/** A shape that a filter prints right. Markers and wide strokes would be cut off by it. */
function needsFilter(shape: SVGGraphicsElement): boolean {
  const style = getComputedStyle(shape);
  if (style.filter !== 'none' || !(fadesInto(style.fill) || fadesInto(style.stroke))) return false;
  if ([style.markerStart, style.markerMid, style.markerEnd].some((marker) => marker.includes('url'))) return false;
  const { width, height } = shape.getBBox();
  return style.stroke === 'none' || Math.min(width, height) > parseFloat(style.strokeWidth);
}

interface Repaint {
  element: Element;
  pseudo?: string;
  paint: Paint;
}

/** All that is painted in another way on paper. */
function findRepaints(): { boxes: Repaint[]; shapes: SVGGraphicsElement[]; letters: Element[] } {
  const boxes: Repaint[] = [];
  const shapes: SVGGraphicsElement[] = [];
  const letters: Element[] = [];
  const pictures = new Set<string>();
  const add = (repaint: Repaint): void => {
    const own = pictureIn(repaint.paint);
    if (Object.keys(repaint.paint).length === 0 || (pictures.size >= MOST_PICTURES && own.some((address) => !pictures.has(address)))) return;
    own.forEach((address) => pictures.add(address));
    boxes.push(repaint);
  };
  for (const element of [...document.querySelectorAll('*')].slice(0, MOST_ELEMENTS)) {
    if (element instanceof SVGElement && element.ownerSVGElement) {
      if ((element instanceof SVGGeometryElement || element instanceof SVGUseElement) && needsFilter(element)) shapes.push(element);
      continue;
    }
    if (element.checkVisibility?.() === false) continue;
    const style = getComputedStyle(element);
    if (letterColors(style).length > 0) letters.push(element);
    const isEmpty = !element.firstElementChild && !hasText(element) && !element.matches('img, video, canvas, iframe, object, embed, input, svg');
    add({ element, paint: paintOf(style, isEmpty) });
    for (const pseudo of PSEUDO) {
      const own = getComputedStyle(element, pseudo);
      if (/^(?:none|normal|)$/.test(own.content)) continue;
      const colors = letterColors(own);
      const isClear = isFaint(own.webkitTextFillColor || own.color);
      const plain = (): Paint => ({ ...(isClear && { '-webkit-text-fill-color': letterColor(colors, element) }), 'background-image': 'none' });
      add({ element, pseudo, paint: colors.length > 0 ? plain() : paintOf(own, own.content === '""' || own.content === "''") });
    }
  }
  return { boxes, shapes, letters };
}

/** Puts the filter into the page; the page's own styles do not reach it. */
function addFilter(changes: Changes): void {
  const holder = document.createElement('div');
  holder.style.cssText = 'all:initial!important;position:absolute!important';
  holder.innerHTML = `<svg xmlns="${SVG}" width="0" height="0" style="all:initial!important"><filter id="${FILTER_ID}" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">${SAME}</filter></svg>`;
  document.documentElement.append(holder);
  changes.add(() => holder.remove());
}

/** While the medium is paper, gives the page what Safari prints right. Other browsers need none of it. */
export function repaintForSafari(changes: Changes, transitions: TransitionLog): void {
  if (!isAppleBrowser()) return;
  const onPaper = new Changes();
  // Held until the print is over, or Safari would have to load them again when it prints.
  let loaded: HTMLImageElement[] = [];
  /** The page's own policy forbids such pictures: a missing picture would be worse than a wrong gradient. */
  let areRefused = false;
  const load = (address: string, onLoad: () => void = () => {}): void => {
    const image = new Image();
    image.addEventListener('error', () => (areRefused = true));
    image.addEventListener('load', onLoad);
    image.src = address;
    loaded.push(image);
  };
  const loadPictures = (): void => {
    const [first, ...others] = new Set(findRepaints().boxes.flatMap(({ paint }) => pictureIn(paint)));
    if (first && !areRefused) load(first, () => others.forEach((address) => load(address)));
  };
  const repaint = (): void => {
    const { boxes, shapes, letters } = findRepaints();
    for (const element of letters.reverse()) tried(() => writePlain(element, onPaper, transitions));
    for (const { element, pseudo, paint } of boxes) if (!areRefused || pictureIn(paint).length === 0) tried(() => paintStill(element, paint, onPaper, pseudo));
    if (shapes.length === 0) return;
    addFilter(onPaper);
    for (const shape of shapes) onPaper.forceForNow(shape, { filter: `url(#${FILTER_ID})` });
  };
  const paper = matchMedia('print');
  const onMedium = (): void => {
    onPaper.undo();
    if (paper.matches) tried(repaint);
  };
  const timers = LOAD_AT_MS.map((delay) => setTimeout(() => tried(loadPictures), delay));
  changes.add(() => {
    timers.forEach(clearTimeout);
    loaded = [];
    onPaper.undo();
  });
  changes.listen(paper, 'change', onMedium);
}
