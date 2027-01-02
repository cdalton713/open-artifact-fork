/**
 * What a slide never shows stays out of an exported page: words and pictures
 * parked beside the slide, or hanging out of it. An object of the slide goes
 * whole; a part of one, or of the flow, leaves an empty place of its size, so
 * nothing around it moves. Whatever the show can bring into view stays.
 *
 * What an element draws is measured first (`Ink`), then judged from the
 * numbers alone. The strip a wider window shows beside a slide (bleed.ts) does
 * not count as the slide: with anything parked there, the show keeps its bars.
 */

import { isPinned, nodeAt, pathKey, restsOffSlide, walkNodes, type NodePath, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { cssUrls } from '@openartifactsai/export-kit';
import type { BleedBox } from '../bleed.ts';
import { playsOwnMotion, timingOf } from '../builds.ts';
import { clickTriggers } from '../click-triggers.ts';

/** What an element and everything in it draw, in slide pixels. */
export interface Ink {
  /** Absent for an element that takes no room. */
  box?: BleedBox;
  /** The box shows by itself: a picture, a fill, a border, a shadow. */
  shows?: boolean;
  /** How far the box's own paint goes past it. */
  past?: number;
  /** How far a filter spreads everything drawn in the element. */
  spread?: number;
  /** Nothing in the element is drawn outside its box. */
  cuts?: boolean;
  /** Lines of words and list markers, with the room their shadows and slant take. */
  lines?: BleedBox[];
  parts?: Ink[];
}

const overlap = (start: number, end: number, from: number, to: number): [number, number] => [Math.max(start, from), Math.min(end, to)];
const widened = ({ l, t, r, b }: BleedBox, x: number, y = x): BleedBox => ({ l: l - x, t: t - y, r: r + x, b: b + y });

/** Every area the ink may be in. */
export function inkAreas(ink: Ink, around = 0): BleedBox[] {
  const spread = around + (ink.spread ?? 0);
  const inside = [
    ...(ink.lines ?? []).map((line) => widened(line, spread)),
    ...(ink.parts ?? []).flatMap((part) => inkAreas(part, spread)),
  ];
  if (!ink.box) return inside;
  const own = widened(ink.box, spread + (ink.past ?? 0));
  if (!ink.cuts) return ink.shows ? [own, ...inside] : inside;
  if (ink.shows) return [own];
  return inside.flatMap((area) => {
    const [l, r] = overlap(area.l, area.r, own.l, own.r);
    const [t, b] = overlap(area.t, area.b, own.t, own.b);
    return l < r && t < b ? [{ l, t, r, b }] : [];
  });
}

/** True when there is ink, and none of it is on the slide. */
export function isUnseen(ink: Ink, slideW: number, slideH: number, around = 0): boolean {
  const areas = inkAreas(ink, around);
  return areas.length > 0 && areas.every(({ l, t, r, b }) => r <= 0 || b <= 0 || l >= slideW || t >= slideH);
}

const lengths = (css: string): number[] => (css.match(/-?[\d.]+(?=px)/g) ?? []).map(Number);

/** How far a computed `box-shadow` or `text-shadow` goes past what casts it. */
export function shadowPast(css: string): number {
  const outer = css.replace(/\([^)]*\)/g, '').split(',').filter((shadow) => !shadow.includes('inset'));
  return Math.max(0, ...outer.map((shadow) => {
    const [x = 0, y = 0, blur = 0, spread = 0] = lengths(shadow);
    return Math.max(Math.abs(x), Math.abs(y)) + blur + spread;
  }));
}

/** How far a computed `filter` spreads what it is applied to: a blur is spent after three times its radius. */
export function filterSpread(css: string): number {
  let far = 0;
  for (const [, name, rest] of css.matchAll(/(blur|drop-shadow)\(((?:[^()]|\([^()]*\))*)/g)) {
    const [x = 0, y = 0, blur = 0] = name === 'blur' ? [0, 0, ...lengths(rest!)] : lengths(rest!);
    far += Math.max(Math.abs(x), Math.abs(y)) + 3 * blur;
  }
  return far;
}

/** Where an object of a slide is, for the slide that a magic move takes it to. */
export interface Spot {
  box: BleedBox;
  /** Its rotation and skew, as written. */
  turn: string;
  unseen: boolean;
}

/** Whether an object moving between two slides may cross what is seen: not when it stays put, or past one edge all the way. */
export function crossesSlide(from: Spot, to: Spot, slideW: number, slideH: number): boolean {
  const ends = [from.box, to.box];
  const turned = from.turn !== to.turn;
  const moved = turned || from.unseen !== to.unseen || (['l', 't', 'r', 'b'] as const).some((side) => Math.abs(from.box[side] - to.box[side]) > 0.01);
  if (!moved) return false;
  if (turned || !from.unseen || !to.unseen) return true;
  return !(ends.every(({ r }) => r <= 0) || ends.every(({ l }) => l >= slideW) || ends.every(({ b }) => b <= 0) || ends.every(({ t }) => t >= slideH));
}

/** The slides a magic move joins to one, by their places in the show. */
export function magicNeighbours(slides: readonly Slide[], index: number): number[] {
  const last = slides.length - 1;
  const loops = slides.some((slide) => slide.loop);
  const joined = [index - 1, index].flatMap((from) => {
    const leaving = from < 0 ? last : from;
    const { transition, transitionStyle } = slides[leaving]!;
    if ((transitionStyle?.as ?? transition) !== 'magic' || (leaving === last && !loops)) return [];
    return [from === index ? (index === last ? 0 : index + 1) : leaving];
  });
  return [...new Set(joined)].filter((other) => other !== index);
}

/** Whether the show animates the node itself. */
function moves(slide: Slide, node: SlideNode): boolean {
  if (node.buildIn || node.buildOut || timingOf(node)) return true;
  if (node.kind === 'shape' && node.label && moves(slide, node.label)) return true;
  const { motion } = slide;
  if (!motion || node.origin === undefined) return false;
  if (motion.fragments.some(({ origin }) => origin === node.origin)) return true;
  return playsOwnMotion(node) && Boolean(motion.elements[node.origin] ?? motion.starting[node.origin]);
}

/** Paths of the nodes that stay whatever is drawn of them: what the show moves, a click plays or the audience hears, and all that holds it. */
export function keptPaths(slide: Slide): Set<string> {
  const kept = new Set<string>();
  const keep = (path: NodePath): void => path.forEach((_, depth) => kept.add(pathKey(path.slice(0, depth + 1))));
  walkNodes(slide, (node, path) => {
    if (moves(slide, node) || (node.kind === 'image' && node.video?.sound)) keep(path);
  });
  for (const { path } of clickTriggers(slide)) keep(path);
  return kept;
}

/** The slide without the nodes at `paths`. */
export function withoutNodes(slide: Slide, paths: ReadonlySet<string>): Slide {
  if (paths.size === 0) return slide;
  const left = (nodes: readonly SlideNode[], base: NodePath): SlideNode[] => nodes.flatMap((node, i) => {
    const path = [...base, i];
    if (paths.has(pathKey(path))) return [];
    return [node.kind === 'box' ? { ...node, children: left(node.children, path) } : node];
  });
  return { ...slide, children: left(slide.children, []) };
}

const PLACING = new Set(['id', 'origin', 'locked', 'keepRatio', 'left', 'top', 'right', 'bottom', 'width', 'height', 'transform']);
/** Whether two nodes show the same, wherever each one is. */
export function sameContent(a: SlideNode, b: SlideNode): boolean {
  const shown = (node: SlideNode): string => JSON.stringify(node, (key, value: unknown) => (PLACING.has(key) ? undefined : value));
  return shown(a) === shown(b);
}

/* -------------------------------------------------------------------------- */
/* Measuring                                                                   */
/* -------------------------------------------------------------------------- */

const PICTURES = 'img,svg,svg *,video,canvas,iframe';
/** How far a drawing's strokes and heads may go past the boxes of its shapes, px. */
const STROKE_ROOM = 32;

const styleOf = (el: Element): CSSStyleDeclaration => el.ownerDocument.defaultView!.getComputedStyle(el);
const unpainted = (color: string): boolean => color === 'transparent' || /[,/] 0\)$/.test(color);

function inkOf(el: Element, origin: DOMRect, linked: ReadonlySet<Element>): Ink {
  const style = styleOf(el);
  const boxOf = (rect: DOMRect): BleedBox => ({ l: rect.left - origin.left, t: rect.top - origin.top, r: rect.right - origin.left, b: rect.bottom - origin.top });
  const rect = el.getBoundingClientRect();
  const size = el instanceof HTMLElement ? el.offsetWidth * el.offsetHeight : 0;
  // Shadows and slants are written in the element's own pixels; a transform above it may enlarge them.
  const scale = size > 0 ? Math.max(1, Math.sqrt((rect.width * rect.height) / size)) : 1;
  const em = (parseFloat(style.fontSize) || 0) * scale;
  const slant = style.fontStyle === 'normal' ? 0 : em / 4;
  const shadow = shadowPast(style.textShadow) * scale;

  const lines: BleedBox[] = [];
  const range = el.ownerDocument.createRange();
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType !== Node.TEXT_NODE) continue;
    range.selectNodeContents(child);
    for (const line of Array.from(range.getClientRects())) lines.push(widened(boxOf(line), shadow + slant, shadow));
  }
  const ink = (): Ink => ({ spread: filterSpread(style.filter) * scale, lines, parts: Array.from(el.children, (part) => inkOf(part, origin, linked)) });
  if (rect.width + rect.height === 0) return ink();

  const box = boxOf(rect);
  if (style.display === 'list-item') {
    lines.push(style.direction === 'rtl' ? { ...box, l: box.r, r: box.r + 2 * em } : { ...box, l: box.l - 2 * em, r: box.l });
  }
  const bordered = [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].some((width) => parseFloat(width) > 0);
  const shows = el.matches(PICTURES) || linked.has(el) || style.backgroundImage !== 'none' || style.boxShadow !== 'none' || !unpainted(style.backgroundColor) || bordered;
  const cuts = style.overflowX !== 'visible' && style.overflowY !== 'visible';
  const past = el.closest('svg') ? STROKE_ROOM : shadowPast(style.boxShadow) * scale;
  // Nothing inside can add to a box that shows and cuts: a large drawing is not read piece by piece.
  return shows && cuts ? { box, shows, cuts, past, spread: filterSpread(style.filter) * scale } : { ...ink(), box, shows, cuts, past };
}

/** Runs `measure` with the elements unturned and at the size they are laid out. */
function untransformed<T>(elements: readonly Element[], measure: () => T): T {
  const written = elements.map((el) => el.getAttribute('style'));
  for (const el of elements) {
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue;
    for (const property of ['transform', 'translate', 'rotate', 'scale']) el.style.setProperty(property, 'none', 'important');
  }
  try {
    return measure();
  } finally {
    elements.forEach((el, i) => (written[i] === null ? el.removeAttribute('style') : el.setAttribute('style', written[i]!)));
  }
}

/* -------------------------------------------------------------------------- */
/* Emptying                                                                    */
/* -------------------------------------------------------------------------- */

/** The attributes the slide's layout reads. */
const LAYOUT_ATTRIBUTES = new Set([
  'style', 'class', 'dir', 'width', 'height', 'viewBox', 'preserveAspectRatio', 'colspan', 'rowspan', 'start', 'reversed', 'value',
  'data-level', 'data-open-artifacts-kind', 'data-open-artifacts-line-marker', 'data-open-artifacts-clip', 'data-open-artifacts-marker-font',
]);

/** A style without the pictures it names. */
export const withoutPictures = (css: string): string => cssUrls(css).reduce((left, { match }) => left.replace(match, () => 'none'), css);

/** Leaves of an element, its words aside, only what the layout needs: a picture becomes an empty one of its size. */
function strip(el: Element): void {
  if (['svg', 'style'].includes(el.localName)) el.replaceChildren();
  const room = el instanceof HTMLImageElement ? `width="${el.naturalWidth || 1}" height="${el.naturalHeight || 1}"` : '';
  el.getAttributeNames().filter((name) => !LAYOUT_ATTRIBUTES.has(name)).forEach((name) => el.removeAttribute(name));
  const css = el.getAttribute('style');
  if (css) el.setAttribute('style', withoutPictures(css));
  if (!room) return;
  const blank = `<svg xmlns="http://www.w3.org/2000/svg" ${room}/>`;
  Object.assign(el, { alt: '', src: `data:image/svg+xml,${encodeURIComponent(blank)}` });
}

/** Takes the words, pictures and names out of an element, and leaves every box in it as it is. */
function empty(target: Element, root: Element): void {
  const doc = target.ownerDocument;
  target.normalize();
  const all = [target, ...Array.from(target.querySelectorAll(':not(svg *)'))];
  const written = all.filter((el) => el.localName !== 'svg' && el.localName !== 'style');

  const words: HTMLElement[] = [];
  for (const holder of written) {
    const texts = Array.from(holder.childNodes).filter((child) => child.nodeType !== Node.ELEMENT_NODE);
    // Loose words in a row of items are one item.
    const one = texts.length > 0 && /flex|grid/.test(styleOf(holder).display);
    for (const text of texts) {
      const pieces = (text.nodeType === Node.TEXT_NODE ? text.nodeValue ?? '' : '').split(/(\s+)/).filter(Boolean).map((piece) => {
        if (!piece.trim()) return piece;
        const word = doc.createElement('span');
        word.textContent = piece;
        words.push(word);
        return word;
      });
      if (!one || pieces.every((piece) => typeof piece === 'string')) {
        text.replaceWith(...pieces);
        continue;
      }
      const item = doc.createElement('span');
      item.append(...pieces);
      text.replaceWith(item);
    }
  }

  // With no room at all, a word breaks everywhere it may: a line of its place can break there too.
  const narrow = words.map((word) => {
    const column = doc.createElement('div');
    column.style.cssText = 'position:absolute;inline-size:0;text-indent:0;overflow-wrap:normal';
    word.parentElement!.append(column);
    return column.appendChild(word.cloneNode(true) as HTMLElement);
  });
  const above: Element[] = [];
  for (let el = target.parentElement; el && el !== root; el = el.parentElement) above.push(el);
  const widths = untransformed([...above, ...all], () => words.map((word, i) => {
    const upright = !styleOf(word).writingMode.startsWith('horizontal');
    const [asDrawn, broken] = [word, narrow[i]!].map((el) => Array.from(el.getClientRects(), (line) => (upright ? line.height : line.width)));
    // A word cut to fit its box has shorter pieces than its breaks give.
    return Math.max(...broken!) - Math.max(...asDrawn!) > 1 ? asDrawn! : broken!;
  }));
  for (const word of narrow) word.parentElement!.remove();
  words.forEach((word, i) => word.replaceWith(...widths[i]!.flatMap((width, line) => {
    const gap = doc.createElement('span');
    gap.textContent = '\u2060';
    gap.style.cssText = `padding-inline-end:${width}px;letter-spacing:0`;
    return line === 0 ? [gap] : ['\u200b', gap];
  })));

  all.forEach(strip);
  target.setAttribute('inert', '');
}

/* -------------------------------------------------------------------------- */
/* A slide                                                                     */
/* -------------------------------------------------------------------------- */

/** A slide drawn at its own size. */
export interface DrawnSlide {
  root: HTMLElement;
  dispose(): void;
}

interface Part {
  path: NodePath;
  node: SlideNode;
  el: Element;
}

const drawnAt = (root: Element, path: NodePath): Element | null => root.querySelector(`[data-open-artifacts-path="${pathKey(path)}"]`);

/** Reads what is drawn of a slide's nodes. */
function reader(slide: Slide, root: HTMLElement) {
  const origin = root.getBoundingClientRect();
  const linked = new Set<Element>();
  walkNodes(slide, (node, path) => {
    const el = node.link ? drawnAt(root, path) : null;
    if (el) linked.add(el);
  });
  const unseen = (el: Element): boolean => {
    let around = 0;
    for (let above = el.parentElement; above && above !== root; above = above.parentElement) around += filterSpread(styleOf(above).filter);
    return isUnseen(inkOf(el, origin, linked), root.offsetWidth, root.offsetHeight, around);
  };
  const spot = (el: Element): Spot => {
    const { left, top, right, bottom } = el.getBoundingClientRect();
    const { transform, rotate, scale } = styleOf(el);
    return {
      box: { l: left - origin.left, t: top - origin.top, r: right - origin.left, b: bottom - origin.top },
      turn: [transform.replace(/^(matrix\((?:[^,]+,){4}).*/, '$1'), rotate, scale].join(' '),
      unseen: unseen(el),
    };
  };
  return { unseen, spot };
}

/** What of a drawn slide the show never brings into view. */
export interface Unseen {
  paths: ReadonlySet<string>;
  /** Takes it out. Copy the slide right after: it answers changes by drawing itself again. */
  clear(): void;
}

/** Finds what is never seen of a drawn slide of the show. `draw` draws another slide, one that a magic move joins to it. */
export async function findUnseen(slides: readonly Slide[], index: number, root: HTMLElement, draw: (slide: Slide) => Promise<DrawnSlide>): Promise<Unseen> {
  const slide = slides[index]!;
  // The slide itself moves: what lies beside it may come by.
  if (slide.motion?.elements[0] ?? slide.motion?.starting[0]) return { paths: new Set(), clear: () => {} };
  const kept = keptPaths(slide);
  const measured = root.offsetWidth > 0;
  const { unseen, spot } = reader(slide, root);

  const found: Part[] = [];
  const carried = new Set<number>();
  walkNodes(slide, (node, path) => {
    const el = drawnAt(root, path);
    if (!el || kept.has(pathKey(path))) return;
    if (measured ? unseen(el) : path.length === 1 && restsOffSlide(node)) found.push({ path, node, el });
  });

  const twinOf = (other: Slide, top: number): number => {
    const { id } = slide.children[top]!;
    return id ? other.children.findIndex((child) => child.id === id) : -1;
  };
  const inSight = new Set<Part>();
  for (const next of found.length > 0 ? magicNeighbours(slides, index) : []) {
    const other = slides[next]!;
    const pairs = [...new Set(found.map(({ path }) => path[0]!))].map((top) => [top, twinOf(other, top)] as const).filter(([, twin]) => twin >= 0);
    if (pairs.length === 0) continue;
    const drawn = await draw(other);
    try {
      const there = reader(other, drawn.root);
      const moving = keptPaths(other);
      for (const [top, twin] of pairs) {
        const [here, away] = [drawnAt(root, [top]), drawnAt(drawn.root, [twin])];
        if (!here || !away) continue;
        if (!measured || kept.has(String(top)) || moving.has(String(twin)) || crossesSlide(spot(here), there.spot(away), root.offsetWidth, root.offsetHeight)) carried.add(top);
        for (const part of found.filter(({ path }) => path[0] === top)) {
          const path = [twin, ...part.path.slice(1)];
          const [same, el] = [nodeAt(other, path), drawnAt(drawn.root, path)];
          if (same && el && sameContent(same, part.node) && !there.unseen(el)) inSight.add(part);
        }
      }
    } finally {
      drawn.dispose();
    }
  }

  const travels = ({ path, el }: Part): boolean => {
    const held = path.some((_, depth) => depth > 0 && moves(slide, nodeAt(slide, path.slice(0, depth))!));
    if (!held && !carried.has(path[0]!)) return false;
    return path.length === 1 || untransformed([el], () => unseen(el));
  };
  const taken = found.filter((part) => !inSight.has(part) && !travels(part));
  return {
    paths: new Set(taken.map(({ path }) => pathKey(path))),
    clear: () => {
      for (const { path, node, el } of taken) {
        if (taken.some((other) => other.el !== el && other.el.contains(el))) continue;
        if (path.length === 1 && isPinned(node)) el.remove();
        else empty(el, root);
      }
    },
  };
}
