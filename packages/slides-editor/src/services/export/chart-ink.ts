/** Colours, lines, words and places as an office chart writes them. */

import { toRgba } from '@openartifactsai/slides-core';
import type { WrittenFont } from './font-cuts.ts';

/** A slide's px in the units of an office file. */
const EMU_PER_PX = 6350;
const SIZE_PER_PX = 50;

export interface WordStyle {
  /** In px. */
  size: number;
  color: string;
  bold: boolean;
}

export interface LineStyle {
  color: string | undefined;
  /** In px. */
  width: number;
  dash?: 'sysDash' | 'sysDot';
}

export interface FadedFill {
  from: string;
  to: string;
  across: boolean;
}

export interface ChartInk {
  /** A fill, or none where there is no colour or it cannot be seen. */
  fill(color: string | FadedFill | undefined): string;
  line(line: LineStyle | undefined): string;
  /** The look of an area: its fill, then its edge. */
  area(fill: string | FadedFill | undefined, edge?: LineStyle): string;
  /** The look of words the office program puts in itself. */
  style(words: WordStyle, turn?: number): string;
  /** Words written out, a paragraph for each line. */
  text(lines: readonly string[], words: WordStyle, options?: { turn?: number; align?: 'l' | 'ctr' }): string;
}

const NOTHING = '<a:noFill/>';

export function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Numbers of a file: short, without the noise of a calculation. */
export const plain = (value: number): string => String(Number(value.toFixed(6)));

/** A place in shares of the drawing. `free` counts from where the office program would put it. */
export function placeAt(x: number, y: number, size?: { w: number; h: number }, kind: 'fixed' | 'plot' | 'free' = 'fixed'): string {
  const modes = kind === 'free' ? '' : '<c:xMode val="edge"/><c:yMode val="edge"/>';
  const room = size ? `<c:w val="${plain(size.w)}"/><c:h val="${plain(size.h)}"/>` : '';
  return `<c:layout><c:manualLayout>${kind === 'plot' ? '<c:layoutTarget val="inner"/>' : ''}${modes}<c:x val="${plain(x)}"/><c:y val="${plain(y)}"/>${room}</c:manualLayout></c:layout>`;
}

/** The ink of one chart. `typeface` is the font of its words, `boldFace` that of the bold ones, `opacity` lies over everything it draws. */
export function chartInk({ typeface, boldFace, opacity = 1, lang }: { typeface?: string; boldFace?: WrittenFont; opacity?: number; lang: string }): ChartInk {
  const swatch = (css: string): string => {
    const { r, g, b, a } = toRgba(css) ?? { r: 0, g: 0, b: 0, a: 1 };
    const hex = [r, g, b].map((part) => Math.round(part).toString(16).padStart(2, '0')).join('').toUpperCase();
    const alpha = a * opacity;
    return alpha < 1 ? `<a:srgbClr val="${hex}"><a:alpha val="${Math.round(alpha * 100_000)}"/></a:srgbClr>` : `<a:srgbClr val="${hex}"/>`;
  };
  const unseen = (css: string): boolean => opacity === 0 || toRgba(css)?.a === 0;

  const fill: ChartInk['fill'] = (color) => {
    if (color === undefined) return NOTHING;
    if (typeof color === 'string') return unseen(color) ? NOTHING : `<a:solidFill>${swatch(color)}</a:solidFill>`;
    const stops = [color.from, color.to].map((stop, i) => `<a:gs pos="${i * 100_000}">${swatch(stop)}</a:gs>`).join('');
    return `<a:gradFill><a:gsLst>${stops}</a:gsLst><a:lin ang="${color.across ? 0 : 5_400_000}" scaled="0"/></a:gradFill>`;
  };
  const line: ChartInk['line'] = (style) => {
    if (style?.color === undefined || unseen(style.color)) return `<a:ln>${NOTHING}</a:ln>`;
    const dash = style.dash ? `<a:prstDash val="${style.dash}"/>` : '';
    return `<a:ln w="${Math.round(style.width * EMU_PER_PX)}" cap="rnd">${fill(style.color)}${dash}<a:round/></a:ln>`;
  };
  const face = (font: string | undefined): string => (font ? ['latin', 'ea', 'cs'].map((script) => `<a:${script} typeface="${esc(font)}"/>`).join('') : '');
  const look = ({ size, bold, color }: WordStyle): string =>
    ` sz="${Math.max(100, Math.round(size * SIZE_PER_PX))}" b="${bold && boldFace?.bold !== false ? 1 : 0}">${fill(color)}${face((bold && boldFace?.font) || typeface)}`;
  const frame = (turn: number | undefined): string => (turn === undefined ? '<a:bodyPr/>' : `<a:bodyPr rot="${turn * 60_000}" vert="horz"/>`) + '<a:lstStyle/>';

  return {
    fill,
    line,
    area: (color, edge) => `<c:spPr>${fill(color)}${line(edge)}</c:spPr>`,
    style: (words, turn) =>
      `<c:txPr>${frame(turn)}<a:p><a:pPr><a:defRPr${look(words)}</a:defRPr></a:pPr><a:endParaRPr lang="${esc(lang)}"/></a:p></c:txPr>`,
    text: (lines, words, { turn, align = 'ctr' } = {}) => {
      const paragraphs = lines.map(
        (written) =>
          `<a:p><a:pPr algn="${align}"><a:defRPr${look(words)}</a:defRPr></a:pPr><a:r><a:rPr lang="${esc(lang)}"${look(words)}</a:rPr><a:t>${esc(written)}</a:t></a:r></a:p>`,
      );
      return `<c:tx><c:rich>${frame(turn)}${paragraphs.join('')}</c:rich></c:tx>`;
    },
  };
}
