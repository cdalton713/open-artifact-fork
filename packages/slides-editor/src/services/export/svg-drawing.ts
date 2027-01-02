/**
 * Simple drawings as shapes: outlines, fills and strokes of an SVG that
 * PowerPoint can draw the same way, each as a free outline. A drawing with
 * anything else in it stays a picture.
 */

import { CMD_C, CMD_L, CMD_M, CMD_Q, CMD_Z, parseSvgPath } from '@openartifactsai/canvas-engine/protocol';
import { polygonOutline, withOpacity, type CssColor, type Rect } from './css.ts';
import type { OutlineStep } from './drawing-xml.ts';
import type { Line } from './ooxml.ts';
import { applyMatrix, compose, isSilentAttribute, numberList, readSvg, styleDeclarations, svgLength, svgTransform, viewBoxMatrix, type Matrix, type SvgElement } from './svg-markup.ts';

/** Most drawings of one file written as shapes; the rest stay pictures. */
export const DRAWINGS_PER_FILE = 100;
const MOST_STEPS = 800;
const MOST_FILLED_POINTS = 500;
const WIDEST_LINE = 1000;
const WIDEST_DASHED_LINE = 6;
/** Longest dash or gap, in line widths. */
const LONGEST_DASH = 8;
/** How far a drawing may reach outside its frame, px. */
const SPILL = 3;
/** Straight pieces a curve is measured with. */
const CURVE_PIECES = 8;

/** One outline of a drawing, px relative to the drawing's frame. */
export interface DrawnShape {
  box: Rect;
  steps: OutlineStep[];
  filled: boolean;
  fill?: CssColor;
  line?: Line;
}

/** Colors of the page the drawing is on. */
export interface DrawingInk {
  /** What `currentColor` is. */
  current: CssColor;
  resolve(value: string): CssColor | null;
}

const PAINT = {
  fill: 'black',
  stroke: 'none',
  color: 'currentcolor',
  'stroke-width': '1',
  'stroke-linecap': 'butt',
  'stroke-linejoin': 'miter',
  'stroke-miterlimit': '4',
  'stroke-dasharray': 'none',
  'stroke-dashoffset': '0',
  'fill-opacity': '1',
  'stroke-opacity': '1',
  'fill-rule': 'nonzero',
};
type PaintName = keyof typeof PAINT;
type Paint = Record<PaintName, string>;

const isPaint = (name: string): name is PaintName => Object.hasOwn(PAINT, name);

const OUTLINES: Record<string, readonly string[]> = {
  path: ['d'],
  line: ['x1', 'y1', 'x2', 'y2'],
  polyline: ['points'],
  polygon: ['points'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
};

/** Path data of an outline element, or null when a number is missing or unknown. */
function pathData(element: SvgElement): string | null {
  const read = (name: string): number | null => (element.attributes.has(name) ? svgLength(element.attributes.get(name)) : 0);
  const { name, attributes } = element;
  if (name === 'path') return attributes.get('d') ?? null;
  if (name === 'polyline' || name === 'polygon') {
    const numbers = numberList(attributes.get('points') ?? '');
    if (!numbers || numbers.length < 4 || numbers.length % 2) return null;
    return `M${numbers.join(' ')}${name === 'polygon' ? 'Z' : ''}`;
  }
  const values = OUTLINES[name]!.map(read);
  if (!values.every((value) => value !== null)) return null;
  if (name === 'line') return `M${values[0]} ${values[1]}L${values[2]} ${values[3]}`;
  if (name === 'rect') {
    const [x, y, w, h, writtenX, writtenY] = values as [number, number, number, number, number, number];
    if (w <= 0 || h <= 0) return null;
    const rx = Math.min(attributes.has('rx') ? writtenX : writtenY, w / 2);
    const ry = Math.min(attributes.has('ry') ? writtenY : writtenX, h / 2);
    if (rx < 0 || ry < 0) return null;
    if (!rx || !ry) return `M${x} ${y}h${w}v${h}h${-w}Z`;
    const turn = (dx: number, dy: number): string => `a${rx} ${ry} 0 0 1 ${dx} ${dy}`;
    return `M${x + rx} ${y}h${w - 2 * rx}${turn(rx, ry)}v${h - 2 * ry}${turn(-rx, ry)}h${2 * rx - w}${turn(-rx, -ry)}v${2 * ry - h}${turn(rx, -ry)}Z`;
  }
  const [cx, cy, rx, ry = rx] = values as [number, number, number, number?];
  if (rx <= 0 || ry <= 0) return null;
  return `M${cx - rx} ${cy}a${rx} ${ry} 0 0 1 ${2 * rx} 0a${rx} ${ry} 0 0 1 ${-2 * rx} 0Z`;
}

interface Outline {
  steps: OutlineStep[];
  /** Points along the outline, one list for each of its parts. */
  parts: [number, number][][];
}

/** Path data drawn through a matrix, with quadratic curves and arcs as cubic ones. Null for bad data. */
export function traceOutline(data: string, matrix: Matrix): Outline | null {
  let commands: number[];
  try {
    commands = parseSvgPath(data);
  } catch {
    return null;
  }
  const steps: OutlineStep[] = [];
  const parts: [number, number][][] = [];
  let from: [number, number] = [0, 0];
  let start = from;
  let closed = false;
  const begin = (at: [number, number]): void => {
    steps.push(['M', ...at]);
    parts.push([at]);
    from = start = at;
    closed = false;
  };
  for (let i = 0; i < commands.length; ) {
    const command = commands[i++];
    const point = (): [number, number] => applyMatrix(matrix, commands[i++]!, commands[i++]!);
    if (command === CMD_M) {
      begin(point());
      continue;
    }
    if (!parts.length) return null;
    if (command === CMD_Z) {
      steps.push(['Z']);
      closed = true;
      from = start;
      continue;
    }
    // Drawing on after closing starts again from where the closed part began.
    if (closed) begin(start);
    const part = parts[parts.length - 1]!;
    if (command === CMD_L) {
      from = point();
      steps.push(['L', ...from]);
      part.push(from);
    } else if (command === CMD_Q || command === CMD_C) {
      let first = point();
      let second = command === CMD_C ? point() : first;
      const to = point();
      if (command === CMD_Q) {
        const toward = ([x, y]: [number, number]): [number, number] => [x + (2 / 3) * (first[0] - x), y + (2 / 3) * (first[1] - y)];
        [first, second] = [toward(from), toward(to)];
      }
      steps.push(['C', ...first, ...second, ...to]);
      for (let piece = 1; piece <= CURVE_PIECES; piece++) {
        const t = piece / CURVE_PIECES;
        const u = 1 - t;
        const along = (axis: 0 | 1): number => u ** 3 * from[axis] + 3 * u * u * t * first[axis] + 3 * u * t * t * second[axis] + t ** 3 * to[axis];
        part.push([along(0), along(1)]);
      }
      from = to;
    }
  }
  return steps.length > 1 && steps.every((step) => step.slice(1).every(Number.isFinite)) ? { steps, parts } : null;
}

const EVERYWHERE: Rect = { x: -1e7, y: -1e7, w: 2e7, h: 2e7 };

/** Reads one drawing. Any method returning false gives the whole drawing up. */
class DrawingReader {
  readonly shapes: DrawnShape[] = [];
  private readonly frame: { w: number; h: number };
  private readonly ink: DrawingInk;
  private steps = 0;
  private dashes = '';

  constructor(frame: { w: number; h: number }, ink: DrawingInk) {
    this.frame = frame;
    this.ink = ink;
  }

  read(root: SvgElement): boolean {
    const matrix = viewBoxMatrix(root, this.frame.w, this.frame.h);
    if (!matrix || root.attributes.has('transform')) return false;
    return this.children(root, matrix, PAINT, ['width', 'height', 'viewBox', 'preserveAspectRatio']);
  }

  private children(element: SvgElement, matrix: Matrix, inherited: Paint, own: readonly string[]): boolean {
    const look = this.look(element, inherited, own);
    if (!look || look.opacity !== 1 || element.text.trim()) return false;
    return element.children.every((child) => {
      if (child.name === 'title' || child.name === 'desc') return true;
      const step = svgTransform(child.attributes.get('transform'));
      if (!step) return false;
      const placed = compose(matrix, step);
      if (child.name === 'g') return this.children(child, placed, look.paint, ['transform']);
      return Object.hasOwn(OUTLINES, child.name) && this.outline(child, placed, look.paint);
    });
  }

  /** What an element is painted with, or null when it says something unknown. `own` names what its kind also has. */
  private look(element: SvgElement, inherited: Paint, own: readonly string[]): { paint: Paint; opacity: number } | null {
    const style = styleDeclarations(element.attributes.get('style'));
    if (!style) return null;
    const paint = { ...inherited };
    let opacity = 1;
    const written = [...[...element.attributes].filter(([name]) => name !== 'style' && name !== 'id' && !own.includes(name) && !isSilentAttribute(name)), ...style];
    for (const [name, value] of written) {
      if (name === 'opacity') opacity = Number(value);
      else if (!isPaint(name)) return null;
      else if (value.trim() !== 'inherit') paint[name] = value.trim();
    }
    return opacity >= 0 && opacity <= 1 ? { paint, opacity } : null;
  }

  private color(value: string, paint: Paint, opacity: string, element: number): CssColor | null | undefined {
    if (value === 'none') return undefined;
    const own = value.toLowerCase() === 'currentcolor' ? paint.color : value;
    const color = own.toLowerCase() === 'currentcolor' ? this.ink.current : this.ink.resolve(own);
    const alpha = Number(opacity) * element;
    if (!color || !(alpha >= 0 && alpha <= 1)) return null;
    const painted = withOpacity(color, alpha);
    return painted.alpha > 0 ? painted : undefined;
  }

  private outline(element: SvgElement, matrix: Matrix, inherited: Paint): boolean {
    const look = this.look(element, inherited, [...OUTLINES[element.name]!, 'transform']);
    if (!look || element.children.some(({ name }) => name !== 'title' && name !== 'desc')) return false;
    const { paint, opacity } = look;
    let fill = this.color(paint.fill, paint, paint['fill-opacity'], opacity);
    const stroke = this.color(paint.stroke, paint, paint['stroke-opacity'], opacity);
    if (fill === null || stroke === null) return false;
    const data = pathData(element);
    const outline = data === null ? null : traceOutline(data, matrix);
    if (!outline) return false;
    const { steps, parts } = outline;
    if (parts.every((part) => part.length < 3)) fill = undefined;
    if (fill) {
      const points = parts[0]!;
      if (parts.length !== 1 || points.length > MOST_FILLED_POINTS || polygonOutline(points, EVERYWHERE) === null) return false;
      if (stroke && opacity !== 1) return false;
    }
    const line = stroke && this.line(stroke, paint, matrix);
    if (line === null) return false;
    if (!fill && !line) return true;
    this.steps += steps.length;
    return this.steps <= MOST_STEPS && this.place(steps, parts.flat(), fill, line);
  }

  /** The stroke as a line, `undefined` when it is too thin to show, or null when office lines cannot match it. */
  private line(color: CssColor, paint: Paint, [a, b, c, d]: Matrix): Line | null | undefined {
    const across = Math.hypot(a, b);
    const down = Math.hypot(c, d);
    const larger = Math.max(across, down);
    // A stroke stretched or slanted with its outline is not one width all along.
    if (!larger || Math.abs(across - down) > 0.02 * larger || Math.abs(a * c + b * d) > 0.02 * across * down) return null;
    const scale = Math.sqrt(across * down);
    const written = svgLength(paint['stroke-width']);
    if (written === null || written < 0) return null;
    const width = written * scale;
    if (width === 0) return undefined;
    const caps: Record<string, Line['cap']> = { butt: 'flat', round: 'rnd', square: 'sq' };
    const cap = caps[paint['stroke-linecap']];
    const miter = Number(paint['stroke-miterlimit']);
    const join = paint['stroke-linejoin'];
    if (width > WIDEST_LINE || !cap || !(miter >= 1) || !['miter', 'round', 'bevel'].includes(join)) return null;
    const line: Line = { width, color, cap, ...(join === 'miter' ? { miter } : { round: true }) };
    if (paint['stroke-dasharray'] === 'none') return line;
    const lengths = numberList(paint['stroke-dasharray'].replaceAll('px', ''))?.map((length) => length / written);
    if (!lengths?.length || Number(paint['stroke-dashoffset'].replace('px', '')) !== 0) return null;
    if (width > WIDEST_DASHED_LINE || lengths[lengths.length - 1]! <= 0 || lengths.some((length) => length < 0 || length > LONGEST_DASH)) return null;
    const dashes = lengths.map((length) => length.toFixed(3)).join(' ');
    if (this.dashes && this.dashes !== dashes) return null;
    this.dashes = dashes;
    return { ...line, pattern: lengths };
  }

  private place(steps: OutlineStep[], points: [number, number][], fill: CssColor | undefined, line: Line | undefined): boolean {
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    const box: Rect = { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    const reach = (line?.width ?? 0) / 2 - SPILL;
    if (x < reach || y < reach || x + box.w > this.frame.w - reach || y + box.h > this.frame.h - reach) return false;
    const placed = steps.map((step): OutlineStep => {
      if (step[0] === 'Z') return step;
      if (step[0] === 'C') return ['C', step[1] - x, step[2] - y, step[3] - x, step[4] - y, step[5] - x, step[6] - y];
      return [step[0], step[1] - x, step[2] - y];
    });
    const under = this.shapes[this.shapes.length - 1];
    if (under?.filled && !under.line && !fill && JSON.stringify([under.box, under.steps]) === JSON.stringify([box, placed])) under.line = line;
    else this.shapes.push({ box, steps: placed, filled: Boolean(fill), fill, line });
    return true;
  }
}

/** The shapes that draw an SVG in a frame of the given size, or null when it has to stay a picture. */
export function svgDrawing(markup: string, frame: { w: number; h: number }, ink: DrawingInk): DrawnShape[] | null {
  const root = readSvg(markup);
  if (!root || frame.w <= 0 || frame.h <= 0) return null;
  const reader = new DrawingReader(frame, ink);
  return reader.read(root) && reader.shapes.length ? reader.shapes : null;
}
