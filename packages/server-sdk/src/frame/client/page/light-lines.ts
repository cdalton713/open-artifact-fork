/**
 * Light lines that a person drew on a dark page. Printed on light paper they would not be seen: while the page has the
 * paper's colours they are drawn dark.
 */

import { bodyElements, isSeen, isAppleBrowser, seenTexts, sharedSize } from '../print/boxes.ts';
import { channelsOf, gradientColors, isFaint, isLight } from '../print/colors.ts';
import { Changes, tried } from '../print/undo.ts';
import { sampleOf, SAMPLE_SIDE, type Drawings } from './drawings.ts';
import type { TransitionLog } from './transition-log.ts';

/** A drawing in light lines: the size of its canvas, and where on the sample of it something light was. */
interface LightDrawing {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  light: number[];
}

const HALF = 127.5;
/** Red, green and blue at most this far apart are a grey. */
const GREY_SPREAD = 48;
/** A line is no wider than this. */
const LINE_PX = 11;
const LONGEST_LOOK_PX = 1024;

const isGrey = (data: Uint8ClampedArray, at: number): boolean => {
  const channels = [data[at]!, data[at + 1]!, data[at + 2]!];
  return Math.max(...channels) - Math.min(...channels) < GREY_SPREAD;
};
const isLightGrey = (data: Uint8ClampedArray, at: number): boolean => data[at + 1]! > HALF && isGrey(data, at);

/** How light the ground under an element is; null when that is a picture or a gradient from light to dark. */
export function groundUnder(element: Element): 'light' | 'dark' | null {
  let [light, uncovered] = [0, 1];
  for (let at: Element | null = element; at && uncovered > 0.01; at = at.parentElement) {
    const { backgroundColor, backgroundImage } = getComputedStyle(at);
    const solid = gradientColors(backgroundImage).filter((color) => !isFaint(color));
    if (backgroundImage.includes('url(') || new Set(solid.map(isLight)).size > 1) return null;
    const [, green, , alpha] = channelsOf(solid[0] ?? backgroundColor);
    const share = solid[0] ? uncovered : (uncovered * alpha) / 255;
    light += green * share;
    uncovered -= share;
  }
  return light + uncovered * 255 > HALF ? 'light' : 'dark';
}

/** Only thin grey lines are on the canvas: no filled square is wider than a line, and hardly any pixel has a colour. */
function isInLines(canvas: HTMLCanvasElement): boolean {
  const scale = Math.min(1, LONGEST_LOOK_PX / Math.max(canvas.clientWidth, canvas.clientHeight));
  const [width, height] = [canvas.clientWidth, canvas.clientHeight].map((side) => Math.max(1, Math.round(side * scale))) as [number, number];
  const context = new OffscreenCanvas(width, height).getContext('2d')!;
  context.drawImage(canvas, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  // For each pixel the side of the largest filled square that ends in it, from the three before it.
  let above = new Uint16Array(width);
  let [drawn, colored] = [0, 0];
  for (let y = 0; y < height; y++) {
    const row = new Uint16Array(width);
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      if (data[at + 3]! <= HALF) continue;
      drawn++;
      if (!isGrey(data, at)) colored++;
      row[x] = 1 + (x === 0 ? 0 : Math.min(row[x - 1]!, above[x]!, above[x - 1]!));
      if (row[x]! > LINE_PX * scale) return false;
    }
    above = row;
  }
  return colored <= drawn * 0.02;
}

function lightSpots(canvas: HTMLCanvasElement): number[] {
  const pixels = sampleOf(canvas);
  if (!pixels) return [];
  const data = new Uint8ClampedArray(pixels.buffer);
  return [...pixels.keys()].filter((spot) => data[spot * 4 + 3]! > HALF && isLightGrey(data, spot * 4));
}

/** Not more than twice as much of the canvas is light, and half of what was light still is. */
function stillShows({ width, height, light }: LightDrawing, canvas: HTMLCanvasElement): boolean {
  const now = new Set(lightSpots(canvas));
  if (now.size > light.length * 2) return false;
  // On a canvas of another size the page may have scaled its drawing, or left it as large as it was.
  const scales = [{ x: 1, y: 1 }, { x: width / canvas.width, y: height / canvas.height }];
  return scales.some(({ x, y }) => {
    const found = light.filter((spot) => now.has(Math.round(Math.floor(spot / SAMPLE_SIDE) * y) * SAMPLE_SIDE + Math.round((spot % SAMPLE_SIDE) * x)));
    return found.length > light.length / 2;
  });
}

const PSEUDO = ['::before', '::after'];
const hasGround = ({ backgroundColor, backgroundImage }: CSSStyleDeclaration): boolean => backgroundImage.includes('url(') || [...gradientColors(backgroundImage), backgroundColor].some((color) => !isFaint(color));
const hasPseudoGround = (element: Element): boolean =>
  PSEUDO.some((pseudo) => {
    const style = getComputedStyle(element, pseudo);
    return /^["']/.test(style.content) && hasGround(style);
  });

/** Other things lie on the canvas, so that dark lines may be lost on them: a tenth of it is covered, or there are pictures or more than a few words. */
function isCovered(canvas: HTMLCanvasElement): boolean {
  const rect = canvas.getBoundingClientRect();
  let area = 0;
  for (const element of [document.documentElement, ...bodyElements()]) {
    if (element.contains(canvas)) {
      if (getComputedStyle(element).filter.includes('invert') || (element !== canvas && hasPseudoGround(element))) return true;
      continue;
    }
    const [width, height] = sharedSize(element.getBoundingClientRect(), rect);
    if (width <= 0 || height <= 0) continue;
    if (element.matches('img, video') || (element instanceof HTMLCanvasElement && (sampleOf(element)?.filter(Boolean).length ?? 0) > SAMPLE_SIDE ** 2 / 2)) return true;
    if (isSeen(element) && (element.matches('svg, iframe, embed, object') || hasGround(getComputedStyle(element)) || hasPseudoGround(element))) area += width * height;
  }
  return area > rect.width * rect.height * 0.1 || lettersOver(rect) > 40;
}

function lettersOver(rect: DOMRect): number {
  let letters = 0;
  for (const { node, range } of seenTexts()) {
    const [width, height] = sharedSize(range.getBoundingClientRect(), rect);
    if (width > 0 && height > 0) letters += node.data.trim().length;
  }
  return letters;
}

/** Draws the light lines dark. Undoing it leaves alone what the page has drawn in the meantime. */
function drawDark(drawing: LightDrawing, shown: HTMLCanvasElement, changes: Changes): void {
  const { canvas } = drawing;
  const { color, mixBlendMode } = getComputedStyle(canvas);
  // Light text by the paper's colours too: the page stays dark, or draws its lines anew by itself.
  if (canvas.clientWidth === 0 || isLight(color) || ['difference', 'exclusion'].includes(mixBlendMode) || groundUnder(canvas) !== 'light') return;
  if (isCovered(canvas) || !stillShows(drawing, shown)) return;
  const context = shown.getContext('2d');
  if (!context) return;
  const read = (): { image: ImageData; pixels: Uint32Array } => {
    const image = context.getImageData(0, 0, shown.width, shown.height);
    return { image, pixels: new Uint32Array(image.data.buffer) };
  };
  const { image, pixels } = read();
  const lines = new Map<number, number>();
  for (const [at, pixel] of pixels.entries()) if (image.data[at * 4 + 3]! > 0 && isLightGrey(image.data, at * 4)) lines.set(at, pixel);
  for (const [at, pixel] of lines) pixels[at] = pixel ^ 0xffffff;
  context.putImageData(image, 0, 0);
  const written = read().pixels;
  changes.add(() => {
    const now = read();
    for (const [at, pixel] of lines) if (now.pixels[at] === written[at]) now.pixels[at] = pixel;
    context.putImageData(now.image, 0, 0);
  });
}

export class LightLines {
  #drawings: Drawings;
  #transitions: TransitionLog;
  #light: LightDrawing[] = [];

  constructor(drawings: Drawings, transitions: TransitionLog) {
    this.#drawings = drawings;
    this.#transitions = transitions;
  }

  /** Looks through the drawings as they are on the screen. */
  note(): void {
    this.#light = [];
    for (const canvas of this.#drawings.canvases)
      tried(() => {
        const { width, height } = canvas;
        if (groundUnder(canvas) === 'dark' && isInLines(canvas)) this.#light.push({ canvas, width, height, light: lightSpots(canvas) });
      });
  }

  /** From now on they are drawn dark while the page has the paper's colours. */
  darkenOnPaper(changes: Changes): void {
    changes.sheet('@media print{html{scrollbar-width:none!important}}');
    if (this.#light.length === 0) return;
    const darkened = new Changes();
    changes.add(() => darkened.undo());
    const lighten = (): void => darkened.undo();
    changes.listen(window, 'afterprint', lighten);
    changes.listen(matchMedia('print'), 'change', ({ target }) => {
      const isPaper = target instanceof MediaQueryList && target.matches;
      if (isPaper || isAppleBrowser()) lighten();
      if (!isPaper) return;
      tried(() => this.#transitions.settleColors());
      for (const drawing of this.#light) tried(() => drawDark(drawing, this.#drawings.shownOn(drawing.canvas), darkened));
    });
  }
}
