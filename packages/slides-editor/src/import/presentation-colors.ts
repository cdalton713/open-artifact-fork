/** The colors of a PowerPoint file: a color of its theme or one of its own, then what is done to it. */

import { hslToRgb, rgbaToHex, toRgba, type Rgba } from '@openartifactsai/slides-core';
import { localChildren } from './presentation-xml.ts';

export interface ThemePalette {
  colors: Record<string, string>;
  /** Which of `colors` the text, the background and the other names of a slide's colors stand for. */
  names: Readonly<Record<string, string>>;
  headingFont?: string;
  bodyFont?: string;
  /** What the styles of shapes name by number: fills, fills made for a background, and lines. */
  fills: Element[];
  backdrops: Element[];
  lines: Element[];
}

/** One change to a color, as the file names it: `lumMod` of 0.2 keeps a fifth of the lightness. */
export type ColorChange = readonly [name: string, amount: number];

const within = (value: number): number => Math.min(1, Math.max(0, value));

/** A channel of 0 to 255 as an amount of light, and back. */
const toLight = (channel: number): number => {
  const part = channel / 255;
  return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
};
const fromLight = (light: number): number => 255 * (light <= 0.0031308 ? light * 12.92 : 1.055 * light ** (1 / 2.4) - 0.055);

/** Hue in turns, saturation and lightness from 0 to 1. */
function toHsl({ r, g, b }: Rgba): { hue: number; sat: number; lum: number } {
  const [red, green, blue] = [r / 255, g / 255, b / 255];
  const top = Math.max(red, green, blue), low = Math.min(red, green, blue), spread = top - low;
  const lum = (top + low) / 2;
  if (!spread) return { hue: 0, sat: 0, lum };
  const sixth = top === red ? (green - blue) / spread : top === green ? 2 + (blue - red) / spread : 4 + (red - green) / spread;
  return { hue: (sixth / 6 + 1) % 1, sat: spread / (1 - Math.abs(2 * lum - 1)), lum };
}

const lit = (color: Rgba, change: (light: number) => number): Rgba => {
  const channel = (value: number): number => fromLight(within(change(toLight(value))));
  return { ...color, r: channel(color.r), g: channel(color.g), b: channel(color.b) };
};

/** `color` after the changes, each made to what the one before it left. PowerPoint counts the lightness of a tint or a shade in light, and the rest in HSL. */
export function changeColor(color: Rgba, changes: readonly ColorChange[]): Rgba {
  return changes.reduce<Rgba>((now, [name, amount]) => {
    if (name === 'tint') return lit(now, light => light * amount + 1 - amount);
    if (name === 'shade') return lit(now, light => light * amount);
    const [, part, how] = /^(alpha|hue|sat|lum)(Mod|Off|)$/.exec(name) ?? [];
    if (!part) return now;
    const changed = (value: number): number => how === 'Mod' ? value * amount : how === 'Off' ? value + amount : amount;
    if (part === 'alpha') return { ...now, a: within(changed(now.a)) };
    const hsl = { ...toHsl(now) };
    if (part === 'hue') hsl.hue = changed(hsl.hue);
    else if (part === 'sat') hsl.sat = within(changed(hsl.sat));
    else hsl.lum = within(changed(hsl.lum));
    const [r, g, b] = hslToRgb(hsl.hue * 360, hsl.sat, hsl.lum);
    return { r, g, b, a: now.a };
  }, color);
}

/** Percentages are thousandths of a percent or end in `%`. The angle of a hue is in 60,000ths of a degree. */
function amountOf(change: Element): number {
  const value = change.getAttribute('val') ?? '';
  if (value.endsWith('%')) return Number(value.slice(0, -1)) / 100;
  return Number(value) / (/^hue(Off)?$/.test(change.localName) ? 360 * 60000 : 100000);
}

/** The names of a slide's colors where no color map gives them: dark text on a light background. */
export const USUAL_NAMES: ThemePalette['names'] = { tx1: 'dk1', tx2: 'dk2', bg1: 'lt1', bg2: 'lt2' };

/** The color map a master, a layout, a slide or a chart states. The last three may leave it to the one they are based on. */
function colorMap({ documentElement: part }: Document): Element | undefined {
  const [own] = localChildren(part, 'clrMap');
  if (own) return own;
  const [other] = localChildren(part, 'clrMapOvr');
  return other?.hasAttribute('tx1') ? other : other && localChildren(other, 'overrideClrMapping')[0];
}

/** `theme` with the names that the first of `parts` with a color map gives its colors. */
export function withColorMap(theme: ThemePalette, ...parts: ReadonlyArray<Document | undefined>): ThemePalette {
  for (const part of parts) {
    const map = part && colorMap(part);
    if (map) return { ...theme, names: { ...USUAL_NAMES, ...Object.fromEntries([...map.attributes].map(({ name, value }) => [name, value])) } };
  }
  return theme;
}

/** A color by its name in a slide, such as `tx1`, or in the theme. */
export const namedColor = (name: string, theme: ThemePalette): string | undefined => theme.colors[theme.names[name] ?? name];

function baseColor(el: Element, theme: ThemePalette): string | undefined {
  const value = el.getAttribute(el.localName === 'sysClr' ? 'lastClr' : 'val') ?? '';
  if (el.localName === 'schemeClr') return namedColor(value, theme);
  return /^[0-9a-f]{6}$/i.test(value) ? `#${value.toLowerCase()}` : undefined;
}

/** `#rrggbb`, or `#rrggbbaa` for a color that can be seen through: charts take no other spelling. */
const inHex = (color: Rgba): string => rgbaToHex(color) + (color.a < 1 ? Math.round(255 * color.a).toString(16).padStart(2, '0') : '');

/** The first color stated in `el`, as CSS. */
export function readColorNode(el: Element | null, theme: ThemePalette): string | undefined {
  for (const kind of ['srgbClr', 'schemeClr', 'sysClr']) {
    const stated = el?.getElementsByTagNameNS('*', kind)[0];
    const base = stated && baseColor(stated, theme);
    if (!base) continue;
    const changes = localChildren(stated).map((change): ColorChange => [change.localName, amountOf(change)]).filter(([, amount]) => Number.isFinite(amount));
    const color = changes.length ? toRgba(base) : null;
    return color ? inHex(changeColor(color, changes)) : base;
  }
  return undefined;
}
