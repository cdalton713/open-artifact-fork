/** The one color a drawing is made in, and the same drawing in another. */
import { attributeValue, elementChildren, escapeAttribute, getAttribute, parseHtml, walkElements, type HtmlElement } from '@openartifactsai/dc/html';
import { formatRgba, toRgba } from './css/color.ts';
import { readInlinePicture } from './inline-pictures.ts';
import { LIMITS } from './limits.ts';
import type { SlideNode } from './model.ts';
import { svgMarkupProblem } from './svg-guard.ts';

const SHAPES = new Set(['rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text']);
/** What shows something this cannot name the color of. */
const OPAQUE = new Set(['use', 'image', 'svg', 'switch']);
const SIDES = ['fill', 'stroke'] as const;
type Side = (typeof SIDES)[number];

/** One color an element draws with. */
interface Stroke {
  el: HtmlElement;
  side: Side;
  /** As {@link formatRgba} writes it; undefined for a gradient and the like. */
  color: string | undefined;
}

interface Inked {
  color: string;
  strokes: Stroke[];
}

const propertyOf = (rule: string): string => rule.split(':', 1)[0]!.trim().toLowerCase();

function declared(el: HtmlElement, property: string): string {
  const own = (attributeValue(el, 'style') ?? '').split(';').findLast((rule) => propertyOf(rule) === property);
  const value = own?.slice(own.indexOf(':') + 1).replace(/!important\s*$/i, '') ?? attributeValue(el, property) ?? '';
  return value.trim();
}

function inherited(el: HtmlElement | null, property: string): string | undefined {
  for (let at = el; at; at = at.parent) {
    const value = declared(at, property);
    if (value && value !== 'inherit') return value;
  }
  return undefined;
}

function strokesOf(elements: readonly HtmlElement[], around: string): Stroke[] {
  return elements.flatMap((el) =>
    SIDES.flatMap((side): Stroke[] => {
      if (side === 'fill' && el.tag === 'line') return [];
      let paint = inherited(el, side) ?? (side === 'fill' ? '#000' : 'none');
      if (/^(?:none|transparent)$/i.test(paint)) return [];
      if (paint.toLowerCase() === 'currentcolor') paint = inherited(el, 'color') ?? around;
      const color = toRgba(paint);
      return [{ el, side, color: color ? formatRgba(color) : undefined }];
    }),
  );
}

/** What a drawing shows, looking into its groups; null when part of it has colors of its own. */
function shapesIn(parent: HtmlElement): HtmlElement[] | null {
  const shapes: HtmlElement[] = [];
  for (const el of elementChildren(parent)) {
    if (OPAQUE.has(el.tag)) return null;
    if (SHAPES.has(el.tag)) shapes.push(el);
    if (el.tag !== 'g' && el.tag !== 'a') continue;
    const inside = shapesIn(el);
    if (!inside) return null;
    shapes.push(...inside);
  }
  return shapes;
}

function readInk(markup: string, around: string): Inked | undefined {
  const root = elementChildren(parseHtml(markup)).find((el) => el.tag === 'svg');
  const shapes = root ? shapesIn(root) : null;
  if (!root || !shapes) return undefined;
  const spans: HtmlElement[] = [];
  const markers: HtmlElement[] = [];
  let hasSheet = false;
  walkElements([root], (el) => {
    if (el.tag === 'tspan') spans.push(el);
    else if (el.tag === 'marker') markers.push(el);
    else if (el.tag === 'style') hasSheet = true;
  });
  // A sheet's colors win over the ones written on the shapes.
  if (hasSheet) return undefined;

  const strokes = strokesOf([...shapes, ...spans], around);
  const only = shapes.length === 1 && shapes[0]!.tag !== 'text' ? shapes[0]! : undefined;
  const color = strokes.at(only && inherited(only, 'fill') === undefined ? -1 : 0)?.color;
  if (color === undefined) return undefined;
  const inIt = strokes.filter((stroke) => stroke.color === color);
  if (!only && inIt.length < strokes.length) return undefined;
  const heads = strokesOf(markers.flatMap((marker) => shapesIn(marker) ?? []), around);
  return { color, strokes: [...inIt, ...heads.filter((stroke) => stroke.color === color)] };
}

/** The element's start tag painted in `color` on `sides`. */
function repainted(source: string, el: HtmlElement, sides: readonly Side[], color: string): string {
  const edits: { start: number; end: number; text: string }[] = [];
  const style = getAttribute(el, 'style');
  let rules = style?.value ?? '';
  for (const side of sides) {
    const next = rules
      .split(';')
      .map((rule) => (propertyOf(rule) === side ? `${side}:${color}` : rule))
      .join(';');
    if (next !== rules) {
      rules = next;
      continue;
    }
    const written = getAttribute(el, side);
    const after = el.start + 1 + el.rawTag.length;
    edits.push(written ? { start: written.start, end: written.end, text: `${side}="${color}"` } : { start: after, end: after, text: ` ${side}="${color}"` });
  }
  if (style && rules !== style.value) edits.push({ start: style.start, end: style.end, text: `style="${escapeAttribute(rules)}"` });
  let tag = source.slice(el.start, el.openEnd);
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    tag = tag.slice(0, start - el.start) + text + tag.slice(end - el.start);
  }
  return tag;
}

/**
 * The color every shape and word of an `<svg>` is drawn in; undefined when there is more than one, or one that cannot
 * be told. A drawing of a single shape may have a second color, which is left as it is. `around` is what `currentColor`
 * stands for outside the drawing.
 */
export function svgInkColor(markup: string, around = '#000'): string | undefined {
  return readInk(markup, around)?.color;
}

/** The drawing with its ink in `color`, arrowheads too. The same text when it has no single ink or would grow too large. */
export function withSvgInk(markup: string, color: string, around = '#000'): string {
  const next = toRgba(color);
  const ink = readInk(markup, around);
  if (!next || !ink) return markup;
  const sides = new Map<HtmlElement, Side[]>();
  for (const { el, side } of ink.strokes) sides.set(el, [...(sides.get(el) ?? []), side]);
  let out = markup;
  for (const el of [...sides.keys()].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, el.start) + repainted(markup, el, sides.get(el)!, formatRgba(next)) + out.slice(el.openEnd);
  }
  return new TextEncoder().encode(out).length > LIMITS.svgBytes || svgMarkupProblem(out) ? markup : out;
}

/* -------------------------------------------------------------------------- */
/* On a slide                                                                  */
/* -------------------------------------------------------------------------- */

const SVG_ADDRESS = 'data:image/svg+xml';
const holdsSvg = (src: string): boolean => src.slice(0, SVG_ADDRESS.length).toLowerCase() === SVG_ADDRESS;

function readAddress(src: string): string | undefined {
  if (!holdsSvg(src)) return undefined;
  const read = readInlinePicture(src);
  if ('problem' in read) return undefined;
  const comma = read.src.indexOf(',');
  const body = read.src.slice(comma + 1);
  if (!/;\s*base64$/i.test(read.src.slice(0, comma))) return decodeURIComponent(body);
  return new TextDecoder().decode(Uint8Array.from(atob(body), (char) => char.charCodeAt(0)));
}

const known = new WeakMap<SlideNode, Map<string, string | undefined>>();

/** The one color of a drawing on a slide, written there or as a picture's address; `around` is the color of the words around it. */
export function inkOfDrawing(node: SlideNode, around = '#000'): string | undefined {
  if (node.kind !== 'svg' && (node.kind !== 'image' || node.video || !node.src || !holdsSvg(node.src))) return undefined;
  const colors = known.get(node) ?? new Map<string, string | undefined>();
  known.set(node, colors);
  if (!colors.has(around)) {
    const markup = node.kind === 'svg' ? node.markup : readAddress(node.src!);
    // A picture's own file knows nothing of the slide's colors.
    colors.set(around, markup ? svgInkColor(markup, node.kind === 'svg' ? (node.style.color ?? around) : undefined) : undefined);
  }
  return colors.get(around);
}

/** The drawing in another color; the same node when it is not in a single one. */
export function withDrawingInk<T extends SlideNode>(node: T, color: string, around = '#000'): T {
  if (inkOfDrawing(node, around) === undefined) return node;
  if (node.kind === 'svg') {
    const markup = withSvgInk(node.markup, color, node.style.color ?? around);
    return markup === node.markup ? node : { ...node, markup };
  }
  if (node.kind !== 'image') return node;
  const before = readAddress(node.src!)!;
  const after = withSvgInk(before, color);
  const src = `data:image/svg+xml,${encodeURIComponent(after)}`;
  return after === before || 'problem' in readInlinePicture(src) ? node : { ...node, src };
}
