/**
 * What steps aside for a press. An empty box laid over a title, the blank end
 * of a line that ran out of its box, the see-through corner of a picture:
 * something is there, but nothing is drawn, and the press means what shows.
 *
 * What steps aside is marked, and takes no pointer events while it is: the
 * browser then finds the same element as the editor does, so words typed into
 * under an empty box still get their caret.
 */

import { screenAxes } from '../../render/anchors.ts';
import {
  boundsInTheWay,
  CLEAR_ALPHA,
  inkReach,
  inLetters,
  lineShape,
  nearestLine,
  onBorder,
  onLetters,
  onLine,
  paintedImage,
  pictureKeepsPress,
  shownPart,
  strokeReach,
  wordsTakePress,
  type LineShape,
  type Spot,
} from '../../lib/press-ink.ts';

/** What the press-through needs to know of the elements it finds. */
export interface PressScene {
  /** The rendered slide. */
  root: HTMLElement;
  /** `mouse`, `pen` or `touch`. */
  pointer: string;
  /** Part of something selected that keeps this press. */
  held(el: Element): boolean;
  locked(el: Element): boolean;
  /** A part split off a drawing: only its ink takes a press. */
  piece(el: Element): boolean;
}

interface PressPoint extends PressScene {
  x: number;
  y: number;
  reach: number;
}

const ASIDE = 'data-press-aside';
const WORDS = '[data-open-artifacts-kind="text"], [data-open-artifacts-kind="list"], [data-open-artifacts-kind="textbox"]';
const TEXT_BLOCK = `${WORDS}, [data-open-artifacts-cell], [data-shape-label]`;
const LINE = '[data-open-artifacts-kind="connector"], svg[data-open-artifacts-kind="shape"]:has(> line)';
/** Drawings and icons are inline SVG: what they leave empty is seen through, as in a picture. */
const DRAWING = 'svg[data-open-artifacts-kind="svg"], [data-open-artifacts-kind="icon"] > svg';
/** Takes a press over words wherever it is hit. */
const SOLID = `video, canvas, iframe, button, svg *, [data-open-artifacts-cell], ${LINE}, [data-empty-hint]:not([data-hovered-empty-hint], [data-hovered-empty-hint] *)`;
/** Drawn, but not found under the pointer: what plays or is embedded. */
const SHOWN_ONLY = 'iframe, video, canvas, .open-artifacts-clip-play';
/** Drawn as something, even without a box of its own. */
const MEDIA = 'svg, svg *, img, video, canvas, iframe, input, textarea, select, button';
/** The largest side an image is drawn at to look at its pixels. */
const SAMPLE_LIMIT = 2048;

let aside: Element[] = [];

/** Marks what steps aside for a press at a client point, and returns what is left there, topmost first. */
export function settlePress(x: number, y: number, scene: PressScene): Element[] {
  for (const el of aside) el.removeAttribute(ASIDE);
  aside = [...pressThroughAt(x, y, scene)];
  for (const el of aside) el.setAttribute(ASIDE, '');
  return document.elementsFromPoint(x, y).filter((el) => scene.root.contains(el));
}

/** The elements at a client point that a press there goes through. */
export function pressThroughAt(x: number, y: number, scene: PressScene): Set<Element> {
  const at: PressPoint = { ...scene, x, y, reach: inkReach(scene.pointer) };
  const stack = document.elementsFromPoint(x, y).filter((el) => el !== scene.root && scene.root.contains(el));
  const top = stack[0];
  const block = top?.closest(TEXT_BLOCK);
  if (top && block && scene.root.contains(block) && pastItsBox(at, top, block, stack)) return new Set([block]);

  const passed = new Set(stack.filter((el) => (el.matches(LINE) ? missesStroke(at, el, stack) : scene.piece(el) && !scene.held(el) && !hasInk(at, el))));
  const left = stack.filter((el) => !passed.has(el));
  const over = overWords(at, left);
  for (const el of over.length ? over : clearPictures(at, left)) passed.add(el);
  return passed;
}

/* -------------------------------------------------------------------------- */
/* Paint                                                                       */
/* -------------------------------------------------------------------------- */

const isPaint = (value: string): boolean => value !== '' && value !== 'none' && value !== 'transparent' && !/(, |\/ )0\)$/.test(value);

function isFilled(style: CSSStyleDeclaration): boolean {
  return style.backgroundClip !== 'text' && (isPaint(style.backgroundColor) || isPaint(style.backgroundImage));
}

function bordersOf(style: CSSStyleDeclaration): number[] {
  return [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map(parseFloat);
}

function drawsBox(el: Element): boolean {
  const style = getComputedStyle(el);
  const colors = [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor];
  return isFilled(style) || isPaint(style.boxShadow) || bordersOf(style).some((width, side) => width > 0 && isPaint(colors[side]!));
}

const holdsPoint = (rect: DOMRect, x: number, y: number): boolean => rect.left <= x && x <= rect.right && rect.top <= y && y <= rect.bottom;

/** A client point in an element's own px, from the middle of a box drawn with the element's axes. */
function spotIn(axes: DOMMatrix, box: DOMRect, x: number, y: number): Spot {
  const across = new DOMMatrix([axes.a, axes.b, axes.c, axes.d, 0, 0]).inverse();
  const { x: left, y: top } = across.transformPoint({ x: x - (box.left + box.right) / 2, y: y - (box.top + box.bottom) / 2 });
  return { x: left, y: top };
}

/** Screen px per own px, down an element. */
const zoomOf = (axes: DOMMatrix): number => Math.hypot(axes.c, axes.d);

/* -------------------------------------------------------------------------- */
/* Words                                                                       */
/* -------------------------------------------------------------------------- */

let pen: CanvasRenderingContext2D | null = null;

function shapeOf(el: Element, style: CSSStyleDeclaration): LineShape {
  pen ??= document.createElement('canvas').getContext('2d')!;
  pen.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return lineShape(pen.measureText((el as HTMLElement).innerText ?? el.textContent ?? ''), pen.measureText('H'));
}

/** The lines of the words written directly in an element. */
function linesOf(el: Element): DOMRect[] {
  const range = document.createRange();
  const lines: DOMRect[] = [];
  for (const node of el.childNodes) {
    if (!(node instanceof Text)) continue;
    range.selectNodeContents(node);
    lines.push(...range.getClientRects());
  }
  return lines;
}

const hasWords = (el: Element): boolean => Array.from(el.childNodes).some((node) => node instanceof Text && node.data.trim() !== '');

/** True when the press is on the element's own letters, or anywhere on one of its own lines. */
function onOwnWords(at: PressPoint, el: Element, part: 'letters' | 'lines'): boolean {
  const near = linesOf(el).filter((line) => {
    const room = line.height + at.reach;
    return at.x >= line.left - room && at.x <= line.right + room && at.y >= line.top - room && at.y <= line.bottom + room;
  });
  if (!near.length) return false;
  const style = getComputedStyle(el);
  const shape = shapeOf(el, style);
  const axes = screenAxes(el);
  const slack = at.reach / zoomOf(axes);
  // A turned line fills more than itself; its thickness is known, which leaves its length.
  const thick = (shape.above + shape.below) * (Math.abs(axes.c) + Math.abs(axes.d));
  return near.some((line) => {
    const length = (line.width + line.height - thick) / (Math.abs(axes.a) + Math.abs(axes.b));
    const from = spotIn(axes, line, at.x, at.y);
    return part === 'letters' ? onLetters(from, length, shape, slack) : onLine(from, length, shape, parseFloat(style.lineHeight) || 0, slack);
  });
}

const isTyped = (el: Element): boolean => el instanceof HTMLElement && el.isContentEditable;

/**
 * True for a press on the blank part of a line that ran out of its text box,
 * nearer to a line of what lies under it than to any of its own.
 */
function pastItsBox(at: PressPoint, top: Element, block: Element, stack: readonly Element[]): boolean {
  if (holdsPoint(block.getBoundingClientRect(), at.x, at.y) || !linesOf(top).length) return false;
  const under = stack.find((el) => !block.contains(el));
  if (!under) return false;
  const parts = [block, ...block.querySelectorAll('*')];
  const theirs = linesOf(under).filter((line) => holdsPoint(line, at.x, at.y));
  if (nearestLine(at.y, theirs) >= nearestLine(at.y, parts.flatMap(linesOf))) return false;
  const typed = isTyped(block);
  return !parts.some((el) => {
    const lines = linesOf(el);
    if (!lines.length) return false;
    const shape = shapeOf(el, getComputedStyle(el));
    return lines.some((line) => {
      const up = shape.above - ((at.y - line.top) / line.height) * (shape.above + shape.below);
      return inLetters(up, shape) || (typed && inLineBox(el, up, el === top));
    });
  });
}

/** True when a height over the baseline is in the line box of an element, or of the ones it is written in. */
function inLineBox(el: Element, up: number, pressed: boolean): boolean {
  const style = getComputedStyle(el);
  const { above, below } = shapeOf(el, style);
  const lineHeight = style.lineHeight === 'normal' ? (pressed ? Infinity : above + below) : parseFloat(style.lineHeight);
  if (Math.abs(up - (above - below) / 2) <= lineHeight / 2) return true;
  return style.display === 'inline' && style.verticalAlign === 'baseline' && el.parentElement !== null && inLineBox(el.parentElement, up, false);
}

/** For a press on letters: what lies over them, when none of it draws there. */
function overWords(at: PressPoint, stack: readonly Element[]): Element[] {
  const depth = stack.findIndex((el) => isTyped(el) || (el.closest(TEXT_BLOCK) !== null && onOwnWords(at, el, 'letters')));
  const words = stack[depth];
  if (!words) return [];
  const size = parseFloat(getComputedStyle(words).fontSize);
  if (!wordsTakePress({ size, locked: at.locked(words), editing: isTyped(words) })) return [];
  const over = stack.slice(0, depth).filter((el) => !el.contains(words));
  return over.some((el) => drawsOver(at, el, size)) ? [] : over;
}

/** True when an element keeps a press from letters of `size` px under it. */
function drawsOver(at: PressPoint, el: Element, size: number): boolean {
  if (at.held(el) || el.matches(SOLID) || el.querySelector(':scope > [data-shape-label]')) return true;
  const style = getComputedStyle(el);
  if (isFilled(style)) return true;
  if (el instanceof HTMLElement) {
    const borders = bordersOf(style);
    const axes = screenAxes(el);
    const from = spotIn(axes, el.getBoundingClientRect(), at.x, at.y);
    if (onBorder(from, { w: el.offsetWidth, h: el.offsetHeight }, borders, at.reach / zoomOf(axes))) return true;
  }
  if (Array.from(el.querySelectorAll(SHOWN_ONLY)).some((shown) => holdsPoint(shown.getBoundingClientRect(), at.x, at.y))) return true;
  if (el.matches(`img, ${DRAWING}`)) return hasInk(at, el);
  if (!el.matches(WORDS)) return false;
  return [el, ...el.querySelectorAll('*')].some((part) => parseFloat(getComputedStyle(part).fontSize) <= size && onOwnWords(at, part, 'lines'));
}

/* -------------------------------------------------------------------------- */
/* Pictures and lines                                                          */
/* -------------------------------------------------------------------------- */

/** True when something an SVG draws is within `reach` screen px of the press: under it, or at one of `steps` points of two rings around it. */
function strokeNear(at: PressPoint, svg: Element, reach: number, steps: number): boolean {
  return Array.from({ length: 2 * steps + 1 }, (_, i) => i).some((i) => {
    const away = i === 0 ? 0 : i > steps ? reach : reach / 2;
    const turn = (2 * Math.PI * i) / steps;
    const found = document.elementsFromPoint(at.x + away * Math.cos(turn), at.y + away * Math.sin(turn));
    return found.some((el) => el !== svg && svg.contains(el));
  });
}

/** True for a press inside the bounds of a line, but away from the line itself. */
function missesStroke(at: PressPoint, line: Element, stack: readonly Element[]): boolean {
  const reach = strokeReach(at.pointer);
  const bounds = line.getBoundingClientRect();
  if (at.held(line) || !boundsInTheWay({ w: bounds.width, h: bounds.height }, reach)) return false;
  if (stack.some((el) => el !== line && line.contains(el))) return false;
  if (line.matches('[data-open-artifacts-kind="connector"]')) return !strokeNear(at, line, reach, 16);
  // A plain line is thinner than the rings are fine: it runs along the middle of its box.
  const axes = screenAxes(line);
  return Math.abs(spotIn(axes, bounds, at.x, at.y).y) * zoomOf(axes) > reach;
}

/** True when a picture, a drawing or an icon draws something at the press. Whatever can't be told counts as drawn. */
function hasInk(at: PressPoint, el: Element): boolean {
  if (el instanceof HTMLImageElement) return imageHasInk(at, el);
  return !el.matches(DRAWING) || strokeNear(at, el, at.reach, 8);
}

function imageHasInk(at: PressPoint, img: HTMLImageElement): boolean {
  const style = getComputedStyle(img);
  const cropped = !['', 'none'].includes(style.getPropertyValue('object-view-box'));
  const padded = [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].some((edge) => parseFloat(edge) > 0);
  if (!img.complete || cropped || padded) return true;
  const box = { w: img.clientWidth, h: img.clientHeight };
  const painted = paintedImage(box, { w: img.naturalWidth, h: img.naturalHeight }, style.objectFit, style.objectPosition);
  const axes = screenAxes(img);
  const from = spotIn(axes, img.getBoundingClientRect(), at.x, at.y);
  const [left, top] = [from.x + box.w / 2, from.y + box.h / 2];
  if (!painted || left < -1 || top < -1 || left > box.w + 1 || top > box.h + 1) return true;
  const zoom = Math.min(Math.hypot(axes.a, axes.b), SAMPLE_LIMIT / Math.max(painted.w, painted.h));
  const reach = Math.ceil((at.reach * zoom) / Math.hypot(axes.a, axes.b));
  const sheet = document.createElement('canvas');
  sheet.width = sheet.height = 2 * reach + 1;
  try {
    const brush = sheet.getContext('2d', { willReadFrequently: true })!;
    brush.translate(reach + 0.5, reach + 0.5);
    brush.scale(zoom, zoom);
    brush.drawImage(img, painted.x - left, painted.y - top, painted.w, painted.h);
    const { data } = brush.getImageData(0, 0, sheet.width, sheet.height);
    for (let alpha = 3; alpha < data.length; alpha += 4) if (data[alpha]! > CLEAR_ALPHA) return true;
    return false;
  } catch {
    // An image from another site can be drawn but not read back.
    return true;
  }
}

const rectOf = (el: Element): { x: number; y: number; w: number; h: number } => {
  const { x, y, width: w, height: h } = el.getBoundingClientRect();
  return { x, y, w, h };
};

/** The pictures on top that are see-through at the press, each with the bare frames around it, down to the first that keeps it. */
function clearPictures(at: PressPoint, stack: readonly Element[]): Element[] {
  const layers: Element[][] = [];
  let depth = 0;
  for (;;) {
    const picture = stack[depth];
    if (!picture?.matches(`img, ${DRAWING}`) || at.held(picture) || drawsBox(picture) || hasInk(at, picture)) break;
    const layer = [picture];
    for (let frame = picture.parentElement; frame?.childElementCount === 1 && frame !== at.root && !hasWords(frame); frame = frame.parentElement) {
      if (!stack.includes(frame)) continue;
      if (frame !== stack[depth + layer.length] || frame.matches('a') || drawsBox(frame)) break;
      layer.push(frame);
    }
    layers.push(layer);
    depth += layer.length;
  }
  const rest = stack.slice(depth);
  const keeps = layers.findIndex(([picture, frame]) => {
    const under = rest.find((el) => el.contains(picture!) || el.matches(MEDIA) || hasWords(el) || drawsBox(el));
    const shown = shownPart(rectOf(picture!), frame ? rectOf(frame) : null);
    return pictureKeepsPress(shown, rectOf(at.root), under ? (under.contains(picture!) ? 'holder' : rectOf(under)) : null);
  });
  return (keeps < 0 ? layers : layers.slice(0, keeps)).flat();
}
