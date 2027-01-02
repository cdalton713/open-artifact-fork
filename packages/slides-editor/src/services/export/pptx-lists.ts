import { isBulletMarker, markerText, numberMarker, type LineMarker, type NumberMarker } from '@openartifactsai/slides-core';
import { CELL_MARKER_ROOM, type DrawnLine } from '../../lib/text-lines.ts';
import type { OutsideMarker } from './measure-lists.ts';
import type { Paragraph } from './ooxml.ts';

/** What Office calls each way of counting; the signs around the number are named after it. */
const officeCounters: Record<string, string> = {
  decimal: 'arabic',
  'lower-alpha': 'alphaLc', 'upper-alpha': 'alphaUc',
  'lower-roman': 'romanLc', 'upper-roman': 'romanUc',
  'circled-decimal': 'circleNumDb', 'filled-circled-decimal': 'circleNumWdBlack',
};
/** A square typed as a marker looks like the marker of that name, which office fonts draw as `\u00a7` of Wingdings. */
const SMALL_SQUARE = '\u25aa';
/** The circles of Office end here. */
const lastCircle = 10;

function officeScheme({ counter, before, after }: NumberMarker): string {
  const signs = before ? 'ParenBoth' : after === ')' ? 'ParenR' : after ? 'Period' : 'Plain';
  return officeCounters[counter]! + signs;
}

export interface Marker {
  bullet?: Paragraph['bullet'];
  prefix?: string;
  hanging?: boolean;
}

/** The one name a marker is known by here, whichever of its names the page uses. */
const markerName = (type: string): string => type.replace(/^(lower|upper)-latin/, '$1-alpha');

/** What the page draws beside item `n` of a list, for measuring. */
export function outsideMarker(type: string, n: number): OutsideMarker {
  const name = markerName(type);
  return { type: name, text: markerText(name, n) };
}

const inNativeRange = (n: number): boolean => n >= 1 && n <= 32767;

/** The marker of item `n`: Office's own count from `start`, or typed text where that cannot say it. */
function numberedItem(type: string, marker: NumberMarker, n: number, start: number, inside: boolean, typed: boolean): Marker {
  if (inside || typed || (type.endsWith('circled-decimal') && n > lastCircle)) {
    return { prefix: markerText(type, n) + (inside ? ' ' : '\t'), hanging: !inside };
  }
  return { bullet: { type: 'number', scheme: officeScheme(marker), start } };
}

/**
 * Keep native numbering when it can reproduce the list. A literal marker is
 * its own editable run, so a link or custom color on the first word stays
 * independent. Outside markers get a hanging tab stop at the text edge.
 * Office counts on through items that say the same start, so each says it;
 * `again` is for a count that starts over at the number it started from before.
 */
export function listMarker(type: string, inside: boolean, start: number, descending: boolean, index: number, again = false): Marker {
  const known = markerName(type);
  if (isBulletMarker(known)) {
    const glyph = markerText(known, 0);
    if (inside) return { prefix: glyph + '\u2003' };
    return { bullet: known === 'square' ? { type: 'char', char: '\u00a7', font: 'Wingdings' } : { type: 'char', char: glyph } };
  }
  const numbered = numberMarker(known);
  if (numbered) {
    const n = start + (descending ? -index : index);
    return numberedItem(known, numbered, n, start, inside, descending || again || !inNativeRange(start));
  }
  const literal = markerText(known, 0);
  if (literal.trim() === SMALL_SQUARE) return listMarker('square', inside, start, descending, index);
  if (!literal.trim()) return {};
  const glyph = literal.trim();
  if (!inside && glyph.length === 1 && !/[\p{C}\p{Z}\p{Emoji_Presentation}]/u.test(glyph)) {
    return { bullet: { type: 'char', char: glyph, ownFont: true } };
  }
  return { prefix: literal, hanging: !inside };
}

export interface CountPlace {
  /** The number this stretch of the count started from, and how far into it the item is. */
  start: number;
  index: number;
  again: boolean;
}

/** Where each item stands in the count of its list. A number of its own (`value`), or another own marker (`type`) than the item before, starts a new stretch. */
export function countPlaces(items: ReadonlyArray<{ type: string; value?: number }>, first: number, descending: boolean): CountPlace[] {
  let place: CountPlace = { start: first, index: -1, again: false };
  return items.map(({ type, value }, i) => {
    const changed = i > 0 && items[i - 1]!.type !== type;
    const next = { ...place, index: place.index + 1 };
    if (value !== undefined) place = { start: value, index: 0, again: i > 0 && !changed && value === place.start };
    else if (changed) place = { start: next.start + (descending ? -next.index : next.index), index: 0, again: false };
    else place = next;
    return place;
  });
}

/**
 * The markers of lines drawn one by one, with the numbers the canvas draws. Office's count runs on through plain lines
 * only: once a line has settings of its own or no marker, each number says where it starts. `pictureOf` finds the
 * file's copy of a picture that marks a line.
 */
export function cellMarkers(lines: readonly DrawnLine[], pictureOf?: (source: string) => string | undefined): Marker[] {
  let stated = lines.some((line) => line.look);
  let last: LineMarker | undefined;
  return lines.map(({ marker, look }) => {
    const media = look?.image && !look.inside ? pictureOf?.(look.image) : undefined;
    if (media) return { bullet: { type: 'picture', media } };
    if (!marker) {
      stated = true;
      return {};
    }
    const { type, number } = marker;
    const inside = look?.inside ?? false;
    const numbered = numberMarker(type);
    if (!numbered) return listMarker(type, inside, 1, false, 0);
    const repeats = last?.type === type && last.number === number;
    last = marker;
    return numberedItem(type, numbered, number, stated ? number : 1, inside, repeats || (stated && !inNativeRange(number)));
  });
}

/**
 * Where the words of a cell's line stand and how far its first line hangs, in px. `room` is what the cell keeps for
 * its markers: its hanging indent, or 1.2em in a list without one.
 */
export function cellLineIndent({ look, marker }: DrawnLine, cell: { room: number; em: number; list: boolean }): Pick<Paragraph, 'marginLeft' | 'hanging' | 'marginRight'> {
  const ownFirst = look?.first;
  const left = Math.max(0, (look?.shift ?? 0) + (!cell.list && ownFirst !== undefined ? 0 : cell.room));
  let hanging = 0;
  if (marker && !look?.inside) hanging = cell.room || cell.em * CELL_MARKER_ROOM;
  else if (ownFirst !== undefined) hanging = -ownFirst;
  else if (!cell.list) hanging = cell.room;
  return { marginLeft: left || undefined, hanging: Math.min(left, hanging) || undefined, marginRight: look?.end || undefined };
}
