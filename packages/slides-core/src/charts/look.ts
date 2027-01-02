/** The colours and the text size a chart starts from, before its own settings. */

import { composite, contrastRatio, formatRgba, rgbaToHex, toRgba, type Rgba } from '../css/color.ts';
import { parseBackground } from '../css/values.ts';
import type { ChartSpec } from './model.ts';

/** Text size, in px, of a chart whose element names none. */
export const CHART_TEXT_SIZE = 24;

/** Text sizes, in px, the chart panel takes. */
export const CHART_TEXT_SIZE_RANGE = { min: 2, max: 96 } as const;

export const DARK_INK = '#141413';
const LIGHT_INK = '#ffffff';
const PAPER = '#ffffff';

/** The part of an element's styles that shows in a chart. */
export interface ChartStyles {
  color?: string;
  background?: string;
  'font-size'?: string;
  'font-weight'?: string;
}

export interface ChartLook {
  /** Text size in px. */
  size: number;
  ink: string;
  bold: boolean;
  /** The flat color the chart stands on; white where that is a gradient or a picture. */
  ground: string;
}

const solid = (color: Rgba): Rgba => ({ ...color, a: 1 });

/** Black or white words, whichever read better on a color; dark where they read equally well. */
function inkOn(ground: Rgba): string {
  const light = contrastRatio(toRgba(LIGHT_INK)!, ground);
  return light > contrastRatio(toRgba(DARK_INK)!, ground) ? LIGHT_INK : DARK_INK;
}

/** White or dark ink for words on a fill, however see-through that is. Dark when the fill is no plain color. */
export function inkOnFill(fill: string): string {
  const color = toRgba(fill);
  return color ? inkOn(solid(color)) : DARK_INK;
}

/** Whether text of a color stands out from what is behind it. Not when either cannot be read as a color. */
export function standsOut(color: string, behind: string | undefined): boolean {
  const text = toRgba(color);
  const under = toRgba(behind ?? '');
  return text !== null && under !== null && contrastRatio(text, solid(under)) >= 3;
}

/** The flat color of a background: null for none, `unknown` for a gradient, a picture or a color that cannot be read. */
function flatColor(background: string | undefined): Rgba | 'unknown' | null {
  if (!background || background === 'none') return null;
  const parsed = parseBackground(background);
  const color = parsed.ok && !parsed.value.gradient && !parsed.value.image ? toRgba(parsed.value.color ?? '') : null;
  if (!color) return 'unknown';
  return color.a > 0 ? color : null;
}

/** What a chart stands on: its own background over those behind it. */
function groundOf(chain: readonly ChartStyles[]): Rgba {
  let ground = toRgba(PAPER)!;
  for (const { background } of chain) {
    const color = flatColor(background);
    if (color === 'unknown') ground = toRgba(PAPER)!;
    else if (color) ground = composite(color, ground);
  }
  return ground;
}

function pixels(size: string | undefined): number | null {
  const value = /^\s*([\d.]+)px\s*$/.exec(size ?? '')?.[1];
  return value !== undefined && Number(value) > 0 ? Number(value) : null;
}

/**
 * The look of a chart inside a slide. `chain` holds the styles from the slide
 * inwards, the chart's own last. The words take the chart's color, else the
 * color text around it has, unless a card between them makes that unreadable.
 */
export function chartLook(chain: readonly ChartStyles[]): ChartLook {
  const own = chain.at(-1) ?? {};
  const ground = groundOf(chain);
  let ink = own.color;
  if (ink === undefined) {
    const colored = chain.findLastIndex((styles) => styles.color !== undefined);
    const around = chain[colored]?.color;
    const covered = chain.some((styles, i) => i > colored && flatColor(styles.background) !== null);
    ink = around === undefined || (covered && !standsOut(around, rgbaToHex(ground))) ? inkOn(ground) : around;
  }
  const color = toRgba(ink);
  const weight = own['font-weight'];
  return {
    size: pixels(own['font-size']) ?? CHART_TEXT_SIZE,
    ink: color ? rgbaToHex(solid(color)) : ink,
    bold: weight === 'bold' || Number(weight) >= 600,
    ground: rgbaToHex(ground),
  };
}

/** The quieter colors of a chart, which its ink sets: numbers and names, the axis line, the grid, joining lines. */
export function chartTones(chart: ChartSpec, look: Pick<ChartLook, 'ink' | 'ground'>): { quiet: string; axis: string; grid: string; joint: string } {
  const color = toRgba(look.ink) ?? toRgba(inkOnFill(look.ground))!;
  const faint = (share: number): string => formatRgba({ ...color, a: share });
  return {
    quiet: chart.align === 'center' ? look.ink : faint(0.72),
    axis: chart.axisColor ?? faint(0.4),
    grid: chart.gridColor ?? faint(0.15),
    joint: faint(0.7),
  };
}
