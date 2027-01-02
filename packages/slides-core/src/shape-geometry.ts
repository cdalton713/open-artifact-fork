/**
 * Custom shape geometry (`<x-shape kind="rect" outline="M…Z">`, `lines`,
 * `shades`, `dash`, `text-inset`) and extended connector routing (`turn`,
 * `head-size`, custom `dash`, `dot`/`diamond` arrowheads).
 */

import { parseBackground } from './css/values.ts';
import type { ShapeNode, StyleMap } from './model.ts';

/** What a rectangle filled with a gradient takes for a size it isn't given: in the flow it would have no height. */
export function gradientBoxSize(node: ShapeNode): Pick<StyleMap, 'width' | 'height'> {
  if ((node.shape !== 'rect' && node.shape !== 'rounded') || node.outline || node.style.position === 'absolute') return {};
  const fill = node.style.background ? parseBackground(node.style.background) : null;
  if (!fill?.ok || !fill.value.gradient) return {};
  return { ...(node.style.width ? {} : { width: '240px' }), ...(node.style.height ? {} : { height: '240px' }) };
}

export interface ConnectorTurn {
  first: 'h' | 'v';
  at: number;
  curved?: true;
  stops?: string[];
}

export interface ConnectorHeadSize {
  width: number;
  length: number;
}

export interface ShapeTextInset {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ShapeShade {
  path: string;
  alpha: number;
}

const OUTLINE_CMD = /[MLQCZmlqcz]|-?(?:\d+\.?\d*|\.\d+)/g;

/**
 * Validates and normalizes a percentage-space SVG path (`M`, `L`, `Q`, `C`, `Z`
 * only, coordinates in `[-200, 300]`). Returns undefined if invalid.
 */
export function normalizeShapeOutline(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 16_000) return undefined;
  const tokens = trimmed.match(OUTLINE_CMD);
  if (!tokens || tokens.length === 0) return undefined;
  // Ensure no disallowed characters outside commands, numbers, commas, and spaces.
  if (/[^MLQCZmlqcz0-9.,+\-\s]/.test(trimmed)) return undefined;

  const out: string[] = [];
  let i = 0;
  let hasMove = false;
  const readNum = (): number | null => {
    if (i >= tokens.length) return null;
    const n = Number(tokens[i]);
    if (!Number.isFinite(n) || n < -200 || n > 300) return null;
    i++;
    return Math.round(n * 100) / 100;
  };

  while (i < tokens.length) {
    const cmd = tokens[i]!.toUpperCase();
    if (!/^[MLQCZ]$/.test(cmd)) return undefined;
    i++;
    if (cmd === 'Z') {
      out.push('Z');
      continue;
    }
    const arity = cmd === 'M' || cmd === 'L' ? 2 : cmd === 'Q' ? 4 : 6;
    let count = 0;
    while (i < tokens.length && !/^[MLQCZmlqcz]$/.test(tokens[i]!)) {
      const nums: number[] = [];
      for (let k = 0; k < arity; k++) {
        const n = readNum();
        if (n === null) return undefined;
        nums.push(n);
      }
      const op = cmd === 'M' && count > 0 ? 'L' : cmd;
      if (op === 'M') hasMove = true;
      out.push(`${op}${nums.join(' ')}`);
      count++;
    }
    if (count === 0) return undefined;
  }
  return hasMove ? out.join(' ') : undefined;
}

/** Scales a 0..100 percentage outline path to pixel coordinates (`width` × `height`). */
export function scaleOutlinePath(outline: string, width: number, height: number): string {
  const tokens = outline.match(OUTLINE_CMD);
  if (!tokens) return '';
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const cmd = tokens[i]!;
    i++;
    if (cmd === 'Z' || cmd === 'z') {
      out.push('Z');
      continue;
    }
    const arity = cmd === 'M' || cmd === 'L' ? 2 : cmd === 'Q' ? 4 : 6;
    const coords: string[] = [];
    for (let k = 0; k < arity && i < tokens.length; k += 2) {
      const x = (Number(tokens[i++]) / 100) * width;
      const y = (Number(tokens[i++]) / 100) * height;
      coords.push(`${Math.round(x * 100) / 100} ${Math.round(y * 100) / 100}`);
    }
    out.push(`${cmd}${coords.join(' ')}`);
  }
  return out.join(' ');
}

/** Parses `text-inset="top right bottom left"` in % of box dimensions. */
export function parseTextInset(raw: string | undefined): ShapeTextInset | undefined {
  if (!raw) return undefined;
  const nums = raw.trim().split(/\s+/).map(Number);
  if (nums.length === 0 || nums.length > 4 || nums.some((n) => !Number.isFinite(n) || n < 0 || n > 90)) return undefined;
  const top = nums[0]!;
  const right = nums[1] ?? top;
  const bottom = nums[2] ?? top;
  const left = nums[3] ?? right;
  return { top, right, bottom, left };
}

export function formatTextInset(inset: ShapeTextInset): string {
  return `${inset.top} ${inset.right} ${inset.bottom} ${inset.left}`;
}

/** Parses a stroke dash list (`dash="8 3 1 3"`, lengths in stroke widths). */
export function parseStrokeDash(raw: string | undefined): number[] | undefined {
  if (!raw) return undefined;
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0 || parts.length > 16) return undefined;
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isFinite(n) || n < 0 || n > 100)) return undefined;
  return nums.map((n) => Math.round(n * 100) / 100);
}

export function formatStrokeDash(dash: readonly number[]): string {
  return dash.join(' ');
}

/** Parses `shades="path @ alpha | path @ alpha"` shaded sub-paths on a custom shape. */
export function parseShapeShades(raw: string | undefined): ShapeShade[] | undefined {
  if (!raw) return undefined;
  const out: ShapeShade[] = [];
  for (const part of raw.split('|').slice(0, 32)) {
    const at = part.lastIndexOf('@');
    if (at < 0) continue;
    const path = normalizeShapeOutline(part.slice(0, at));
    const alpha = Number(part.slice(at + 1).trim());
    if (!path || !Number.isFinite(alpha) || alpha < -1 || alpha > 1) continue;
    out.push({ path, alpha: Math.round(alpha * 1000) / 1000 });
  }
  return out.length > 0 ? out : undefined;
}

export function formatShapeShades(shades: readonly ShapeShade[] | undefined): string | undefined {
  if (!shades || shades.length === 0) return undefined;
  return shades.map((s) => `${s.path} @ ${s.alpha}`).join(' | ');
}

/** Parses `head-size="width length"` in stroke widths. */
export function parseHeadSize(raw: string | undefined): ConnectorHeadSize | undefined {
  if (!raw) return undefined;
  const parts = raw.trim().split(/\s+/).map(Number);
  if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n) || n < 0.5 || n > 20)) return undefined;
  return { width: Math.round(parts[0]! * 100) / 100, length: Math.round(parts[1]! * 100) / 100 };
}

export function formatHeadSize(size: ConnectorHeadSize): string {
  return `${size.width} ${size.length}`;
}

/**
 * Parses `<x-connector turn="h 50 [curved]">` or multi-stop elbow turns
 * (`turn="h -40px 50 40px"`).
 */
export function parseConnectorTurn(raw: string | undefined): ConnectorTurn | undefined {
  if (!raw) return undefined;
  const tokens = raw.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length < 2 || tokens.length > 6) return undefined;
  const first = tokens[0];
  if (first !== 'h' && first !== 'v') return undefined;
  let curved: true | undefined;
  const rest = tokens.slice(1);
  if (rest[rest.length - 1] === 'curved') {
    curved = true;
    rest.pop();
  }
  if (rest.length === 0 || rest.length > 3) return undefined;
  if (rest.length === 1 && /^-?\d+(?:\.\d+)?$/.test(rest[0]!)) {
    const at = Number(rest[0]);
    if (!Number.isFinite(at) || at < -500 || at > 600) return undefined;
    return { first, at: Math.round(at * 100) / 100, ...(curved ? { curved } : {}) };
  }
  const validStop = (s: string): boolean => /^-?\d+(?:\.\d+)?(?:px)?$/.test(s);
  if (!rest.every(validStop)) return undefined;
  const primary = parseFloat(rest[0]!);
  return {
    first,
    at: Number.isFinite(primary) ? Math.round(primary * 100) / 100 : 50,
    ...(curved ? { curved } : {}),
    stops: rest,
  };
}

export function formatConnectorTurn(turn: ConnectorTurn): string {
  const parts: string[] = [turn.first];
  if (turn.stops && turn.stops.length > 0) parts.push(...turn.stops);
  else parts.push(String(turn.at));
  if (turn.curved) parts.push('curved');
  return parts.join(' ');
}

/** The furthest a px stop may sit past the ends of its connector. */
const TURN_REACH = 9999;

/** A turn drawn `sx` × `sy` as large: percentages follow the ends, px stops grow with the axis they run along. */
export function scaleTurn(turn: ConnectorTurn, sx: number, sy: number): ConnectorTurn {
  if (!turn.stops?.some((stop) => stop.endsWith('px'))) return turn;
  const stops = turn.stops.map((stop, i) => {
    if (!stop.endsWith('px')) return stop;
    const across = (i % 2 === 0) === (turn.first === 'h');
    const length = parseFloat(stop) * (across ? sx : sy);
    return `${Math.round(Math.max(-TURN_REACH, Math.min(TURN_REACH, length)) * 100) / 100}px`;
  });
  return { ...turn, stops };
}

/** The turns of a connector whose ends change places: seen from its other corner. */
export function turnedRound(turn: ConnectorTurn): ConnectorTurn {
  const across = (percent: number): number => Math.round((100 - percent) * 100) / 100;
  const next: ConnectorTurn = { ...turn, at: across(turn.at) };
  if (!turn.stops) return next;
  next.stops = turn.stops.map((stop) => (stop.endsWith('px') ? stop : String(across(Number(stop))))).reverse();
  // Between two stops the line leaves along one axis and arrives along the other.
  if (turn.stops.length === 2) next.first = turn.first === 'h' ? 'v' : 'h';
  return next;
}

/** The turns of a connector mirrored left to right (`h`) or top to bottom (`v`). */
export function mirroredTurn(turn: ConnectorTurn, axis: 'h' | 'v'): ConnectorTurn {
  if (!turn.stops) return { ...turn };
  // Percentages follow the ends; a distance past the line's outer edge has to change sides.
  const flipped = turn.first === axis ? 0 : 1;
  const stops = turn.stops.map((stop, i) => {
    if (i % 2 !== flipped || !stop.endsWith('px')) return stop;
    return stop.startsWith('-') ? stop.slice(1) : `-${stop}`;
  });
  return { ...turn, stops };
}

/** Points a curved turn draws for each corner. */
const CORNER_STEPS = 12;

/**
 * Rounds the corners of a route: each becomes one cubic running between the
 * middles of the stretches beside it (the first and last from the line's ends).
 */
export function roundedCorners(route: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  if (route.length < 3) return route.map(([x, y]) => [x, y]);
  const between = (a: readonly [number, number], b: readonly [number, number], t: number): [number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const out: Array<[number, number]> = [[route[0]![0], route[0]![1]]];
  for (let i = 1; i < route.length - 1; i++) {
    const corner = route[i]!;
    const from = i === 1 ? route[0]! : between(route[i - 1]!, corner, 0.5);
    const to = i === route.length - 2 ? route[i + 1]! : between(corner, route[i + 1]!, 0.5);
    const lead = between(from, corner, 0.5);
    const trail = between(corner, to, 0.5);
    for (let step = 1; step <= CORNER_STEPS; step++) {
      const t = step / CORNER_STEPS;
      const middle = between(lead, trail, t);
      out.push(between(between(between(from, lead, t), middle, t), between(middle, between(trail, to, t), t), t));
    }
  }
  return out;
}

/** Computes waypoints for an elbow connector with an optional {@link ConnectorTurn}. */
export function routeTurnPoints(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  turn: ConnectorTurn,
): Array<[number, number]> {
  const stops = turn.stops && turn.stops.length > 0 ? turn.stops : [String(turn.at)];
  const resolveStop = (token: string, a: number, b: number): number => {
    if (token.endsWith('px')) {
      const px = parseFloat(token);
      return px < 0 ? Math.min(a, b) + px : Math.max(a, b) + px;
    }
    const pct = parseFloat(token) / 100;
    return a + (b - a) * pct;
  };

  if (stops.length === 1) {
    if (turn.first === 'h') {
      const mx = resolveStop(stops[0]!, x1, x2);
      return [[x1, y1], [mx, y1], [mx, y2], [x2, y2]];
    }
    const my = resolveStop(stops[0]!, y1, y2);
    return [[x1, y1], [x1, my], [x2, my], [x2, y2]];
  }

  // Multi-stop routed elbows (2 or 3 turns, e.g. loop-around imported elbows).
  const pts: Array<[number, number]> = [[x1, y1]];
  let cx = x1;
  let cy = y1;
  let horiz = turn.first === 'h';
  for (const stop of stops) {
    if (horiz) {
      cx = resolveStop(stop, x1, x2);
      pts.push([cx, cy]);
    } else {
      cy = resolveStop(stop, y1, y2);
      pts.push([cx, cy]);
    }
    horiz = !horiz;
  }
  if (horiz) pts.push([x2, cy]);
  else pts.push([cx, y2]);
  pts.push([x2, y2]);
  return pts;
}
