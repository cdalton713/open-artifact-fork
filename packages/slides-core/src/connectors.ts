import { ID_PATTERN, SLIDE_HEIGHT, SLIDE_WIDTH } from './limits.ts';
import type { ConnectorBend, ConnectorNode, ConnectorTarget, Coord } from './model.ts';
import { scaleTurn } from './shape-geometry.ts';

export function connectorBend(along: number, across: number): ConnectorBend | undefined {
  if (!Number.isFinite(along) || !Number.isFinite(across)) return;
  const limit = (n: number): number => Math.round(Math.max(-10, Math.min(10, n)) * 1000) / 1000;
  const height = limit(across);
  if (height) return { along: limit(along), across: height };
}

/** The two axes can be specified in either order, as in a background position. */
export function parseTarget(value: string): ConnectorTarget | undefined {
  const [id, ...terms] = value.trim().split(/\s+/);
  if (!id || !ID_PATTERN.test(id) || terms.length > 2) return;
  if (!terms.length) return { id };
  const lengths: number[] = [];
  let x: number | undefined;
  let y: number | undefined;
  for (const token of terms) {
    const word = token.toLowerCase();
    if (word === 'left' || word === 'right') x = word === 'left' ? 0 : 100;
    else if (word === 'top' || word === 'bottom') y = word === 'top' ? 0 : 100;
    else if (word !== 'center') {
      if (!/^(0|-?\d+(?:\.\d+)?%)$/.test(word)) return;
      const n = parseFloat(word);
      if (n < 0 || n > 100) return;
      lengths.push(Math.round(n * 100) / 100);
    }
  }
  return { id, position: [x ?? lengths.shift() ?? 50, y ?? lengths.shift() ?? 50] };
}

export function targetValue(target: ConnectorTarget): string {
  if (!target.position) return target.id;
  const [x, y] = target.position;
  const vertical = y === 0 || y === 100;
  const horizontal = x === 0 || x === 100;
  const col = x === 0 ? 'left' : x === 100 ? 'right' : vertical && x === 50 ? '' : `${x}%`;
  const row = horizontal ? (y === 50 ? '' : `${y}%`) : y === 0 ? 'top' : y === 100 ? 'bottom' : `${y}%`;
  return [target.id, col, row].filter(Boolean).join(' ');
}

type Point = readonly [number, number];

/** Where a line attaches to an element when it names no point of it, in percent of its box. */
export const SIDE_CENTERS: readonly Point[] = [[0, 50], [100, 50], [50, 0], [50, 100]];

/** Automatic sides choose the shortest route between the two sets of ports. */
export function nearestPorts(starts: readonly Point[], ends: readonly Point[]): [Point, Point] {
  let shortest = Infinity;
  let result: [Point, Point] = [starts[0]!, ends[0]!];
  for (const a of starts) for (const b of ends) {
    const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (dist < shortest - 0.5) {
      shortest = dist;
      result = [a, b];
    }
  }
  return result;
}

/** Convert the stored fractional midpoint to the drawing plane. */
export function bendHandle(a: Point, b: Point, bend?: ConnectorBend): Point {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const { along, across } = bend ?? { along: 0.5, across: 0 };
  return [a[0] + dx * along - dy * across, a[1] + dy * along + dx * across];
}

/** Project pointer displacement onto the chord and its clockwise normal. */
export function bendAt(a: Point, b: Point, point: Point, tolerance = 0): ConnectorBend | undefined {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const d2 = dx * dx + dy * dy;
  const x = point[0] - a[0];
  const y = point[1] - a[1];
  const perpendicular = y * dx - x * dy;
  if (!d2 || Math.abs(perpendicular) <= tolerance * Math.sqrt(d2)) return;
  return connectorBend((x * dx + y * dy) / d2, perpendicular / d2);
}

function endpoints(node: ConnectorNode, w: number, h: number): [Point, Point] | undefined {
  const coords = node.points;
  if (!coords) return;
  const x = (n: Coord) => n.unit === '%' ? n.value * w / 100 : n.value;
  const y = (n: Coord) => n.unit === '%' ? n.value * h / 100 : n.value;
  return [[x(coords.x1), y(coords.y1)], [x(coords.x2), y(coords.y2)]];
}

/** Extrema of a quadratic Bézier on one axis. A control point can lie well outside the actual path. */
function extent(a: number, mid: number, b: number): [number, number] {
  const control = 2 * mid - (a + b) / 2;
  const t = (a - control) / (a + b - 2 * control);
  const value = t > 0 && t < 1 ? a + t * (control - a) : a;
  return [Math.min(a, b, value), Math.max(a, b, value)];
}

export function connectorBounds(node: ConnectorNode, w = SLIDE_WIDTH, h = SLIDE_HEIGHT): { x: number; y: number; w: number; h: number } | null {
  const pair = endpoints(node, w, h);
  if (!pair) return null;
  const [a, b] = pair;
  const middle = bendHandle(a, b, node.route === 'straight' ? node.bend : undefined);
  const [x, right] = extent(a[0], middle[0], b[0]);
  const [y, bottom] = extent(a[1], middle[1], b[1]);
  return { x, y, w: right - x, h: bottom - y };
}

/**
 * Scale the ends, the bend and the turn together. With unlike axis factors the bend's angle and the chord length
 * both change. A percentage keeps meaning the host, which grows too; given `shift` the host stays, so the ends land
 * in px, apart from an axis that did not move.
 */
export function stretchConnector(
  node: ConnectorNode, w: number, h: number, sx: number, sy: number, shift?: { x: number; y: number },
): ConnectorNode {
  const pair = endpoints(node, w, h);
  const p = node.points;
  if (!pair || !p) return node;
  const round = (n: number): number => Math.round(n * 100) / 100;
  const along = (a: Coord, b: Coord, axis: 0 | 1, k: number): [Coord, Coord] => {
    if (!shift) return [a, b].map((n) => (n.unit === '%' ? n : { ...n, value: round(n.value * k) })) as [Coord, Coord];
    const from = pair.map((point) => point[axis]);
    const to = from.map((n) => round(n * k + (axis ? shift.y : shift.x)));
    if (to.every((n, i) => Math.abs(n - from[i]!) < 0.01)) return [a, b];
    return [{ value: to[0]!, unit: 'px' }, { value: to[1]!, unit: 'px' }];
  };
  const [x1, x2] = along(p.x1, p.x2, 0, sx);
  const [y1, y2] = along(p.y1, p.y2, 1, sy);
  const next: ConnectorNode = { ...node, points: { x1, y1, x2, y2 } };
  if (node.turn) next.turn = scaleTurn(node.turn, sx, sy);
  if (node.bend && sx !== sy) {
    const at = ([x, y]: Point): Point => [x * sx, y * sy];
    const updated = bendAt(at(pair[0]), at(pair[1]), at(bendHandle(...pair, node.bend)));
    if (updated) next.bend = updated;
    else delete next.bend;
  }
  return next;
}
