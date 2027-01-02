/**
 * Pure geometry of drawn elements: connector polylines and arrowheads, and
 * the outlines of polygon shapes. Shared by the renderer and the PPTX export.
 */

export { bendHandle, bendAt } from '@openartifactsai/slides-core';
import {
  CONNECTOR_WIDTH,
  bendHandle,
  roundedCorners,
  routeTurnPoints,
  type ConnectorBend,
  type ConnectorHeadSize,
  type ConnectorNode,
  type ConnectorTurn,
  type Coord,
  type Corner,
  type HeadKind,
  type Route,
  type ShapeKind,
} from '@openartifactsai/slides-core';

/** A point in px. */
export type Point = readonly [number, number];

/** Stroke width of a connector without `border-width`. */
export const DEFAULT_STROKE = CONNECTOR_WIDTH;
/** Arrowhead length, in stroke widths. */
const HEAD_LENGTH = 4;
/** Half width of a filled head, in stroke widths. */
const FILLED_HEAD_WIDTH = 2;
/** Half width of an open head, in stroke widths. */
const OPEN_HEAD_WIDTH = 1.7;
/** Radius of a dot head, in stroke widths. */
const DOT_RADIUS = 2.1;
/** How far the shaft stops short of a filled tip, in stroke widths. */
const SHAFT_INSET = 2;
/** Room an arrowhead takes from a curved turn beside it, at least, in stroke widths. */
const HEAD_ROOM = 4;

/** How far the shaft stops short of a filled tip, in px: just inside a head of the given size. */
function shaftInset(stroke: number, size: ConnectorHeadSize | undefined, curved: boolean): number {
  if (!size) return SHAFT_INSET * stroke;
  return stroke * (curved ? 0.7 * size.length : Math.min(size.length, size.length / size.width + 0.5));
}

/** Room kept around a flow connector's line so its heads are not cut off. */
export function connectorInset(stroke = DEFAULT_STROKE): number {
  return Math.max(4, Math.ceil(2.2 * stroke) + 1);
}

/** A connector's stroke width in px. */
export function connectorStroke(node: ConnectorNode): number {
  const width = parseFloat(node.style['border-width'] ?? '');
  return Number.isFinite(width) && width > 0 ? width : DEFAULT_STROKE;
}

/** Resolves a connector coordinate against the host's size. */
export function resolveCoord(coord: Coord, size: number): number {
  return coord.unit === '%' ? (coord.value / 100) * size : coord.value;
}

/** The two ends of a flow connector of the given box, starting at `from`. */
export function flowEndpoints(width: number, height: number, from: Corner = 'tl', stroke = DEFAULT_STROKE): [Point, Point] {
  const inset = connectorInset(stroke);
  const left = width < 2 * inset ? width / 2 : inset;
  const top = height < 2 * inset ? height / 2 : inset;
  const right = width < 2 * inset ? width / 2 : width - inset;
  const bottom = height < 2 * inset ? height / 2 : height - inset;
  const x = from === 'tl' || from === 'bl' ? left : right;
  const y = from === 'tl' || from === 'tr' ? top : bottom;
  return [
    [x, y],
    [x === left ? right : left, y === top ? bottom : top],
  ];
}

/** One arrowhead: its tip, the unit direction it points in, and its kind. */
export interface ArrowHead {
  tip: Point;
  dir: Point;
  kind: Exclude<HeadKind, 'none'>;
}

/** A routed connector. */
export interface ConnectorPath {
  points: Point[];
  /** When true, the middle point is a quadratic control point. */
  quadratic?: true;
  heads: ArrowHead[];
}

/** Two points so close that no line shows between them. */
const TOUCHING = 0.01;

/** A turned route without the corners that sit on its ends, or under the head there (`room`, for a curved one). */
function turnedRoute(a: Point, b: Point, turn: ConnectorTurn, room: readonly [number, number]): Point[] {
  const corners = routeTurnPoints(a[0], a[1], b[0], b[1], turn);
  const route = turn.curved ? roundedCorners(corners) : corners;
  const clear = turn.curved ? room.map((r) => r || TOUCHING) : [TOUCHING, TOUCHING];
  const beside = ([x, y]: Point, [tx, ty]: Point, distance: number): boolean => Math.hypot(x - tx, y - ty) <= distance;
  return [a, ...route.slice(1, -1).filter((p) => !beside(p, a, clear[0]!) && !beside(p, b, clear[1]!)), b];
}

function direction(from: Point, to: Point): Point {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const length = Math.hypot(dx, dy) || 1;
  return [dx / length, dy / length];
}

/** Routes a line between two points and places its heads. `headRoom` is the px each end's head needs. */
export function routeConnector(
  start: Point,
  end: Point,
  route: Route,
  headStart: HeadKind,
  headEnd: HeadKind,
  bend?: ConnectorBend,
  turn?: ConnectorTurn,
  headRoom: readonly [number, number] = [0, 0],
): ConnectorPath {
  const midX = (start[0] + end[0]) / 2;
  const midY = (start[1] + end[1]) / 2;
  const vertical = Math.abs(end[0] - start[0]) < 1;
  const horizontal = Math.abs(end[1] - start[1]) < 1;
  const a: Point = [vertical ? midX : start[0], horizontal ? midY : start[1]];
  const b: Point = [vertical ? midX : end[0], horizontal ? midY : end[1]];
  let points: Point[] = [a, b];
  const curve = route === 'straight' && !turn && bend?.across && (a[0] !== b[0] || a[1] !== b[1]);
  if (turn) {
    if (turn.stops || (!vertical && !horizontal)) points = turnedRoute(a, b, turn, headRoom);
  } else if (curve) {
    const [x, y] = bendHandle(a, b, bend);
    points = [a, [2 * x - midX, 2 * y - midY], b];
  } else if (!vertical && !horizontal) {
    if (route === 'elbow') {
      points =
        Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1])
          ? [a, [midX, a[1]], [midX, b[1]], b]
          : [a, [a[0], midY], [b[0], midY], b];
    } else if (route === 'hv') {
      points = [a, [b[0], a[1]], b];
    } else if (route === 'vh') {
      points = [a, [a[0], b[1]], b];
    }
  }
  const heads: ArrowHead[] = [];
  const n = points.length;
  if (headEnd !== 'none') heads.push({ tip: points[n - 1]!, dir: direction(points[n - 2]!, points[n - 1]!), kind: headEnd });
  if (headStart !== 'none') heads.push({ tip: points[0]!, dir: direction(points[1]!, points[0]!), kind: headStart });
  return curve ? { points, heads, quadratic: true } : { points, heads };
}

/** The shaft's points, pulled back from filled tips so the line does not poke through. */
export function shaftPoints(path: ConnectorPath, stroke: number, size?: ConnectorHeadSize): Point[] {
  if (path.quadratic) return trimCurve(path, shaftInset(stroke, size, true));
  const points = path.points.map(([x, y]): Point => [x, y]);
  const n = points.length;
  const inset = shaftInset(stroke, size, false);
  for (const head of path.heads) {
    if (head.kind !== 'filled') continue;
    const last = path.points[n - 1]!;
    const index = head.tip[0] === last[0] && head.tip[1] === last[1] ? n - 1 : 0;
    const neighbour = points[index === 0 ? 1 : n - 2]!;
    const length = Math.hypot(head.tip[0] - neighbour[0], head.tip[1] - neighbour[1]);
    if (n === 2 && length <= inset) return length === 0 ? points : [];
    const cut = Math.min(inset, length);
    points[index] = [head.tip[0] - head.dir[0] * cut, head.tip[1] - head.dir[1] * cut];
  }
  return points;
}

/** The two back corners of an arrowhead; `size` is its width and length in stroke widths. */
export function headWings(head: ArrowHead, stroke: number, size?: ConnectorHeadSize): [Point, Point] {
  const [tx, ty] = head.tip;
  const [dx, dy] = head.dir;
  const length = stroke * (size?.length ?? HEAD_LENGTH);
  const half = stroke * (size ? size.width / 2 : head.kind === 'open' ? OPEN_HEAD_WIDTH : FILLED_HEAD_WIDTH);
  const bx = tx - dx * length;
  const by = ty - dy * length;
  return [
    [bx - dy * half, by + dx * half],
    [bx + dy * half, by - dx * half],
  ];
}

/** SVG path data for a `diamond` arrowhead: behind the tip, or centered on it at a given size. */
export function diamondHeadPath(head: ArrowHead, stroke: number, size?: ConnectorHeadSize): string {
  const [tx, ty] = head.tip;
  const [dx, dy] = head.dir;
  const halfL = stroke * (size ? size.length / 2 : HEAD_LENGTH * 0.65);
  const halfW = stroke * (size ? size.width / 2 : FILLED_HEAD_WIDTH * 1.1);
  const back = size ? 0 : halfL;
  const cx = tx - dx * back;
  const cy = ty - dy * back;
  const front: Point = [cx + dx * halfL, cy + dy * halfL];
  const tail: Point = [cx - dx * halfL, cy - dy * halfL];
  const left: Point = [cx - dy * halfW, cy + dx * halfW];
  const right: Point = [cx + dy * halfW, cy - dx * halfW];
  return `${polylineData([front, left, tail, right])} Z`;
}

/** The radii of a `dot` arrowhead along and across its line, and the line's angle in degrees. */
export function dotHead(head: ArrowHead, stroke: number, size?: ConnectorHeadSize): { along: number; across: number; angle: number } {
  const angle = (Math.atan2(head.dir[1], head.dir[0]) * 180) / Math.PI;
  return size ? { along: (stroke * size.length) / 2, across: (stroke * size.width) / 2, angle } : { along: stroke * DOT_RADIUS, across: stroke * DOT_RADIUS, angle };
}

/** SVG path data of a polyline. */
export function polylineData(points: readonly Point[]): string {
  return points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ');
}

function mix(a: Point, b: Point, t: number): Point {
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
}

/** Where a curve comes within `amount` of its end at `from`, as a position along it, searching from there to `to`. */
function curveStop([a, control, b]: Point[], amount: number, from: 0 | 1, to: 0 | 1): number {
  const p = from === 0 ? a! : b!;
  // Bound the search by a point near the tip, even on curves which double back.
  let near: number = from;
  let far: number = to;
  for (let i = 0; i < 16; i++) {
    const t = (near + far) / 2;
    const q = curveAt([a!, control!, b!], t);
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) < amount) near = t;
    else far = t;
  }
  return far;
}

function curveAt([a, control, b]: Point[], t: number): Point {
  return mix(mix(a!, control!, t), mix(control!, b!, t), t);
}

/** Cut filled tips out of the curve, preserving the shape of the remaining segment. */
function trimCurve(path: ConnectorPath, amount: number): Point[] {
  const [a, control, b] = path.points as [Point, Point, Point];
  const at = (t: number): Point => curveAt(path.points, t);
  const stop = (p: Point, from: 0 | 1, to: 0 | 1): number =>
    path.heads.some((h) => h.kind === 'filled' && h.tip === p) ? curveStop(path.points, amount, from, to) : from;
  const left = stop(a, 0, 1);
  const right = stop(b, 1, 0);
  if (left >= right) return [];
  return [at(left), mix(mix(a, control, left), mix(control, b, left), right), at(right)];
}

/** The hit path includes both tips. Only the visible path needs shortening. */
export function connectorData(path: ConnectorPath, stroke?: number, size?: ConnectorHeadSize): string {
  const points = stroke === undefined ? path.points : shaftPoints(path, stroke, size);
  if (!path.quadratic || points.length !== 3) return polylineData(points);
  return points.map(([x, y], i) => `${['M', 'Q', ''][i]}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ');
}

/** The full geometry of a connector drawn in a box of the given size. */
export function connectorGeometry(node: ConnectorNode, width: number, height: number): ConnectorPath {
  const stroke = connectorStroke(node);
  let start: Point;
  let end: Point;
  if (node.points) {
    start = [resolveCoord(node.points.x1, width), resolveCoord(node.points.y1, height)];
    end = [resolveCoord(node.points.x2, width), resolveCoord(node.points.y2, height)];
  } else {
    [start, end] = flowEndpoints(width, height, node.from, stroke);
  }
  const room = (head: HeadKind): number => (head === 'none' ? 0 : stroke * Math.max(HEAD_ROOM, node.headSize?.length ?? HEAD_LENGTH));
  const path = routeConnector(start, end, node.route, node.headStart, node.headEnd, node.bend, node.turn, [room(node.headStart), room(node.headEnd)]);
  if (!path.quadratic || !node.headSize) return path;
  // A long arrowhead on a curve lies along the part it covers.
  const covered = shaftInset(stroke, node.headSize, true);
  const heads = path.heads.map((head): ArrowHead => {
    if (head.kind === 'dot' || head.kind === 'diamond') return head;
    const back = head.tip === path.points[0] ? curveStop(path.points, covered, 0, 1) : curveStop(path.points, covered, 1, 0);
    return { ...head, dir: direction(curveAt(path.points, back), head.tip) };
  });
  return { ...path, heads };
}

/** Outlines of the polygon shapes in a 100×100 box. */
export const SHAPE_POLYGONS: Partial<Record<ShapeKind, string>> = {
  diamond: '50,0 100,50 50,100 0,50',
  'arrow-right': '0,30 60,30 60,10 100,50 60,90 60,70 0,70',
  'arrow-left': '100,30 40,30 40,10 0,50 40,90 40,70 100,70',
  'arrow-up': '30,100 30,40 10,40 50,0 90,40 70,40 70,100',
  'arrow-down': '30,0 30,60 10,60 50,100 90,60 70,60 70,0',
};

/** A polygon outline scaled to a box. */
export function scaledPolygon(shape: ShapeKind, width: number, height: number): string {
  const outline = SHAPE_POLYGONS[shape];
  if (!outline) return '';
  return outline
    .split(' ')
    .map((pair) => {
      const [x, y] = pair.split(',').map(Number) as [number, number];
      return `${((x / 100) * width).toFixed(2)},${((y / 100) * height).toFixed(2)}`;
    })
    .join(' ');
}

/** The stroke of a shape from its `border` value: width, line style and color. */
export interface ShapeStroke {
  width: number;
  line: 'solid' | 'dashed' | 'dotted' | 'double';
  color: string;
}

/** Reads a `border` value (`2px dashed #333`) as a stroke. */
export function parseStroke(border: string | undefined): ShapeStroke | undefined {
  if (!border || border === 'none') return undefined;
  const parts = border.split(/\s+(?![^(]*\))/);
  let width = 1;
  let line: ShapeStroke['line'] = 'solid';
  let color = '#000000';
  for (const part of parts) {
    if (/^[\d.]+px$/.test(part)) width = parseFloat(part);
    else if (part === 'solid' || part === 'dashed' || part === 'dotted' || part === 'double') line = part;
    else if (part === 'none') return undefined;
    else color = part;
  }
  return width > 0 ? { width, line, color } : undefined;
}

/** The SVG dash array of a line style (or explicit custom dash lengths in stroke widths). */
export function dashArray(line: ShapeStroke['line'] | string | undefined, width: number, custom?: readonly number[]): string | undefined {
  if (custom && custom.length > 0) return custom.map((n) => (n * width).toFixed(2)).join(' ');
  if (line === 'dashed') return `${width * 3} ${width * 2}`;
  if (line === 'dotted') return `0 ${width * 2}`;
  return undefined;
}
