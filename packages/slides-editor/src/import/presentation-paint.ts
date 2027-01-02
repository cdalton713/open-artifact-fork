/** The fill and the line of a PowerPoint shape: what it says itself, else what its style names in the theme. */

import { readColorNode, type ThemePalette } from './presentation-colors.ts';
import type { ShapeChain } from './presentation-text.ts';
import { localChildren } from './presentation-xml.ts';

export interface Paint {
  /** Undefined where nothing is painted. */
  color?: string;
  /** Whether one color is all there was. */
  plain: boolean;
}

const NONE: Paint = { plain: true };

/** The fills a color can stand for. A picture has none: the style's color stands in for it. */
const FILLS = ['noFill', 'solidFill', 'gradFill', 'pattFill'];

const fillIn = (el: Element | undefined): Element | undefined => el && localChildren(el).find((child) => FILLS.includes(child.localName));

function paintOf(fill: Element, theme: ThemePalette): Paint {
  if (fill.localName === 'noFill') return NONE;
  return { color: readColorNode(fill, theme), plain: fill.localName === 'solidFill' };
}

/** What a style paints with entry `themed` of the theme, in the color that `ref` gives it. */
function styledPaint(ref: Element, themed: Element | undefined, theme: ThemePalette): Paint {
  const color = readColorNode(ref, theme);
  if (themed?.localName === 'noFill') return NONE;
  // Of a gradient made from the color, the color itself comes closest.
  if (!color || themed?.localName !== 'solidFill') return { color, plain: !themed };
  return paintOf(themed, { ...theme, colors: { ...theme.colors, phClr: color } });
}

const propsOf = (shape: Element): Element | undefined => localChildren(shape, 'spPr')[0];

/** The part of a shape's style for its fill or its line, and the number of the theme's entry it names. */
function styleOf(shape: Element, part: 'fillRef' | 'lnRef'): { ref: Element; index: number } | undefined {
  const style = localChildren(shape, 'style')[0];
  const ref = style && localChildren(style, part)[0];
  return ref && { ref, index: Number(ref.getAttribute('idx')) || 0 };
}

/** The fill of a shape, else of the placeholder it takes after. */
export function shapeFill(shapes: ShapeChain, theme: ThemePalette): Paint {
  for (const shape of shapes) {
    if (!shape) continue;
    const own = fillIn(propsOf(shape));
    if (own) return paintOf(own, theme);
    const style = styleOf(shape, 'fillRef');
    if (!style) continue;
    // 0 and 1000 name no fill. The fills of backgrounds are counted from 1001.
    const themed = style.index > 1000 ? theme.backdrops[style.index - 1001] : theme.fills[style.index - 1];
    return style.index % 1000 ? styledPaint(style.ref, themed, theme) : NONE;
  }
  return NONE;
}

/** PowerPoint's own width of a line, three quarters of a point. */
const LINE_EMU = 9525;

/** The line around a shape, or of a connector, with its width in EMU. */
export function shapeLine(shapes: ShapeChain, theme: ThemePalette): Paint & { width: number } {
  let width: number | undefined;
  const widthOf = (line: Element | undefined): number | undefined => {
    const stated = line?.getAttribute('w');
    return stated ? Number(stated) || 0 : undefined;
  };
  for (const shape of shapes) {
    if (!shape) continue;
    const props = propsOf(shape);
    const own = props && localChildren(props, 'ln')[0];
    width ??= widthOf(own);
    const fill = fillIn(own);
    const style = styleOf(shape, 'lnRef');
    if (!fill && !style) continue;
    const themed = style && theme.lines[style.index - 1];
    width ??= widthOf(themed);
    const paint = fill ? paintOf(fill, theme) : style!.index ? styledPaint(style!.ref, fillIn(themed), theme) : NONE;
    return { ...paint, width: width ?? LINE_EMU };
  }
  return { ...NONE, width: LINE_EMU };
}
