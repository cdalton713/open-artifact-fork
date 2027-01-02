/** A board's corner radius: one value, or top left, top right, bottom right, bottom left. */
export type BoardRadius = number | [number, number, number, number];
export type CornerRadii = [number, number, number, number];

/** Largest corner radius: half the largest board side. */
export const MAX_BOARD_RADIUS = 4000;

const corner = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(MAX_BOARD_RADIUS, Math.round(value * 100) / 100)) : null;

/** The stored form of a radius. Undefined for no rounding, and for a value that can't be read as a whole. */
export function normalizeBoardRadius(value: unknown): BoardRadius | undefined {
  if (Array.isArray(value) && value.length !== 4) return undefined;
  const corners = Array.isArray(value) ? value.map(corner) : [corner(value)];
  if (corners.some((c) => c === null)) return undefined;
  const [first, second = first, third = first, fourth = first] = corners as number[];
  if (first === second && second === third && third === fourth) return first! > 0 ? first : undefined;
  return [first!, second!, third!, fourth!];
}

/** The four corners of a board's radius, clockwise from the top left. */
export function boardRadiusCorners(value: unknown): CornerRadii {
  const radius = normalizeBoardRadius(value);
  if (radius === undefined) return [0, 0, 0, 0];
  return typeof radius === 'number' ? [radius, radius, radius, radius] : radius;
}

/** The CSS `border-radius` of a board, undefined when its corners are square. */
export function boardRadiusCss(value: unknown): string | undefined {
  const radius = normalizeBoardRadius(value);
  if (radius === undefined) return undefined;
  return (typeof radius === 'number' ? [radius] : radius).map((c) => `${c}px`).join(' ');
}
