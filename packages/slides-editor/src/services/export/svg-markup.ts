/**
 * Reads the markup of an SVG for the exports that carry a drawing over as
 * shapes or as a simpler drawing. It is stricter than a browser: whatever it
 * does not know makes the whole reading fail, and the drawing goes into the
 * file as a picture instead.
 */

/** An element of a drawing. */
export interface SvgElement {
  name: string;
  attributes: ReadonlyMap<string, string>;
  children: SvgElement[];
  /** Its own text, without that of its children. */
  text: string;
}

/** `[a, b, c, d, e, f]` of an affine transform. */
export type Matrix = readonly [number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

const REFERENCES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Plain text of character data, or null when it refers to something unknown. */
function plainText(raw: string): string | null {
  const [first = '', ...rest] = raw.split('&');
  let text = first;
  for (const part of rest) {
    const end = part.indexOf(';');
    const name = part.slice(0, end);
    let character = end > 0 ? REFERENCES[name] : undefined;
    if (character === undefined && end > 1 && name[0] === '#') {
      const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      if (code > 0 && code <= 0x10ffff) character = String.fromCodePoint(code);
    }
    if (character === undefined) return null;
    text += character + part.slice(end + 1);
  }
  return text;
}

const NAME = /[A-Za-z_][\w:.-]*/y;
const SPACE = /\s*/y;

/** Walks the markup once, from tag to tag. */
class Reader {
  private at = 0;
  private readonly source: string;

  constructor(source: string) {
    this.source = source;
  }

  document(): SvgElement | null {
    this.skip(SPACE);
    if (this.source.startsWith('<?xml ', this.at) && !this.past('?>')) return null;
    if (!this.blank()) return null;
    const root = this.element(0);
    return root && this.blank() && this.at === this.source.length ? root : null;
  }

  private skip(pattern: RegExp): string {
    pattern.lastIndex = this.at;
    const found = pattern.exec(this.source)?.[0] ?? '';
    this.at += found.length;
    return found;
  }

  private past(mark: string): boolean {
    const end = this.source.indexOf(mark, this.at);
    if (end < 0) return false;
    this.at = end + mark.length;
    return true;
  }

  private take(mark: string): boolean {
    if (!this.source.startsWith(mark, this.at)) return false;
    this.at += mark.length;
    return true;
  }

  /** Spaces and comments. */
  private blank(): boolean {
    this.skip(SPACE);
    while (this.take('<!--')) {
      if (!this.past('-->')) return false;
      this.skip(SPACE);
    }
    return true;
  }

  private element(depth: number): SvgElement | null {
    if (depth > 64 || !this.take('<')) return null;
    const name = this.skip(NAME);
    if (!name) return null;
    const attributes = new Map<string, string>();
    for (;;) {
      const gap = this.skip(SPACE);
      if (this.take('/>')) return { name, attributes, children: [], text: '' };
      if (this.take('>')) break;
      const key = this.skip(NAME);
      this.skip(SPACE);
      if (!gap || !key || attributes.has(key) || !this.take('=')) return null;
      this.skip(SPACE);
      const quote = this.source[this.at];
      const end = quote === '"' || quote === "'" ? this.source.indexOf(quote, this.at + 1) : -1;
      const raw = this.source.slice(this.at + 1, end);
      const value = end < 0 || raw.includes('<') ? null : plainText(raw);
      if (value === null) return null;
      attributes.set(key, value);
      this.at = end + 1;
    }
    const children: SvgElement[] = [];
    let text = '';
    for (;;) {
      const next = this.source.indexOf('<', this.at);
      if (next < 0) return null;
      const words = plainText(this.source.slice(this.at, next));
      if (words === null) return null;
      text += words;
      this.at = next;
      if (this.take('<!--')) {
        if (!this.past('-->')) return null;
      } else if (this.take('</')) {
        const closed = this.skip(NAME);
        this.skip(SPACE);
        return closed === name && this.take('>') ? { name, attributes, children, text } : null;
      } else {
        const child = this.element(depth + 1);
        if (!child) return null;
        children.push(child);
      }
    }
  }
}

/** The drawing's root `<svg>`, or null when the markup is not plain, well-formed SVG. */
export function readSvg(markup: string): SvgElement | null {
  const root = new Reader(markup.replace(/^\uFEFF/, '')).document();
  return root?.name === 'svg' ? root : null;
}

/** Attributes that say nothing about how a drawing looks. */
export function isSilentAttribute(name: string): boolean {
  return ['class', 'role', 'version', 'focusable', 'xmlns'].includes(name) || ['aria-', 'data-', 'xmlns:'].some((prefix) => name.startsWith(prefix));
}

/** The numbers of a list, or null when anything else is in it. */
export function numberList(text: string): number[] | null {
  // A minus sign also starts the next number, except in an exponent.
  const spaced = text.replaceAll('-', ' -').replace(/e -/gi, 'e-');
  const parts = spaced.split(/[\s,]+/).filter(Boolean);
  const numbers = parts.map((part) => (/[^-+.\de]/i.test(part) ? NaN : Number(part)));
  return numbers.every(Number.isFinite) ? numbers : null;
}

/** A plain length: a number, or px. */
export function svgLength(text: string | undefined): number | null {
  const numbers = numberList((text ?? '').trim().replace(/px$/, ''));
  return numbers?.length === 1 ? numbers[0]! : null;
}

/** `outer` applied after `inner`. */
export function compose(outer: Matrix, inner: Matrix): Matrix {
  const [a, b, c, d, e, f] = outer;
  const [g, h, i, j, k, l] = inner;
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

export function applyMatrix([a, b, c, d, e, f]: Matrix, x: number, y: number): [number, number] {
  return [a * x + c * y + e, b * x + d * y + f];
}

/** One transform function as a matrix. */
function transformStep(name: string, values: readonly number[]): Matrix | null {
  const [p = 0, q, r] = values;
  const radians = (p * Math.PI) / 180;
  switch (values.length ? name : '') {
    case 'matrix':
      return values.length === 6 ? [p, q!, r!, values[3]!, values[4]!, values[5]!] : null;
    case 'translate':
      return values.length <= 2 ? [1, 0, 0, 1, p, q ?? 0] : null;
    case 'scale':
      return values.length <= 2 ? [p, 0, 0, q ?? p, 0, 0] : null;
    case 'skewX':
      return values.length === 1 ? [1, 0, Math.tan(radians), 1, 0, 0] : null;
    case 'skewY':
      return values.length === 1 ? [1, Math.tan(radians), 0, 1, 0, 0] : null;
    case 'rotate': {
      const turn: Matrix = [Math.cos(radians), Math.sin(radians), -Math.sin(radians), Math.cos(radians), 0, 0];
      if (values.length === 1) return turn;
      return values.length === 3 ? compose(compose([1, 0, 0, 1, q!, r!], turn), [1, 0, 0, 1, -q!, -r!]) : null;
    }
    default:
      return null;
  }
}

/** The matrix of a `transform` attribute, or null when it holds something unknown. */
export function svgTransform(text: string | undefined): Matrix | null {
  let matrix = IDENTITY;
  const steps = (text ?? '').split(')');
  if (steps.pop()!.trim()) return null;
  for (const step of steps) {
    const [name = '', list = '', extra] = step.split('(');
    const values = numberList(list);
    const next = values && extra === undefined ? transformStep(name.replace(/^[\s,]+|\s+$/g, ''), values) : null;
    if (!next) return null;
    matrix = compose(matrix, next);
  }
  return matrix;
}

/** Where a view box lands in a frame of `width` by `height`; null for a `preserveAspectRatio` other than `none` and the usual one. */
export function viewBoxMatrix(root: SvgElement, width: number, height: number): Matrix | null {
  const written = root.attributes.get('viewBox');
  if (written === undefined) return IDENTITY;
  const box = numberList(written);
  if (box?.length !== 4 || box[2]! <= 0 || box[3]! <= 0) return null;
  const [x, y, w, h] = box as [number, number, number, number];
  const fit = (root.attributes.get('preserveAspectRatio') ?? 'xMidYMid meet').trim().split(/\s+/);
  if (fit[0] === 'none') return [width / w, 0, 0, height / h, (-x * width) / w, (-y * height) / h];
  if (fit[0] !== 'xMidYMid' || (fit[1] ?? 'meet') !== 'meet') return null;
  const scale = Math.min(width / w, height / h);
  return [scale, 0, 0, scale, width / 2 - (x + w / 2) * scale, height / 2 - (y + h / 2) * scale];
}

/** The declarations of a `style` attribute, or null when one is not plain. */
export function styleDeclarations(text: string | undefined): Map<string, string> | null {
  const found = new Map<string, string>();
  for (const part of (text ?? '').split(';')) {
    if (!part.trim()) continue;
    const colon = part.indexOf(':');
    const value = part.slice(colon + 1).trim();
    if (colon < 1 || !value || value.includes('!')) return null;
    found.set(part.slice(0, colon).trim().toLowerCase(), value);
  }
  return found;
}
