/** The color new text needs when the one it would inherit can't be read where it is put. */

import { parseColor, type Backdrop } from '@openartifactsai/dc';
import { contrastOf, groundColor, type Rgb } from './contrast.ts';

/** The size a click is judged over, in artboard pixels. */
const CLICK_AREA = { text: { w: 100, h: 16 }, table: { w: 100, h: 130 } } as const;

const INKS: readonly { css: string; rgb: Rgb }[] = [
  { css: '#ffffff', rgb: [255, 255, 255] },
  { css: '#000000', rgb: [0, 0, 0] },
];

/**
 * Where to look behind a new text or table: a grid over its box, and one
 * point where its first words go. A click has no box of its own.
 */
export function inkSamples(tool: 'text' | 'table', press: { x: number; y: number }, box: { x: number; y: number; w: number; h: number } | null): { x: number; y: number }[] {
  const area = box && box.w > 0 && box.h > 0 ? box : { ...press, ...CLICK_AREA[tool] };
  const points = [0, 1, 2].flatMap((row) => [0, 1, 2, 3, 4].map((column) => ({ x: area.x + ((column + 0.5) / 5) * area.w, y: area.y + ((row + 0.5) / 3) * area.h })));
  const inset = Math.min(50, area.w / 2);
  points.push({ x: area.x + inset, y: area.y + Math.min(tool === 'table' ? 22 : 8, area.h / 2) });
  return points;
}

/**
 * `#ffffff` or `#000000` when the inherited color can't be read on any of
 * the sampled places; `null` when it can, or when that can't be told.
 */
export function readableInk(places: readonly (Backdrop | null)[]): '#ffffff' | '#000000' | null {
  const seen = places.filter((place) => place !== null);
  const ink = seen[0] ? parseColor(seen[0].ink) : null;
  if (!ink || !seen.every((place) => place.flat)) return null;
  const grounds = seen.map((place) => groundColor(place.fills));
  if (!grounds.every((ground) => ground !== null)) return null;
  const [r, g, b, alpha] = ink;
  const threshold = r === 0 && g === 0 && b === 0 && alpha === 1 ? 3 : 2;
  const shown = (ground: Rgb): Rgb => [r * alpha + ground[0] * (1 - alpha), g * alpha + ground[1] * (1 - alpha), b * alpha + ground[2] * (1 - alpha)];
  if (grounds.some((ground) => contrastOf(shown(ground), ground) >= threshold)) return null;
  const [white, black] = INKS.map((one) => Math.min(...grounds.map((ground) => contrastOf(one.rgb, ground))));
  return white! > black! ? '#ffffff' : '#000000';
}
