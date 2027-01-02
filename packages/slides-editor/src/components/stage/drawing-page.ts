/**
 * What only the page knows of a drawing on the stage: where its elements are
 * laid out, what their styles come to, and what it paints.
 */

import { drawingTags, type DrawingPage, type DrawnPart, type Rect } from '@openartifactsai/slides-core';
import { CLEAR_ALPHA } from '../../lib/press-ink.ts';
import { unionRect } from './geometry.ts';

const ANIMATION = /^(?:set|animate.*)$/i;
/** The longest side a whole drawing is painted at to find its ink, and the one of the spot around a press, in px. */
const WHOLE_SIDE = 1024;
const SPOT_SIDE = 32;

/** The bounds of a rect whose corners are moved by a matrix. */
function movedBounds({ box, matrix: [a, b, c, d, e, f] }: DrawnPart): Rect {
  const corners = [[box.x, box.y], [box.x + box.w, box.y], [box.x, box.y + box.h], [box.x + box.w, box.y + box.h]] as const;
  const across = corners.map(([x, y]) => a * x + c * y + e);
  const down = corners.map(([x, y]) => b * x + d * y + f);
  const [x, y] = [Math.min(...across), Math.min(...down)];
  return { x, y, w: Math.max(...across) - x, h: Math.max(...down) - y };
}

const meet = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** A drawing as an image of its own showing `frame`: with the ink and the colors it inherits here, and without its words, whose fonts an image doesn't load. */
function standalone(svg: SVGSVGElement, markup: string, frame: Rect, size: { w: number; h: number }): string {
  const holder = document.createElement('template');
  holder.innerHTML = markup;
  const copy = holder.content.querySelector('svg')!;
  const look = getComputedStyle(svg);
  copy.style.color = look.color;
  for (const [, name] of markup.matchAll(/var\(\s*(--[\w-]+)/g)) {
    const value = look.getPropertyValue(name!);
    if (value) copy.style.setProperty(name!, value);
  }
  const attributes = { viewBox: [frame.x, frame.y, frame.w, frame.h].join(' '), preserveAspectRatio: 'none', width: String(size.w), height: String(size.h) };
  for (const [name, value] of Object.entries(attributes)) copy.setAttribute(name, value);
  for (const el of copy.querySelectorAll('*')) if (ANIMATION.test(el.localName) || (el.localName === 'text' && !el.closest('defs, symbol'))) el.remove();
  return new XMLSerializer().serializeToString(copy);
}

async function loaded(xml: string): Promise<HTMLImageElement> {
  const image = new Image();
  await new Promise((done, failed) => {
    image.onload = done;
    image.onerror = () => failed(new Error('The drawing could not be painted.'));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
  });
  return image;
}

/** The bounds of the pixels that are not clear, in px, or null when all are. */
function inkBounds({ data, width, height }: ImageData): Rect | null {
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3]! <= CLEAR_ALPHA) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  return right < 0 ? null : { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

/** The elements of a drawing on the page, the drawing first, or null when the page read its source in another way. */
function elementsOf(svg: SVGSVGElement, tags: readonly string[]): Element[] | null {
  const elements = [svg, ...svg.querySelectorAll('*')].filter((el) => !ANIMATION.test(el.localName));
  return elements.length === tags.length && tags.every((tag, nth) => tag === elements[nth]!.localName.toLowerCase()) ? elements : null;
}

/** The drawing `shown` finds on the stage, with the source it was drawn from, or null when it can't be read. The stage may draw it anew at any time. */
export function drawingPage(shown: () => SVGSVGElement | null, markup: string): DrawingPage | null {
  const tags = drawingTags(markup);
  let drawn: { svg: SVGSVGElement; elements: Element[] } | null = null;
  const find = (): typeof drawn => {
    const svg = shown();
    const elements = svg && elementsOf(svg, tags);
    return svg && elements ? { svg, elements } : null;
  };
  const onPage = (): NonNullable<typeof drawn> => {
    if (!drawn?.svg.isConnected) drawn = find();
    if (!drawn) throw new Error('The drawing is no longer on the stage.');
    return drawn;
  };
  drawn = find();
  if (!drawn) return null;

  const partOf = (el: Element | undefined): DrawnPart | null => {
    const toDrawing = onPage().svg.getScreenCTM()?.inverse();
    const screen = el instanceof SVGGraphicsElement ? el.getScreenCTM() : null;
    if (!toDrawing || !screen) return null;
    const { x, y, width: w, height: h } = (el as SVGGraphicsElement).getBBox();
    const { a, b, c, d, e, f } = toDrawing.multiply(screen);
    return { box: { x, y, w, h }, matrix: [a, b, c, d, e, f] };
  };
  /** Where the words in an element are drawn. */
  const wordsIn = (el: Element): Rect[] =>
    [el, ...el.querySelectorAll('text')].flatMap((text) => {
      const part = text.localName === 'text' && getComputedStyle(text).visibility === 'visible' ? partOf(text) : null;
      return part && part.box.w > 0 ? [movedBounds(part)] : [];
    });

  return {
    part: (nth) => partOf(onPage().elements[nth]),
    look: (nth, property) => {
      const { svg, elements } = onPage();
      const el = nth === 'host' ? svg.parentElement : elements[nth];
      return el ? getComputedStyle(el).getPropertyValue(property) : '';
    },
    async painted(source, layers, within) {
      const { svg, elements } = onPage();
      const whole = svg.viewBox.baseVal;
      const frame = within ?? { x: whole.x, y: whole.y, w: whole.width, h: whole.height };
      const words = layers.flatMap((nth) => wordsIn(elements[nth]!)).filter((box) => !within || meet(box, within));
      if (within && words.length) return unionRect(words);
      const zoom = (within ? SPOT_SIDE : WHOLE_SIDE) / Math.max(frame.w, frame.h);
      const size = { w: Math.max(1, Math.ceil(frame.w * zoom)), h: Math.max(1, Math.ceil(frame.h * zoom)) };
      const sheet = document.createElement('canvas');
      [sheet.width, sheet.height] = [size.w, size.h];
      const brush = sheet.getContext('2d', { willReadFrequently: true })!;
      brush.drawImage(await loaded(standalone(svg, source, frame, size)), 0, 0, size.w, size.h);
      const ink = inkBounds(brush.getImageData(0, 0, size.w, size.h));
      const [across, down] = [frame.w / size.w, frame.h / size.h];
      return unionRect([...words, ...(ink ? [{ x: frame.x + ink.x * across, y: frame.y + ink.y * down, w: ink.w * across, h: ink.h * down }] : [])]);
    },
  };
}
