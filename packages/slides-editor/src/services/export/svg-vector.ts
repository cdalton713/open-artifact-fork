/**
 * An SVG picture as the plain kind of SVG that PowerPoint draws the way a
 * browser does, so the picture stays sharp at any size. The file always
 * carries a pixel copy as well; a drawing with anything else in it goes in
 * as that copy alone.
 */

import { parseSvgPath } from '@openartifactsai/canvas-engine/protocol';
import { compose, isSilentAttribute, numberList, readSvg, styleDeclarations, svgLength, svgTransform, viewBoxMatrix, type Matrix, type SvgElement } from './svg-markup.ts';

/** Longest SVG that is rewritten, in base64 characters. */
const MOST_CHARACTERS = 100_000;
/** Most uses of a gradient and gradient stops together. */
const MOST_GRADIENT_PARTS = 100;
const LONGEST_TEXT = 200;
const LONGEST_OUTLINE = 6000;

const COLOR_NAMES = new Set(['none', 'black', 'white', 'gray', 'grey', 'silver', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'navy', 'purple']);
/** Fonts every office app has. */
const FONTS = ['arial', 'georgia', 'verdana', 'times new roman', 'courier new'];

type Check = (value: string) => boolean;

const oneOf = (...words: string[]): Check => (value) => words.includes(value);
const isLength: Check = (value) => svgLength(value) !== null;
const isSize: Check = (value) => (svgLength(value) ?? -1) >= 0;
const isShare: Check = (value) => !value.endsWith('px') && (svgLength(value) ?? -1) >= 0 && Number(value) <= 1;
const isPlacement: Check = (value) => svgTransform(value) !== null;

const isColor: Check = (value) => {
  if (COLOR_NAMES.has(value) || /^#(?:[\da-f]{3}){1,2}$/i.test(value)) return true;
  const channels = value.startsWith('rgb(') && value.endsWith(')') ? value.slice(4, -1).split(',') : [];
  return channels.length === 3 && channels.every((channel) => /^\d{1,3}$/.test(channel.trim()) && Number(channel) <= 255);
};

/** The id of the gradient a fill refers to. */
const gradientOf = (fill: string | undefined): string | undefined => /^url\(#([\w-]+)\)$/.exec(fill ?? '')?.[1];

const isOutline: Check = (value) => {
  if (value.length > LONGEST_OUTLINE || /[^\s\d.,+\-eMLHVCSQTAZ]/i.test(value)) return false;
  try {
    parseSvgPath(value);
    return true;
  } catch {
    return false;
  }
};

/** Paint and type, written as attributes or in `style`. */
const LOOK: Record<string, Check> = {
  fill: (value) => isColor(value) || gradientOf(value) !== undefined,
  stroke: isColor,
  'stop-color': isColor,
  opacity: isShare,
  'fill-opacity': isShare,
  'stroke-opacity': isShare,
  'stop-opacity': isShare,
  'stroke-width': isSize,
  'stroke-miterlimit': (value) => isSize(value) && !value.endsWith('px'),
  'stroke-linecap': oneOf('butt', 'round', 'square'),
  'stroke-linejoin': oneOf('miter', 'round', 'bevel'),
  'fill-rule': oneOf('nonzero', 'evenodd'),
  'font-size': isSize,
  'font-style': oneOf('normal', 'italic'),
  'font-weight': (value) => value === 'normal' || value === 'bold' || /^[1-9]00$/.test(value),
  'font-family': (value) => !/[^\w\s,'-]/.test(value) && FONTS.includes(value.split(',')[0]!.replaceAll("'", '').trim().toLowerCase()),
  'text-anchor': oneOf('start', 'middle', 'end'),
};

/** Shape and place, written as attributes only. */
const PLACE: Record<string, Check> = {
  id: (value) => /^[\w-]+$/.test(value),
  d: isOutline,
  points: (value) => value.length <= LONGEST_OUTLINE && (numberList(value)?.length ?? 1) % 2 === 0,
  transform: isPlacement,
  gradientTransform: isPlacement,
  gradientUnits: oneOf('userSpaceOnUse', 'objectBoundingBox'),
  offset: (value) => isShare(value) || (value.endsWith('%') && isShare(String((svgLength(value.slice(0, -1)) ?? -1) / 100))),
};
for (const name of ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'fx', 'fy']) PLACE[name] = isLength;
for (const name of ['r', 'rx', 'ry', 'width', 'height']) PLACE[name] = isSize;

const OUTLINES = ['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon'];
const isGradient = (name: string): boolean => name === 'linearGradient' || name === 'radialGradient';
const isGroup = (name: string): boolean => name === 'g' || name === 'svg';

function mayHold(parent: string, child: string): boolean {
  if (isGradient(parent)) return child === 'stop';
  if (parent === 'defs') return isGradient(child);
  return isGroup(parent) && (OUTLINES.includes(child) || isGroup(child) || isGradient(child) || child === 'defs' || child === 'text');
}

/** The rectangle a drawing covers, in its own coordinates: `[x, y, width, height]`. */
type View = readonly [number, number, number, number];

/** What a drawing's own attributes say about its frame rather than about its look. */
const FRAMING = ['x', 'y', 'width', 'height', 'viewBox', 'preserveAspectRatio'];

function viewOf(svg: SvgElement): View | null {
  const written = svg.attributes.get('viewBox');
  const view = written === undefined ? [0, 0, svgLength(svg.attributes.get('width')) ?? 0, svgLength(svg.attributes.get('height')) ?? 0] : numberList(written);
  return view?.length === 4 && view[2]! > 0 && view[3]! > 0 ? (view as [number, number, number, number]) : null;
}

const stretched = (svg: SvgElement): boolean => svg.attributes.get('preserveAspectRatio')?.trim() === 'none';

/** The drawing's own rectangle when it covers a `width` by `height` frame without bars. */
function coveredView(svg: SvgElement, view: View, width: number, height: number): View | null {
  return stretched(svg) || Math.abs(((view[2] / view[3]) * height) / width - 1) < 0.01 ? view : null;
}

/** Writes the accepted parts of one drawing. Every method answers null for anything else. */
class PlainWriter {
  private readonly ids: string[] = [];
  private readonly gradients = new Set<string>();
  private readonly used = new Set<string>();
  private gradientParts = 0;

  /** `view` is what the element's surroundings cover, for a drawing within a drawing. */
  inside(element: SvgElement, view: View | null): string | null {
    if (element.text.trim()) return null;
    let out = '';
    for (const child of element.children) {
      if ((child.name === 'title' || child.name === 'desc') && !child.children.length) continue;
      const written = mayHold(element.name, child.name) ? this.element(child, view) : null;
      if (written === null) return null;
      out += written;
    }
    return out;
  }

  /** Whether every gradient in use is there once, with stops, and there are few enough. */
  gradientsHold(): boolean {
    return this.gradientParts <= MOST_GRADIENT_PARTS && [...this.used].every((id) => this.gradients.has(id) && this.ids.filter((other) => other === id).length === 1);
  }

  attributes(element: SvgElement): string | null {
    const { name, children } = element;
    const style = styleDeclarations(element.attributes.get('style'));
    if (!style) return null;
    const placing = new Map([...element.attributes].filter(([key]) => !Object.hasOwn(LOOK, key) && !this.leaves(element, key)));
    const look = new Map([...element.attributes].filter(([key]) => Object.hasOwn(LOOK, key)));
    for (const [key, value] of style) if (key !== 'overflow' && key !== 'box-sizing') look.set(key, value);

    const shares = isGradient(name) && placing.get('gradientUnits') !== 'userSpaceOnUse';
    const placed = [...placing].every(([key, value]) => {
      const check = Object.hasOwn(PLACE, key) ? PLACE[key] : undefined;
      // Within the box of what it fills, a gradient is also placed by percentages.
      return check?.(shares && value.endsWith('%') && !key.startsWith('gradient') && key !== 'id' ? value.slice(0, -1) : value);
    });
    if (!placed || ![...look].every(([key, value]) => Object.hasOwn(LOOK, key) && LOOK[key]!(value))) return null;
    const written = [...placing, ...look];
    if (written.some(([, value]) => /[\t\r\n]/.test(value))) return null;

    // The defaults of these reach over the whole page, which office apps read differently.
    if (isGradient(name) && !shares && !(name === 'linearGradient' ? ['x2'] : ['cx', 'cy', 'r']).every((key) => placing.has(key))) return null;
    if (name === 'text' && !look.has('font-family')) return null;
    const gradient = gradientOf(look.get('fill'));
    if (gradient !== undefined) {
      if (isGroup(name) || name === 'defs' || isGradient(name)) return null;
      this.used.add(gradient);
    }
    if (gradient !== undefined || name === 'stop') this.gradientParts += 1;
    const id = placing.get('id');
    if (id !== undefined) this.ids.push(id);
    if (id !== undefined && isGradient(name) && children.length) this.gradients.add(id);
    return written.map(([key, value]) => ` ${key}="${value}"`).join('');
  }

  private leaves({ name }: SvgElement, key: string): boolean {
    return key === 'style' || key === 'overflow' || key === 'box-sizing' || isSilentAttribute(key) || (name === 'svg' && FRAMING.includes(key));
  }

  private element(element: SvgElement, view: View | null): string | null {
    const { name, text, children } = element;
    if (name === 'svg') return this.nested(element, view);
    const attributes = this.attributes(element);
    let content: string | null;
    if (name === 'text') content = children.length || text.length > LONGEST_TEXT ? null : text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    else content = this.inside(element, element.attributes.has('transform') ? null : view);
    return attributes === null || content === null ? null : `<${name}${attributes}>${content}</${name}>`;
  }

  /** A drawing within a drawing that covers the same frame, as a group moved into place. */
  private nested(svg: SvgElement, view: View | null): string | null {
    const own = viewOf(svg);
    if (!view || !own || svg.attributes.has('transform')) return null;
    const [x, y, width, height] = view;
    const covers = [['x', 0, x], ['y', 0, y], ['width', width, width], ['height', height, height]] as const;
    const near = Math.min(width, height) / 1000;
    if (!covers.every(([key, unset, wanted]) => Math.abs((svg.attributes.has(key) ? svgLength(svg.attributes.get(key)) ?? NaN : unset) - wanted) < near)) return null;
    const fit = viewBoxMatrix(svg, width, height);
    const attributes = this.attributes(svg);
    const content = this.inside(svg, coveredView(svg, own, width, height));
    if (!fit || attributes === null || content === null) return null;
    const placed: Matrix = compose([1, 0, 0, 1, x, y], fit);
    return `<g${attributes} transform="matrix(${placed.join(' ')})">${content}</g>`;
  }
}

/** The plain SVG of a picture shown at `width` by `height`, or null when only its pixels can go into the file. */
export function plainSvg(markup: string, width: number, height: number): string | null {
  if (Math.ceil(new TextEncoder().encode(markup).length / 3) * 4 > MOST_CHARACTERS) return null;
  const root = readSvg(markup);
  const view = root && viewOf(root);
  if (!view || root.attributes.has('transform') || !viewBoxMatrix(root, width, height)) return null;
  const writer = new PlainWriter();
  const attributes = writer.attributes(root);
  const content = writer.inside(root, coveredView(root, view, width, height));
  if (attributes === null || content === null || !writer.gradientsHold()) return null;
  const fit = stretched(root) ? ' preserveAspectRatio="none"' : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${view.join(' ')}"${fit}><g${attributes}>${content}</g></svg>`;
}
