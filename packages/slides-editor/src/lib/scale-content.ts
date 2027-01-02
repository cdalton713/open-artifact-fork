/**
 * Scaling the lengths an element holds outside its style: the places of its
 * lines, its tab stops and columns. Each stays within what the format takes.
 */

import { FONT_SIZE_RANGE, round2, type ItemMargin, type LineLook, type TextColumns, type TextTabStop } from '@openartifactsai/slides-core';

const LONGEST_INDENT = 512;
const LONGEST_SPACE = 256;
const FURTHEST_TAB = 10000;

/** A length times `factor`, at most `longest` either way unless it was longer already. */
export function scaleLength(length: number, factor: number, longest = Infinity): number {
  const most = Math.max(longest, Math.abs(length));
  return round2(Math.min(most, Math.max(-most, length * factor)));
}

/** A font size times `factor`: a tenth of a px at the finest, and never made larger by the smallest size allowed. */
export function scaleFontSize(size: number, factor: number): number {
  const scaled = Math.floor(size * factor * 10 + 1e-6) / 10;
  return Math.min(FONT_SIZE_RANGE.max, Math.max(Math.min(size, FONT_SIZE_RANGE.min), scaled));
}

/** What text, lists, text boxes and table cells say about their lines. */
interface Lines {
  lineSpaces?: number[];
  lineLooks?: Array<LineLook | null>;
  columns?: TextColumns;
  tabs?: TextTabStop[];
}

function scaleLine(look: LineLook | null, factor: number): LineLook | null {
  if (!look) return null;
  const out = { ...look };
  for (const key of ['shift', 'end', 'first'] as const) {
    if (look[key] !== undefined) out[key] = scaleLength(look[key], factor, LONGEST_INDENT);
  }
  return out;
}

/** The lengths of an element's lines, scaled: only those it sets. */
export function scaleLines({ lineSpaces, lineLooks, columns, tabs }: Lines, factor: number): Lines {
  return {
    ...(lineSpaces && { lineSpaces: lineSpaces.map((space) => scaleLength(space, factor, LONGEST_SPACE)) }),
    ...(lineLooks && { lineLooks: lineLooks.map((look) => scaleLine(look, factor)) }),
    ...(columns && { columns: { ...columns, gap: scaleLength(columns.gap, factor, LONGEST_SPACE) } }),
    // A stop at 0 is no stop.
    ...(tabs && { tabs: tabs.map((tab) => ({ ...tab, at: Math.max(0.01, scaleLength(tab.at, factor, FURTHEST_TAB)) })) }),
  };
}

/** The first-line indent of a text box, scaled. */
export function scaleIndent(indent: number, factor: number): number {
  return scaleLength(indent, factor, LONGEST_INDENT);
}

/** The room around list items, scaled. */
export function scaleItemMargin(margin: ItemMargin, factor: number): ItemMargin {
  return { top: scaleLength(margin.top, factor, LONGEST_SPACE), bottom: scaleLength(margin.bottom, factor, LONGEST_SPACE) };
}
