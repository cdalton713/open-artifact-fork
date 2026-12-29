import type { Rect } from '@openartifactsai/design-core';

export interface Position { x: number; y: number }

export function atOffset<T extends Position>(point: T, offset: Position, sign = 1): T {
  return { ...point, x: point.x + sign * offset.x, y: point.y + sign * offset.y };
}

export function sameSpot(a: Position, b: Position): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) < 0.5;
}

export function includesPoint(rectangle: Rect, position: Position): boolean {
  const { x, y } = atOffset(position, rectangle, -1);
  return x >= 0 && y >= 0 && x <= rectangle.w && y <= rectangle.h;
}

/** A page location may name the whole page or an individual version of it. */
export function pageReference(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value === 'page-area:nth-of-type(1)') return true;
  return value.length === 21 && 'vwyz'.includes(value[0]!) && !/[^a-z\d]/.test(value.slice(1));
}
