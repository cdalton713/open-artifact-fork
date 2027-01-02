/**
 * Takes a drawing apart where it is pressed. Its words become text, a plain
 * rectangle or ellipse becomes a shape, and anything else a small drawing of
 * its own, all lying where they were drawn over what is left of it.
 *
 * What a drawing looks like only the page knows, so it answers for that
 * through {@link DrawingPage}. Elements are named by number: 0 is the `<svg>`,
 * then every element in it in document order, animation elements left out.
 */

import { attributeValue, elementChildren, parseHtml, walkElements, type HtmlElement } from '@openartifactsai/dc/html';
import { formatNumber, formatRgba, toRgba } from './css/color.ts';
import { familyList, formatTransform, parseFontFamily, parseTransform } from './css/values.ts';
import type { CssProperty } from './css/properties.ts';
import { boxesAround, patchStyle, pxValue, roomOf, round2, updateChildren, type Rect } from './edit.ts';
import { nodeAt, walkNodes, type NodePath } from './ids.ts';
import { LIMITS } from './limits.ts';
import { slideTooLarge } from './slide-size.ts';
import { isPinned, type BoxNode, type Marks, type Run, type ShapeNode, type Slide, type SlideNode, type StyleMap, type SvgNode, type TextNode } from './model.ts';
import { pinnedSpan, type Room } from './off-slide.ts';
import { serializeSlide } from './serialize.ts';
import { svgMarkupProblem } from './svg-guard.ts';
import { normalizeRuns } from './text.ts';
import { withoutMotion } from './timing.ts';

/** An element as the page lays it out: its box without the stroke, and the matrix (a b c d e f) from its own units to the drawing's. */
export interface DrawnPart {
  box: Rect;
  matrix: readonly [number, number, number, number, number, number];
}

export interface DrawingPage {
  part(nth: number): DrawnPart | null;
  /** A computed CSS property of an element, or of what the drawing stands in. */
  look(nth: number | 'host', property: string): string;
  /** The bounds of what `markup` paints, in the drawing's units, or null when it paints nothing. `layers` are the elements drawn in it; `within` asks about that part only. */
  painted(markup: string, layers: readonly number[], within?: Rect): Promise<Rect | null>;
}

export interface DrawingPress {
  slide: Slide;
  path: NodePath;
  /** The size the drawing is laid out at, in px. */
  size: Room;
  /** The pressed point, in the drawing's own units. */
  at: { x: number; y: number };
  /** Families the deck declares, in lower case. */
  faces: ReadonlySet<string>;
  page: DrawingPage;
}

/** The slide with the drawing apart, and where the pressed piece is in it. */
export interface DrawingSplit {
  slide: Slide;
  path: NodePath;
}

/** `full`: it comes apart, but the slide has no room for the pieces. */
export type DrawingSplitResult = DrawingSplit | 'full' | undefined;

const ANIMATION = new Set(['animate', 'set', 'animatemotion', 'animatetransform', 'animatecolor']);
const UNSEEN = new Set([
  'defs', 'style', 'title', 'desc', 'metadata', 'clippath', 'mask', 'pattern', 'marker', 'filter', 'symbol', 'lineargradient', 'radialgradient', 'view',
]);
const PAINT_SOURCES = new Set(['lineargradient', 'radialgradient', 'pattern', 'mask', 'filter', 'stop']);

/** How far beside its words a press still counts, along the line, in px. */
const WORD_SLACK = 6;
/** How far from the press a layer may paint: right under it first, then beside it, in px. */
const REACHES = [1, 6];
const BORDER_MAX = 32;
const CORNER_MAX = 256;
/** Share of a loose drawing its ink may cover for a tighter one to be worth making. */
const TIGHT = 0.9;

interface Drawing {
  source: string;
  root: HtmlElement;
  /** Every element by number. */
  elements: HtmlElement[];
  view: Rect;
  /** Slide px per unit of the drawing. */
  scale: number;
  /** What paints, back to front; a plain `<g>` counts as what it holds. */
  layers: HtmlElement[];
  /** Ids something in the drawing refers to. */
  used: ReadonlySet<string>;
  hasSheet: boolean;
}

/** A piece for a drawing whose corner is at `x`, `y` in its host. */
type Piece = (x: number, y: number, room: Room | undefined) => SlideNode;

/* -------------------------------------------------------------------------- */
/* Reading a drawing                                                           */
/* -------------------------------------------------------------------------- */

/** The tags of a drawing's elements by number, in lower case. */
export function drawingTags(source: string): string[] {
  return numbered(elementChildren(parseHtml(source))).map((el) => el.tag);
}

function numbered(roots: HtmlElement[]): HtmlElement[] {
  const elements: HtmlElement[] = [];
  walkElements(roots, (el) => {
    if (!ANIMATION.has(el.tag)) elements.push(el);
  });
  return elements;
}

function usedIds(source: string): Set<string> {
  const found = source.matchAll(/url\(\s*["']?#([^"')\s]+)|href\s*=\s*["']#([^"']+)/g);
  return new Set([...found].map((match) => match[1] ?? match[2]!));
}

const isOneOf = (value: string, plain: readonly string[]): boolean => value === '' || plain.includes(value);

/** What an element does to everything in it, and the value that does nothing. */
const EFFECTS: Record<string, readonly string[]> = {
  opacity: ['1'],
  filter: ['none'],
  'clip-path': ['none'],
  'mask-image': ['none'],
  'mix-blend-mode': ['normal'],
  'text-decoration-line': ['none'],
};

function hasNoEffect(page: DrawingPage, nth: number): boolean {
  return Object.entries(EFFECTS).every(([property, plain]) => isOneOf(page.look(nth, property), plain));
}

function readDrawing({ slide, path, size, page }: DrawingPress): Drawing | undefined {
  const node = nodeAt(slide, path);
  if (node?.kind !== 'svg') return undefined;
  const source = node.markup;
  const root = elementChildren(parseHtml(source))[0];
  if (root?.tag !== 'svg' || attributeValue(root, 'transform') !== undefined) return undefined;
  const [fit, slice = 'meet'] = (attributeValue(root, 'preserveAspectRatio') ?? 'xMidYMid').trim().split(/\s+/);
  const numbers = (attributeValue(root, 'viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const [x, y, w, h] = numbers;
  if (fit !== 'xMidYMid' || slice !== 'meet' || numbers.length !== 4 || !numbers.every(Number.isFinite) || w! <= 0 || h! <= 0) return undefined;
  if (Math.abs((size.w / size.h) * (h! / w!) - 1) > 0.01) return undefined;

  const elements = numbered([root]);
  const used = usedIds(source);
  const layers: HtmlElement[] = [];
  const gather = (parent: HtmlElement): void => {
    for (const el of elementChildren(parent)) {
      if (UNSEEN.has(el.tag) || ANIMATION.has(el.tag)) continue;
      const open = (el.tag === 'g' || el.tag === 'a') && !used.has(attributeValue(el, 'id') ?? '') && hasNoEffect(page, elements.indexOf(el));
      if (open) gather(el);
      else layers.push(el);
    }
  };
  gather(root);
  return { source, root, elements, view: { x: x!, y: y!, w: w!, h: h! }, scale: size.w / w!, layers, used, hasSheet: elements.some((el) => el.tag === 'style') };
}

/** What may be set on a drawing that comes apart: how it is laid out, and its ink. */
const PLACE = /^(?:position|left|top|right|bottom|(?:min-|max-)?(?:width|height)|aspect-ratio|margin|(?:align|justify)-self|flex(?:-grow|-shrink|-basis)?|grid-(?:column|row)|color|object-fit|transform)$/;
/** The part of it that says how large the drawing is, or how it is drawn: the group around the pieces has its own. */
const OWN_SIZE = /^(?:(?:min-|max-)?(?:width|height)|aspect-ratio|flex.*|color|object-fit)$/;

/** True for a transform that only moves. */
function onlyMoves(transform: string | undefined): boolean {
  if (!transform) return true;
  const read = parseTransform(transform);
  return read.ok && !read.value.rotate && (read.value.scale ?? 1) === 1 && !read.value.skewX && !read.value.skewY;
}

function mayComeApart(slide: Slide, path: NodePath, node: SvgNode): boolean {
  const { style, origin } = node;
  if (style['object-fit'] !== undefined && style['object-fit'] !== 'contain') return false;
  if (!Object.keys(style).every((property) => PLACE.test(property))) return false;
  if (![node, ...boxesAround(slide, path)].every((around) => onlyMoves(around.style.transform))) return false;
  const { motion } = slide;
  // Motion the deck's sheet gives the element itself cannot follow it into a group.
  return origin === undefined || !motion || !(motion.elements[origin] || motion.starting[origin] || motion.fragments.some((step) => step.origin === origin));
}

/** True for a drawing that was lifted out of the one lying first in the same box. */
export function isDrawingPiece(slide: Slide, path: NodePath): boolean {
  const host = nodeAt(slide, path.slice(0, -1));
  const index = path.at(-1)!;
  return host?.kind === 'box' && index > 0 && host.children[0]!.kind === 'svg' && host.children[index]?.kind === 'svg';
}

/* -------------------------------------------------------------------------- */
/* Writing a drawing with some of its layers                                   */
/* -------------------------------------------------------------------------- */

/** The number as it is written in a `viewBox`. */
const unit = (value: number): string => String(Number(value.toPrecision(6)));

/** The attributes of the `<svg>` a piece takes over; its name, description and place are not among them. */
const isInherited = (name: string, hasSheet: boolean): boolean =>
  !/^(?:viewBox|width|height|x|y|id|role|aria-.*|preserveAspectRatio)$/i.test(name) && (hasSheet || name.toLowerCase() !== 'class');

/**
 * The drawing with only `kept` of its layers. With `view` it is a drawing of
 * its own showing that part; without, it is the same one with the rest gone.
 */
function drawingOf(drawing: Drawing, kept: ReadonlySet<HtmlElement>, view?: Rect): string {
  const { source, root, layers, used } = drawing;
  const text = (from: { start: number; end: number }): string => source.slice(from.start, from.end);
  /** Definitions whose place in the drawing is gone. */
  const saved: string[] = [];

  const saveUsed = (el: HtmlElement): void => {
    if (used.has(attributeValue(el, 'id') ?? '')) saved.push(text(el));
    else elementChildren(el).forEach(saveUsed);
  };
  const holdsKept = (el: HtmlElement): boolean => elementChildren(el).some((child) => kept.has(child) || (!layers.includes(child) && holdsKept(child)));
  const write = (el: HtmlElement): string => {
    if (layers.includes(el)) {
      if (kept.has(el)) return text(el);
      saveUsed(el);
      return '';
    }
    if (view && (el.tag === 'title' || el.tag === 'desc')) return '';
    if (UNSEEN.has(el.tag) || ANIMATION.has(el.tag)) return text(el);
    if (holdsKept(el)) return `${source.slice(el.start, el.openEnd)}${inside(el)}</${el.rawTag}>`;
    for (const child of elementChildren(el)) {
      const left = ANIMATION.has(child.tag) || child.tag === 'title' || child.tag === 'desc' ? '' : write(child);
      if (left) saved.push(left);
    }
    return '';
  };
  const inside = (el: HtmlElement): string => el.children.map((child) => (child.type === 'element' ? write(child) : child.type === 'text' ? text(child) : '')).join('');

  const body = inside(root).replace(/\n\s*(?=\n)/g, '');
  const own = root.attrs.filter((attr) => attr.name !== 'xmlns' && isInherited(attr.name, drawing.hasSheet)).map(text);
  const open = view
    ? `<svg ${['xmlns="http://www.w3.org/2000/svg"', `viewBox="${[view.x, view.y, view.w, view.h].map(unit).join(' ')}"`, ...own].join(' ')}>`
    : source.slice(root.start, root.openEnd);
  return `${open}${saved.length ? `<defs>${saved.join('')}</defs>` : ''}${body}</${root.rawTag}>`;
}

/** A small drawing of `kept`, showing the part of the whole at `view`. */
function drawingPiece(drawing: Drawing, node: SvgNode, kept: readonly HtmlElement[], view: Rect): Piece {
  const { scale, view: whole } = drawing;
  const markup = drawingOf(drawing, new Set(kept), view);
  return (x, y) => ({
    kind: 'svg',
    markup,
    alt: '',
    decorative: true,
    style: patchStyle(pinned(x + (view.x - whole.x) * scale, y + (view.y - whole.y) * scale, view.w * scale, view.h * scale), { color: node.style.color }),
  });
}

/** An offset in the host, spelled as it is read back. In a box a plain negative one is not kept, one counted from its edge is. */
function offset(value: number): string {
  const by = round2(value);
  return by < 0 ? `calc(0% - ${pxValue(-by)})` : by ? pxValue(by) : '0';
}

function pinned(x: number, y: number, w: number, h: number): StyleMap {
  return { position: 'absolute', left: offset(x), top: offset(y), width: pxValue(w), height: pxValue(h) };
}

/* -------------------------------------------------------------------------- */
/* Putting the pieces on the slide                                             */
/* -------------------------------------------------------------------------- */

/** The drawing in a group of its own size that takes its place, name, link and motion. */
function groupAround(node: SvgNode, size: Room, children: SlideNode[]): BoxNode {
  const place = Object.fromEntries(Object.entries(node.style).filter(([property]) => !OWN_SIZE.test(property))) as StyleMap;
  const { id, link, timing, buildIn, buildOut, diagramLevel, diagramPart, notShown } = node;
  const kept = Object.entries({ id, link, timing, buildIn, buildOut, diagramLevel, diagramPart, notShown }).filter(([, value]) => value !== undefined);
  // Held by both edges it has its size from them, and that is now written.
  const stretched: Partial<Record<CssProperty, undefined>> = { ...(place.left && { right: undefined }), ...(place.top && { bottom: undefined }) };
  return {
    kind: 'box',
    group: true,
    ...(Object.fromEntries(kept) as Pick<BoxNode, 'id' | 'link' | 'timing' | 'buildIn' | 'buildOut' | 'diagramLevel' | 'diagramPart' | 'notShown'>),
    style: patchStyle(place, {
      ...(isPinned(node) ? stretched : { position: 'relative', flex: 'none' }),
      width: pxValue(size.w),
      height: pxValue(size.h),
    }),
    children,
  };
}

/** `node` with what its group has taken over gone from it. */
function insideGroup(node: SvgNode, size: Room): SvgNode {
  const inner = withoutMotion({ ...node, style: patchStyle(pinned(0, 0, size.w, size.h), { color: node.style.color }) });
  delete inner.id;
  delete inner.link;
  delete inner.diagramLevel;
  delete inner.diagramPart;
  delete inner.notShown;
  return inner;
}

function fits(slide: Slide): boolean {
  let count = 0;
  walkNodes(slide, () => void count++);
  return count <= LIMITS.elementsHard && !slideTooLarge(serializeSlide(slide));
}

/** The slide with only `left` of the drawing's layers in it and `pieces` lying over it. */
function apart(press: DrawingPress, drawing: Drawing, left: ReadonlySet<HtmlElement>, pieces: readonly Piece[], pressed: number): DrawingSplitResult {
  const { slide, path, size } = press;
  const node = nodeAt(slide, path) as SvgNode;
  const parent = path.slice(0, -1);
  const index = path.at(-1)!;
  if (pieces.length >= LIMITS.group || path.length > LIMITS.nesting) return 'full';
  const rest: SvgNode = { ...node, markup: drawingOf(drawing, left) };
  // A lifted piece nobody described says nothing once it is empty.
  const under = left.size === 0 && isDrawingPiece(slide, path) && !node.alt ? [] : [rest];

  const room = roomOf(slide, path);
  const x = pinnedSpan(node.style, 'x', room?.w).start;
  const y = pinnedSpan(node.style, 'y', room?.h).start;
  const still = !node.timing && !node.buildIn && !node.buildOut && !node.link;
  const beside = parent.length > 0 && isPinned(node) && x !== undefined && y !== undefined && !node.style.transform && still;
  const made = beside ? [...under, ...pieces.map((piece) => piece(x, y, room))] : [insideGroup(rest, size), ...pieces.map((piece) => piece(0, 0, size))];
  if (made.some((child) => child.kind === 'svg' && (child.markup.length > LIMITS.svgBytes || svgMarkupProblem(child.markup)))) return undefined;

  const next = updateChildren(slide, parent, (children) => [
    ...children.slice(0, index),
    ...(beside ? made : [groupAround(node, size, made)]),
    ...children.slice(index + 1),
  ]);
  if (!fits(next)) return 'full';
  const at = made.length - pieces.length + pressed;
  return { slide: next, path: beside ? [...parent, index + at] : [...path, at] };
}

/* -------------------------------------------------------------------------- */
/* Words                                                                       */
/* -------------------------------------------------------------------------- */

/** Attributes that lay a drawing's words out in a way a text box cannot. */
const LAID_OUT = ['id', 'dx', 'dy', 'rotate', 'textLength', 'systemLanguage'];
/** The type of words that a text box can show, each with the only values it can have. */
const PLAIN_TYPE: Record<string, readonly string[]> = {
  visibility: ['visible'],
  stroke: ['none'],
  'fill-opacity': ['1'],
  direction: ['ltr'],
  'writing-mode': ['horizontal-tb'],
  'font-variant-caps': ['normal'],
  'word-spacing': ['0px', 'normal'],
  'baseline-shift': ['baseline', '0px'],
  'alignment-baseline': ['auto', 'baseline'],
};
/** What all the words of one label must share. */
const SHARED_TYPE = ['font-size', 'font-family', 'font-style', 'letter-spacing', 'text-transform'];
const SPAN_ATTRIBUTES = new Set(['fill', 'font-weight', 'style', 'class']);

interface Label {
  el: HtmlElement;
  /** The middle of the line and its half size, in the drawing's units, and its turn in degrees. */
  middle: { x: number; y: number };
  half: { w: number; h: number };
  turn: number;
  piece: Piece;
}

const isPlainPlace = (value: string | undefined): boolean => value === undefined || (value.trim() !== '' && Number.isFinite(Number(value.trim().replace(/px$/, ''))));

/** The words of a `<text>`, spaces folded as they are drawn; undefined when some of them are set apart. */
function labelRuns(drawing: Drawing, page: DrawingPage, label: HtmlElement): Run[] | undefined {
  const base = drawing.elements.indexOf(label);
  const bold = page.look(base, 'font-weight');
  const ink = page.look(base, 'fill');
  const runs: Run[] = [];
  const read = (el: HtmlElement, nth: number): boolean => {
    const weight = page.look(nth, 'font-weight');
    const color = inkOf(page, nth);
    if (!color) return false;
    const marks: Marks = {
      ...(page.look(nth, 'fill') !== ink && { color }),
      ...(weight !== bold && (weight === '700' ? { b: true } : weight === '400' && Number(bold) >= 600 ? { regular: true } : { look: { 'font-weight': weight } })),
    };
    return el.children.every((child) => {
      if (child.type === 'comment') return true;
      if (child.type === 'text') {
        const text = child.value.replace(/\s+/g, ' ');
        const joined = runs.at(-1)?.text.endsWith(' ') ?? true;
        const shown = joined ? text.trimStart() : text;
        if (shown) runs.push({ text: shown, marks });
        return true;
      }
      const inner = drawing.elements.indexOf(child);
      const sameType = child.tag === 'tspan' && child.attrs.every((attr) => SPAN_ATTRIBUTES.has(attr.name)) && SHARED_TYPE.every((property) => page.look(inner, property) === page.look(base, property));
      return sameType && isPlainType(page, inner) && hasNoEffect(page, inner) && read(child, inner);
    });
  };
  if (!read(label, base)) return undefined;
  const last = runs.at(-1);
  if (last) last.text = last.text.trimEnd();
  return normalizeRuns(runs.filter((run) => run.text));
}

function isPlainType(page: DrawingPage, nth: number): boolean {
  return Object.entries(PLAIN_TYPE).every(([property, plain]) => isOneOf(page.look(nth, property), plain));
}

/** The one solid color an element is filled with. */
function inkOf(page: DrawingPage, nth: number, property = 'fill'): string | undefined {
  const color = toRgba(page.look(nth, property));
  return color && color.a > 0 ? formatRgba(color) : undefined;
}

/** The families of the words, when they are not the ones around the drawing and the deck has any of them. */
function familyOf({ page, faces }: DrawingPress, nth: number): string | undefined {
  const written = page.look(nth, 'font-family');
  if (!written || written === page.look('host', 'font-family')) return undefined;
  const known = parseFontFamily(written, faces);
  return known.ok && (known.value !== 'sans-serif' || familyList(written).includes('sans-serif')) ? known.value : undefined;
}

function readLabel(press: DrawingPress, drawing: Drawing, el: HtmlElement): Label | undefined {
  const { page } = press;
  const { elements, view, scale } = drawing;
  const nth = elements.indexOf(el);
  if (el.tag !== 'text' || LAID_OUT.some((name) => attributeValue(el, name) !== undefined)) return undefined;
  const written = [attributeValue(el, 'x'), attributeValue(el, 'y')];
  if (!written.every(isPlainPlace) || !isPlainType(page, nth)) return undefined;
  for (let around: HtmlElement | null = el; around; around = around.parent) {
    if ((around !== el && around !== drawing.root && around.tag !== 'g') || !hasNoEffect(page, elements.indexOf(around))) return undefined;
  }
  const part = page.part(nth);
  const runs = labelRuns(drawing, page, el);
  const color = inkOf(page, nth);
  const size = parseFloat(page.look(nth, 'font-size')) * scale;
  if (!part || !runs?.length || !color || !(size >= 8 && size <= 1000)) return undefined;

  const { box, matrix: [a, b, c, d, e, f] } = part;
  if (Math.abs(a - d) > 1e-3 || Math.abs(b + c) > 1e-3 || Math.abs(Math.hypot(a, b) - 1) > 1e-3) return undefined;
  const drawn = (x: number, y: number) => ({ x: a * x + c * y + e, y: b * x + d * y + f });
  const [startX = 0, startY = 0] = written.map((value) => parseFloat(value ?? '0'));
  const anchored = drawn(startX, startY);
  if (anchored.x < view.x || anchored.y < view.y || anchored.x > view.x + view.w || anchored.y > view.y + view.h) return undefined;

  const middle = drawn(box.x + box.w / 2, box.y + box.h / 2);
  const turn = round2((Math.atan2(b, a) * 180) / Math.PI);
  const anchor = page.look(nth, 'text-anchor');
  const align = anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left';
  const differs = (property: string): boolean => page.look(nth, property) !== page.look('host', property);
  const spacing = parseFloat(page.look(nth, 'letter-spacing')) || 0;
  const style: StyleMap = {
    'text-align': align,
    color,
    'font-size': pxValue(size),
    'line-height': '1.2',
    'white-space': 'nowrap',
    'font-weight': page.look(nth, 'font-weight') || '400',
    ...(differs('font-style') && { 'font-style': page.look(nth, 'font-style') }),
    ...(differs('letter-spacing') && { 'letter-spacing': pxValue(spacing * scale) }),
    ...(differs('text-transform') && { 'text-transform': page.look(nth, 'text-transform') }),
  };
  const family = familyOf(press, nth);
  if (family) style['font-family'] = family;

  const piece: Piece = (x, y, room) => {
    const center = { x: x + (middle.x - view.x) * scale, y: y + (middle.y - view.y) * scale };
    const reach = (box.w * scale) / 2;
    const top = offset(turn ? center.y : center.y - size * 0.6);
    const place: StyleMap = turn || align === 'center' || (align === 'right' && !room)
      ? { left: offset(center.x), top, transform: formatTransform({ translateX: '-50%', ...(turn && { translateY: '-50%', rotate: turn }) }) }
      : align === 'right'
        ? { right: offset(room!.w - center.x - reach), top }
        : { left: offset(center.x - reach), top };
    const node: TextNode = { kind: 'text', tag: 'p', runs, style: { position: 'absolute', ...place, ...style } };
    return node;
  };
  return { el, middle, half: { w: box.w / 2, h: box.h / 2 }, turn, piece };
}

function isOnLabel(label: Label, at: { x: number; y: number }, slack: number): boolean {
  const angle = (label.turn * Math.PI) / 180;
  const dx = at.x - label.middle.x;
  const dy = at.y - label.middle.y;
  const along = dx * Math.cos(angle) + dy * Math.sin(angle);
  const across = dy * Math.cos(angle) - dx * Math.sin(angle);
  return Math.abs(along) <= label.half.w + slack && Math.abs(across) <= label.half.h;
}

/**
 * Turns the words of a drawing into text, when the press is on some of them:
 * all of them at once, or only the pressed ones when the slide has no room
 * for all.
 */
export function liftLabels(press: DrawingPress): DrawingSplitResult {
  const node = nodeAt(press.slide, press.path);
  const drawing = node?.kind === 'svg' && mayComeApart(press.slide, press.path, node) ? readDrawing(press) : undefined;
  if (!drawing) return undefined;
  const labels = drawing.layers.flatMap((el) => readLabel(press, drawing, el) ?? []);
  const pressed = labels.findLast((label) => isOnLabel(label, press.at, WORD_SLACK / drawing.scale));
  if (!pressed) return undefined;
  const lift = (lifted: readonly Label[]): DrawingSplitResult => {
    const left = new Set(drawing.layers.filter((el) => !lifted.some((label) => label.el === el)));
    return apart(press, drawing, left, lifted.map((label) => label.piece), lifted.indexOf(pressed));
  };
  const all = lift(labels);
  return all === 'full' && labels.length > 1 ? lift([pressed]) : all;
}

/* -------------------------------------------------------------------------- */
/* Shapes                                                                      */
/* -------------------------------------------------------------------------- */

/** Paint whose place depends on the size of the whole drawing: which extents must be written out, by element. */
const EXTENTS: Record<string, readonly string[]> = {
  lineargradient: ['x2'],
  radialgradient: ['cx', 'cy', 'r'],
  filter: ['x', 'y', 'width', 'height'],
  mask: ['x', 'y', 'width', 'height'],
};

/** True when a part of the drawing would look otherwise in a drawing of another size. */
function dependsOnWhole({ source, root, elements }: Drawing): boolean {
  if (/mix-blend-mode|transform-origin/i.test(source)) return true;
  if (['opacity', 'filter', 'mask', 'clip-path', 'style'].some((name) => attributeValue(root, name) !== undefined)) return true;
  return elements.some((el) => {
    if (el === root) return false;
    if (el.tag === 'svg' || el.tag === 'symbol' || el.tag === 'image') return true;
    const inPercent = el.attrs.some((attr) => attr.value?.includes('%'));
    if (!PAINT_SOURCES.has(el.tag)) return inPercent;
    if (!el.attrs.some((attr) => attr.value === 'userSpaceOnUse')) return false;
    return inPercent || Boolean(EXTENTS[el.tag]?.some((name) => attributeValue(el, name) === undefined));
  });
}

/** What a border and a background cannot show of an outline, each with the only values they can. */
const PLAIN_OUTLINE: Record<string, readonly string[]> = {
  'fill-opacity': ['1'],
  'stroke-opacity': ['1'],
  'stroke-dasharray': ['none'],
  'stroke-linejoin': ['miter'],
  'vector-effect': ['none'],
  filter: ['none'],
  'clip-path': ['none'],
  'mask-image': ['none'],
};

const edgesOf = ({ x, y, w, h }: Rect): number[] => [x, y, x + w, y + h];

/** A rectangle or an ellipse as a shape, when a shape looks just like it. */
function shapePiece(press: DrawingPress, drawing: Drawing, el: HtmlElement, ink: Rect): Piece | undefined {
  const { page } = press;
  const { scale, view } = drawing;
  const nth = drawing.elements.indexOf(el);
  const round = el.tag === 'circle' || el.tag === 'ellipse';
  if ((!round && el.tag !== 'rect') || drawing.hasSheet || elementChildren(el).some((child) => child.tag !== 'title' && child.tag !== 'desc')) return undefined;
  for (let around = el.parent; around; around = around.parent) if (around.tag === 'a') return undefined;
  const part = page.part(nth);
  if (!part || ![1, 0, 0, 1].every((plain, i) => Math.abs(part.matrix[i]! - plain) < 1e-4)) return undefined;
  if (!Object.entries(PLAIN_OUTLINE).every(([property, plain]) => isOneOf(page.look(nth, property), plain))) return undefined;

  const fill = inkOf(page, nth);
  const stroke = inkOf(page, nth, 'stroke');
  if ((!fill && page.look(nth, 'fill') !== 'none') || (!stroke && !isOneOf(page.look(nth, 'stroke'), ['none']))) return undefined;
  const line = stroke ? parseFloat(page.look(nth, 'stroke-width')) || 0 : 0;
  if (line * scale > BORDER_MAX || (!fill && !line)) return undefined;

  const across = parseFloat(page.look(nth, 'rx'));
  const down = parseFloat(page.look(nth, 'ry'));
  const corner = round ? 0 : (Number.isNaN(across) ? down : across) || 0;
  const { w, h } = part.box;
  if (!round && Math.abs(corner - (Number.isNaN(down) ? corner : down)) > 0.01) return undefined;
  const radius = corner ? (corner + line / 2) * scale : 0;
  if (radius > CORNER_MAX || corner > Math.min(w, h) / 2) return undefined;

  const box = { x: part.box.x + part.matrix[4] - line / 2, y: part.box.y + part.matrix[5] - line / 2, w: w + line, h: h + line };
  const slack = Math.max(6, press.size.w / 200) / scale;
  const inked = edgesOf(ink);
  if (edgesOf(box).some((edge, i) => Math.abs(edge - inked[i]!) > slack)) return undefined;

  const opacity = Number(page.look(nth, 'opacity') || 1);
  return (x, y) => {
    const node: ShapeNode = {
      kind: 'shape',
      shape: round ? 'ellipse' : radius ? 'rounded' : 'rect',
      style: patchStyle(pinned(x + (box.x - view.x) * scale, y + (box.y - view.y) * scale, box.w * scale, box.h * scale), {
        background: fill,
        border: line ? `${pxValue(line * scale)} solid ${stroke}` : undefined,
        'border-radius': radius ? pxValue(radius) : undefined,
        opacity: opacity < 1 ? formatNumber(opacity) : undefined,
      }),
    };
    return node;
  };
}

/** The last of the drawing's layers that paints within `reach` px of the press. */
async function topmostNear(press: DrawingPress, drawing: Drawing, reach: number): Promise<number | undefined> {
  const { layers, view, scale } = drawing;
  const by = reach / scale;
  const near = { x: press.at.x - by, y: press.at.y - by, w: by * 2, h: by * 2 };
  const paints = async (from: number): Promise<boolean> => (await paintedBy(press, drawing, layers.slice(from), view, near)) !== null;
  if (!(await paints(0))) return undefined;
  let found = 0;
  for (let beyond = layers.length; beyond - found > 1; ) {
    const middle = (found + beyond) >> 1;
    if (await paints(middle)) found = middle;
    else beyond = middle;
  }
  return found;
}

function paintedBy({ page }: DrawingPress, drawing: Drawing, layers: readonly HtmlElement[], view: Rect, within?: Rect): Promise<Rect | null> {
  return page.painted(drawingOf(drawing, new Set(layers), view), layers.map((el) => drawing.elements.indexOf(el)), within);
}

/**
 * Lifts the topmost thing drawn at the press out of the drawing. What was
 * drawn over it goes into one more drawing that lies over it still.
 */
export async function liftShape(press: DrawingPress): Promise<DrawingSplitResult> {
  const node = nodeAt(press.slide, press.path);
  if (node?.kind !== 'svg' || node.link || !mayComeApart(press.slide, press.path, node)) return undefined;
  const drawing = readDrawing(press);
  if (!drawing || drawing.layers.length === 0 || dependsOnWhole(drawing)) return undefined;
  const { layers, view } = drawing;
  let found: number | undefined;
  for (const reach of REACHES) found ??= await topmostNear(press, drawing, reach);
  if (found === undefined) return undefined;

  const el = layers[found]!;
  const ink = await paintedBy(press, drawing, [el], view);
  if (!ink) return undefined;
  const others = layers.filter((layer) => layer !== el);
  const alone = others.length === 0 || (await paintedBy(press, drawing, others, view)) === null;
  const loose = isDrawingPiece(press.slide, press.path) && !node.alt && ink.w * ink.h < view.w * view.h * TIGHT;
  if (alone && !loose) return undefined;

  const lifted = shapePiece(press, drawing, el, ink) ?? drawingPiece(drawing, node, [el], ink);
  const above = layers.slice(found + 1);
  const covered = above.length > 0 && (await paintedBy(press, drawing, above, view)) !== null;
  const pieces = covered ? [lifted, drawingPiece(drawing, node, above, view)] : [lifted];
  return apart(press, drawing, new Set(covered ? layers.slice(0, found) : others), pieces, 0);
}
