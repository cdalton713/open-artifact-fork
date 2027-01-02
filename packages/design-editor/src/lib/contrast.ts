/** Whether text can be read on what is behind it: WCAG contrast over the painted fills. */

import { parseColor, type Backdrop } from '@openartifactsai/dc';

export type Rgb = readonly [number, number, number];

/** The color the fills make over a white page; `null` when one can't be read. */
export function groundColor(fills: readonly string[]): Rgb | null {
  let out: Rgb = [255, 255, 255];
  for (const fill of [...fills].reverse()) {
    const color = parseColor(fill);
    if (!color) return null;
    out = over(color, out);
  }
  return out;
}

const over = ([r, g, b, alpha]: readonly [number, number, number, number], below: Rgb): Rgb => [r * alpha + below[0] * (1 - alpha), g * alpha + below[1] * (1 - alpha), b * alpha + below[2] * (1 - alpha)];

function luminance(color: Rgb): number {
  const [r, g, b] = color.map((value) => {
    const unit = value / 255;
    return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastOf(a: Rgb, b: Rgb): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/** Large by WCAG: from 24px, or from 18.66px in bold. */
export const isLargeText = (size: number, weight: number): boolean => size >= 24 || (size >= 18.66 && weight >= 700);

/** One text as its contrast is judged. */
export interface InkOnGround {
  /** The text color as computed. */
  ink: string;
  behind: Backdrop;
  large: boolean;
}

export interface ContrastVerdict {
  passes: boolean;
  /** The lowest ratio over the grounds. */
  ratio: number;
  min: number;
  /** The ground that gives it, as `rgb(…)`. */
  ground: string;
}

/**
 * One verdict for several texts: they share a color, every ground is judged,
 * and the large-text threshold applies only when all are large. `null` when
 * the colors differ or one can't be told.
 */
export function contrastVerdict(texts: readonly (InkOnGround | null)[]): ContrastVerdict | null {
  const first = texts[0];
  if (!first || !texts.every((text) => text && text.ink === first.ink && !text.behind.picture)) return null;
  const ink = parseColor(first.ink);
  if (!ink || ink[3] === 0) return null;
  let worst: { ratio: number; ground: Rgb } | null = null;
  for (const text of texts) {
    const ground = groundColor(text!.behind.fills);
    if (!ground) return null;
    const ratio = contrastOf(over(ink, ground), ground);
    if (!worst || ratio < worst.ratio) worst = { ratio, ground };
  }
  const min = texts.every((text) => text!.large) ? 3 : 4.5;
  return { passes: worst!.ratio >= min, ratio: worst!.ratio, min, ground: `rgb(${worst!.ground.map(Math.round).join(', ')})` };
}

/** A ratio to one decimal, never rounded up into a pass. */
export function ratioFigure(ratio: number): string {
  const floored = Math.floor(ratio * 10 + 1e-6) / 10;
  return floored < 10 || !Number.isInteger(floored) ? floored.toFixed(1) : String(floored);
}
