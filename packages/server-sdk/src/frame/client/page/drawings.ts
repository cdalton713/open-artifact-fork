/**
 * What a person drew on the page's canvases. A print resizes the page, and many pages clear their canvas then: the
 * drawings are kept when a print begins, and put back when they are gone.
 */

import { ancestors } from '../print/boxes.ts';

/** The side of the square that a canvas is scaled to for comparing it. */
export const SAMPLE_SIDE = 512;

/** The canvas scaled to a small square, a number for each pixel; null when it may not be read. */
export function sampleOf(canvas: HTMLCanvasElement): Uint32Array | null {
  try {
    const context = new OffscreenCanvas(SAMPLE_SIDE, SAMPLE_SIDE).getContext('2d')!;
    context.drawImage(canvas, 0, 0, SAMPLE_SIDE, SAMPLE_SIDE);
    return new Uint32Array(context.getImageData(0, 0, SAMPLE_SIDE, SAMPLE_SIDE).data.buffer);
  } catch {
    return null;
  }
}

function pixelsOf(canvas: HTMLCanvasElement | OffscreenCanvas): ImageData | null {
  try {
    const context = canvas instanceof HTMLCanvasElement ? canvas.getContext('2d') : canvas.getContext('2d');
    return context?.getImageData(0, 0, canvas.width, canvas.height) ?? null;
  } catch {
    return null;
  }
}

const isSameSize = (one: ImageData, other: ImageData): boolean => one.width === other.width && one.height === other.height;

/** Less is on the canvas than was, and hardly anything on it is new. The colour of its first pixel is its ground. */
function isCleared(now: ImageData | null, before: ImageData | null): boolean {
  if (!now || !before) return false;
  const [pixels, was] = [new Uint32Array(now.data.buffer), new Uint32Array(before.data.buffer)];
  const drawn = pixels.reduce((count, pixel) => count + (pixel === pixels[0] ? 0 : 1), 0);
  if (!isSameSize(now, before)) return drawn === 0;
  const drawnBefore = was.reduce((count, pixel) => count + (pixel === was[0] ? 0 : 1), 0);
  const added = pixels.reduce((count, pixel, at) => count + (pixel !== pixels[0] && pixel !== was[at] ? 1 : 0), 0);
  return drawn < drawnBefore && added <= drawn * 0.05;
}

function paperCopy(image: ImageData): OffscreenCanvas {
  const copy = new OffscreenCanvas(image.width, image.height);
  copy.getContext('2d')!.putImageData(image, 0, 0);
  return copy;
}

/** Puts the drawing on the canvas again: with its own size, or scaled to the one the canvas has now. */
function putBack(canvas: HTMLCanvasElement, image: ImageData, withSize: boolean): void {
  const context = canvas.getContext('2d')!;
  if (!withSize) {
    context.save();
    context.resetTransform();
    context.drawImage(paperCopy(image), 0, 0, canvas.width, canvas.height);
    context.restore();
    return;
  }
  if (canvas.width !== image.width || canvas.height !== image.height) {
    // Another size resets the pen the page draws with.
    const { fillStyle, strokeStyle, lineWidth, lineCap, lineJoin } = context;
    const transform = context.getTransform();
    Object.assign(canvas, { width: image.width, height: image.height });
    Object.assign(context, { fillStyle, strokeStyle, lineWidth, lineCap, lineJoin });
    context.setTransform(transform);
  }
  context.putImageData(image, 0, 0);
}

/** Something around the canvas shows only a part of it. */
function isClipped(canvas: HTMLCanvasElement): boolean {
  if (getComputedStyle(canvas).position === 'fixed') return false;
  const { top, right, bottom, left } = canvas.getBoundingClientRect();
  const windows = ancestors(canvas).filter((box) => box !== document.body && getComputedStyle(box).overflow !== 'visible');
  return windows
    .map((box) => box.getBoundingClientRect())
    .some((shown) => Math.max(shown.top - top, shown.left - left, bottom - shown.bottom, right - shown.right) > 1);
}

const LOOKS_TAKEN_OVER = ['border-width', 'filter', 'mix-blend-mode', 'object-fit', 'object-position', 'opacity', 'padding', 'transform', 'transform-origin', 'visibility', 'z-index'];

/** Lays `cover` exactly over the canvas. */
function layOver(cover: HTMLCanvasElement, canvas: HTMLCanvasElement): void {
  const write = (styles: Record<string, string>): void => Object.entries(styles).forEach(([name, value]) => cover.style.setProperty(name, value, 'important'));
  cover.style.cssText = 'all:unset!important';
  write({ position: 'absolute', 'pointer-events': 'none', 'box-sizing': 'border-box', border: '0 solid transparent', width: '0', height: '0', left: '0', top: '0' });
  canvas.after(cover);
  // How much a pixel of its place is on the screen: what is around the canvas may be scaled.
  const from = cover.getBoundingClientRect().left;
  write({ left: '100px' });
  const scale = (cover.getBoundingClientRect().left - from) / 100 || 1;
  const looks = getComputedStyle(canvas);
  write({ left: '0', width: `${canvas.offsetWidth}px`, height: `${canvas.offsetHeight}px`, ...Object.fromEntries(LOOKS_TAKEN_OVER.map((name) => [name, looks.getPropertyValue(name)])) });
  const [own, target] = [cover.getBoundingClientRect(), canvas.getBoundingClientRect()];
  write({ left: `${(target.left - own.left) / scale}px`, top: `${(target.top - own.top) / scale}px` });
}

/** After the last of these a page has drawn what it draws for its new size. */
const PUT_BACK_MS = [0, 200, 600];
/** How long after a resize a drawing may be gone because of it. */
const RESIZE_MS = 1000;
const COPY_EVERY_MS = 1000;
/** A cleared drawing is remembered for as long as a print dialog is likely open. */
const CLEARED_KEPT_MS = 30_000;
/** How far a press has to move to draw something. A finger that only taps moves more than a mouse. */
const DRAG_PX = { touch: 16, other: 5 };

export class Drawings {
  #drawn = new Set<HTMLCanvasElement>();
  /** The drawings as they were when the print began, and how wide the window was then; 0: not known. */
  #kept = new Map<HTMLCanvasElement, ImageData>();
  #keptWidth = 0;
  /** An `afterprint` is to come for the print that is going on. */
  #awaitsEnd = false;
  #timers: ReturnType<typeof setTimeout>[] = [];
  #forget: ReturnType<typeof setTimeout> | undefined;
  #resizedAt = -Infinity;
  #covers = new Map<HTMLCanvasElement, HTMLCanvasElement>();
  #copies: RecentCopies | null = null;
  /** The kept drawings are copies from before a resize that came ahead of the print. */
  #isFromCopies = false;

  /** `onDrawn` runs after a person may have drawn something. */
  constructor(onDrawn: () => void) {
    this.#watchPresses(onDrawn);
    addEventListener('resize', () => {
      this.#resizedAt = performance.now();
      if (this.#isFromCopies && this.#awaitsEnd) this.cover();
      if (this.#kept.size === 0) return;
      this.#putBackSoon();
      if (!this.#awaitsEnd) this.#forgetAfter(700);
    });
    addEventListener('afterprint', () => {
      this.#removeCovers();
      this.end();
    });
  }

  /** The canvases with a drawing that are in the page. */
  get canvases(): HTMLCanvasElement[] {
    return [...this.#drawn].filter((canvas) => canvas.isConnected);
  }

  /** Where the drawing of a canvas shows: on a copy laid over it, or on the canvas. */
  shownOn(canvas: HTMLCanvasElement): HTMLCanvasElement {
    return this.#covers.get(canvas) ?? canvas;
  }

  /** A print begins. `awaitsEnd`: `afterprint` will say when it is over. */
  keep(awaitsEnd: boolean): void {
    clearTimeout(this.#forget);
    this.#awaitsEnd ||= awaitsEnd;
    const copies = awaitsEnd && this.#copies?.isNeeded(this.#hasJustResized) ? this.#copies : null;
    if (this.#kept.size === 0) {
      this.#isFromCopies = false;
      this.#keptWidth = awaitsEnd ? innerWidth : 0;
      for (const canvas of this.canvases) {
        const image = pixelsOf(copies?.of(canvas) ?? canvas);
        if (image) this.#kept.set(canvas, image);
      }
    }
    if (copies) {
      this.#isFromCopies = true;
      this.#keptWidth = copies.width;
    }
  }

  /** While the page is as wide as the paper, drawings that it cleared are covered with their copies. */
  cover(): void {
    if (!this.#isFromCopies || innerWidth === this.#keptWidth) return this.#removeCovers();
    for (const [canvas, image] of this.#kept) {
      const known = this.#covers.get(canvas);
      if (!isCleared(pixelsOf(canvas), image) || isClipped(canvas)) {
        known?.remove();
        this.#covers.delete(canvas);
        continue;
      }
      const cover = known ?? Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      if (!known) cover.getContext('2d')!.putImageData(image, 0, 0);
      this.#covers.set(canvas, cover);
      layOver(cover, canvas);
    }
  }

  /** The print is over: what the page clears in the next two seconds is put back too. */
  end(): void {
    this.#awaitsEnd = false;
    this.#putBackSoon();
    this.#forgetAfter(2000);
  }

  get #hasJustResized(): boolean {
    return performance.now() - this.#resizedAt < RESIZE_MS;
  }

  #removeCovers(): void {
    for (const cover of this.#covers.values()) cover.remove();
    this.#covers.clear();
  }

  #forgetAfter(delay: number): void {
    clearTimeout(this.#forget);
    this.#forget = setTimeout(() => this.#kept.clear(), delay);
  }

  #putBackSoon(): void {
    this.#timers.forEach(clearTimeout);
    const last = PUT_BACK_MS.at(-1)!;
    this.#timers = (this.#isFromCopies ? [last] : PUT_BACK_MS).map((delay) => setTimeout(() => this.#putBack(delay === last), delay));
  }

  #putBack(isLast: boolean): void {
    for (const [canvas, image] of this.#kept) {
      const now = pixelsOf(canvas);
      if (!now || !isCleared(now, image)) continue;
      const withSize = isSameSize(now, image) || innerWidth === this.#keptWidth;
      // On a canvas of another size the page may still draw by itself.
      if (withSize || (isLast && !this.#isFromCopies)) putBack(canvas, image, withSize);
    }
  }

  /** Finds out what is drawn on: a canvas that looks different after a drag that began on it. */
  #watchPresses(onDrawn: () => void): void {
    let under: HTMLCanvasElement[] = [];
    let before: (Uint32Array | null)[] = [];
    let start = { x: 0, y: 0 };
    let hasMoved = false;
    const listen = (type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', listener: (event: PointerEvent) => void): void => addEventListener(type, listener, { capture: true, passive: true });
    /** The person goes on with the page: what it does to its canvases now is meant. */
    const letGo = (): void => {
      this.#awaitsEnd = false;
      this.#kept.clear();
    };
    const end = (): void => {
      const [canvases, samples] = [under, hasMoved || under.some((canvas) => this.#drawn.has(canvas)) ? before : []];
      [under, before] = [[], []];
      if (samples.length === 0) return;
      setTimeout(() => {
        samples.forEach((sample, index) => {
          const canvas = canvases[index]!;
          const now = sample && sampleOf(canvas);
          if (!sample || now?.some((pixel, at) => pixel !== sample[at])) this.#drawn.add(canvas);
        });
        if (this.#drawn.size > 0 && RecentCopies.areNeeded()) {
          this.#copies ??= new RecentCopies(() => this.canvases, () => this.#kept.size > 0 || this.#hasJustResized, () => this.#resizedAt);
          this.#copies.take();
        }
        onDrawn();
      }, 100);
    };
    listen('pointerdown', ({ clientX: x, clientY: y }) => {
      letGo();
      before = [];
      start = { x, y };
      hasMoved = false;
      const hasCanvas = document.querySelector('canvas') !== null;
      under = hasCanvas ? document.elementsFromPoint(x, y).filter((element) => element instanceof HTMLCanvasElement) : [];
    });
    listen('pointermove', ({ buttons, clientX, clientY, pointerType }) => {
      if (under.length === 0) return;
      if (buttons === 0) return end();
      hasMoved ||= Math.hypot(clientX - start.x, clientY - start.y) >= (pointerType === 'touch' ? DRAG_PX.touch : DRAG_PX.other);
      if (before.length === 0) before = under.map(sampleOf);
    });
    listen('pointerup', end);
    listen('pointercancel', () => {
      [under, before] = [[], []];
    });
    addEventListener('keydown', letGo, { capture: true, passive: true });
    addEventListener('keyup', () => this.#copies?.take(), { capture: true, passive: true });
  }
}

/** The drawings as they were up to a second ago, for a browser that resizes the page before it says that it prints. */
class RecentCopies {
  #canvases: () => HTMLCanvasElement[];
  #isPaused: () => boolean;
  #copies = new Map<HTMLCanvasElement, OffscreenCanvas>();
  #resizedAt: () => number;
  /** The last resize that was looked into, and whether a canvas was cleared since. */
  #looked = { resizedAt: -Infinity, isCleared: false };
  /** The width of the window when they were made. */
  width = 0;

  /** Chrome on a computer does that. */
  static areNeeded(): boolean {
    return navigator.vendor === 'Google Inc.' && !navigator.userAgent.includes('Android');
  }

  /** `isPaused`: the drawings may be gone just now, or are kept already. */
  constructor(canvases: () => HTMLCanvasElement[], isPaused: () => boolean, resizedAt: () => number) {
    this.#canvases = canvases;
    this.#isPaused = isPaused;
    this.#resizedAt = resizedAt;
    setInterval(() => {
      if (!isPaused() && !this.#hasCleared()) this.take();
    }, COPY_EVERY_MS);
  }

  of(canvas: HTMLCanvasElement): OffscreenCanvas | undefined {
    return this.#copies.get(canvas);
  }

  /** The canvases can not be trusted any more: one was cleared, or the page has just got another width. */
  isNeeded(hasJustResized: boolean): boolean {
    return this.#copies.size > 0 && ((hasJustResized && innerWidth !== this.width) || this.#hasCleared());
  }

  take(): void {
    if (document.hidden || this.#isPaused()) return;
    this.#looked.isCleared = false;
    this.width = innerWidth;
    const canvases = this.#canvases();
    for (const canvas of this.#copies.keys()) if (!canvases.includes(canvas)) this.#copies.delete(canvas);
    for (const canvas of canvases) {
      const { width, height } = canvas;
      const known = this.#copies.get(canvas);
      try {
        const copy = known?.width === width && known.height === height ? known : new OffscreenCanvas(width, height);
        const context = copy.getContext('2d')!;
        context.clearRect(0, 0, width, height);
        context.drawImage(canvas, 0, 0);
        this.#copies.set(canvas, copy);
      } catch {
        this.#copies.delete(canvas);
      }
    }
  }

  #hasCleared(): boolean {
    const resizedAt = this.#resizedAt();
    if (performance.now() - resizedAt > CLEARED_KEPT_MS) return false;
    // Reading a canvas back is slow: once for each resize.
    if (this.#looked.resizedAt !== resizedAt) this.#looked = { resizedAt, isCleared: [...this.#copies].some(([canvas, copy]) => isCleared(pixelsOf(canvas), pixelsOf(copy))) };
    return this.#looked.isCleared;
  }
}
