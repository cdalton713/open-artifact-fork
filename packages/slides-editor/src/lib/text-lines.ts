/** Text whose lines carry a look, a marker or a gap of their own: its lines, and the CSS each one draws with. */

import type { CSSProperties } from 'react';
import {
  lineMarkers,
  lineSpaceAbove,
  lineTexts,
  numberMarker,
  type LineLook,
  type LineMarker,
  type LineMarkerFont,
  type ListNode,
  type Run,
  type StyleMap,
  type TableCell,
  type TextAlign,
  type TextBlock,
  type TextBoxNode,
  type TextColumns,
} from '@openartifactsai/slides-core';
import { fitted, toReactStyle } from '../render/css.ts';
import { startsRtl } from './letters.ts';

/** Room for the marker of a cell's list, in em, where the cell sets no hanging indent. */
export const CELL_MARKER_ROOM = 1.2;
/** What a table cell pads its words with when nothing says otherwise: top and bottom, then the sides. */
const CELL_PADDING = ['0.35em', '0.6em'] as const;

/** Splits runs into logical lines at `\n`, keeping all inline marks intact. */
export function splitRunsByLine(runs: readonly Run[]): Run[][] {
  const lines: Run[][] = [[]];
  for (const run of runs) {
    if (run.marks?.math || !run.text.includes('\n')) {
      lines[lines.length - 1]!.push(run);
      continue;
    }
    const parts = run.text.split('\n');
    parts.forEach((part, idx) => {
      if (idx > 0) lines.push([]);
      if (part) lines[lines.length - 1]!.push({ ...run, text: part });
    });
  }
  return lines;
}

export interface DrawnLine {
  runs: Run[];
  look?: LineLook;
  marker?: LineMarker;
  /** Extra room above it, in px. */
  space?: number;
}

interface OwnLines {
  lineLooks?: ReadonlyArray<LineLook | null>;
  lineSpaces?: readonly number[];
}

/** The lines of a text. `list` is the marker of the lines that name none, and `typing` a blank line that shows its marker. */
export function drawnLines(runs: readonly Run[], { lineLooks, lineSpaces }: OwnLines, list?: string, typing?: number): DrawnLine[] {
  const lines = splitRunsByLine(runs);
  const markers = lineMarkers(lines.map((line) => !line.some((run) => run.text.trim())), lineLooks, list, typing);
  return lines.map((words, i) => ({ runs: words, look: lineLooks?.[i] ?? undefined, marker: markers[i], space: lineSpaceAbove(lineSpaces, i) }));
}

const px = (value: number): string => `${value}px`;

const cssName = (name: string): string => (name.startsWith('--') ? name : name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`));

/** The text of a `style` attribute. */
export function cssText(style: CSSProperties, prefix = ''): string {
  return Object.entries(style).filter(([, value]) => value !== undefined).map(([name, value]) => `${prefix}${cssName(name)}:${String(value)}`).join(';');
}

/** A line's own side, indents and line height. */
export function lineLookStyle(look: LineLook | undefined): CSSProperties {
  if (!look) return {};
  const style: CSSProperties = {};
  if (look.align) style.textAlign = look.align;
  if (look.shift !== undefined) style.marginInlineStart = px(look.shift);
  if (look.end !== undefined) style.marginInlineEnd = px(look.end);
  if (look.first !== undefined) style.textIndent = px(look.first);
  if (look.line !== undefined) style.lineHeight = String(look.line);
  return style;
}

/** One line of a paragraph. Only the first takes the paragraph's first-line indent, unless that is for each line. */
export function paragraphLineStyle(line: DrawnLine, index: number, paragraph: StyleMap): CSSProperties {
  const style: CSSProperties = { display: 'block', ...lineLookStyle(line.look) };
  if (line.space !== undefined) style.marginTop = fitted(px(line.space));
  if (index > 0 && line.look?.first === undefined && paragraph['text-indent'] && !paragraph['text-indent'].includes('each-line')) style.textIndent = 0;
  return style;
}

const markerFace = (face: string): string => `"${face}", sans-serif`;

/** The marker of a paragraph's line stands among its words, in room of its own. */
export function inlineMarkerStyle({ color, font }: LineLook): CSSProperties {
  const style: CSSProperties = { display: 'inline-block', minWidth: `${font?.gap ?? 1.25}em`, paddingInlineEnd: font?.gap === undefined ? '0.3em' : undefined, textIndent: 0 };
  if (color) style.color = color;
  if (font?.size) style.fontSize = `${font.size}em`;
  if (font?.face) style.fontFamily = markerFace(font.face);
  return style;
}

/** What `li::marker` reads its font from; an item with one also carries `data-open-artifacts-marker-font`. */
export function markerFontStyle(font: LineMarkerFont | undefined): Record<string, string> {
  if (!font) return {};
  return {
    '--open-artifacts-marker-size': font.size === undefined ? 'initial' : `${font.size}em`,
    '--open-artifacts-marker-gap': font.gap === undefined ? 'initial' : `${font.gap}em`,
    '--open-artifacts-marker-face': font.face ? markerFace(font.face) : 'initial',
  };
}

/** One item of a list with a look of its own, or with room above it. */
export function listItemStyle(look: LineLook | undefined, space: number | undefined): CSSProperties {
  const style: CSSProperties & Record<`--${string}`, string> = { ...lineLookStyle(look), ...markerFontStyle(look?.font) };
  if (space) style.paddingTop = fitted(px(space));
  if (look?.type) style.listStyleType = look.type;
  if (look?.inside !== undefined) style.listStylePosition = look.inside ? 'inside' : 'outside';
  if (look?.color) style['--open-artifacts-marker'] = look.color;
  return style;
}

/** The style of a list as it stands at `level`, over the style the list itself stands in. */
function levelSurroundings(list: ListNode, level: number, base: StyleMap): StyleMap {
  return Object.assign({ ...base }, ...Array.from({ length: level }, (_, i) => list.levels?.[i + 1]));
}

/** A list nested under an item of `level` that has a look of its own stands where it would without it. */
export function underItemStyle(look: LineLook | undefined, nodeList: ListNode, level: number, base: StyleMap): CSSProperties {
  if (!look) return {};
  const list = levelSurroundings(nodeList, level, base);
  const back: LineLook = {};
  if (look.align) back.align = (list['text-align'] as TextAlign | undefined) ?? 'start';
  if (look.shift) back.shift = -look.shift;
  if (look.end) back.end = -look.end;
  if (look.first) back.first = 0;
  const style = lineLookStyle(back);
  if (look.line !== undefined) style.lineHeight = list['line-height'] ?? '1.2';
  if (look.inside !== undefined) style.listStylePosition = (list['list-style-position'] as CSSProperties['listStylePosition']) ?? 'outside';
  return style;
}

/** Text that flows in columns; a line may stand alone at the foot or the head of one. */
export const columnsStyle = (columns?: TextColumns): CSSProperties => (columns ? { columnCount: columns.count, columnGap: `${columns.gap}px`, orphans: 1, widows: 1 } : {});

/** The blocks of a text box, each with the looks and gaps the box gives its lines; `space` is the room above its first line. */
export function boxBlocks(box: TextBoxNode): Array<{ block: TextBlock; space?: number }> {
  let line = 0;
  const markers = box.lineLooks && lineMarkers(lineTexts(box).map((words) => !words.trim()), box.lineLooks);
  return box.blocks.map((block) => {
    const first = line;
    const count = lineTexts(block).length;
    line += count;
    const own = { ...block };
    if (box.lineLooks) {
      own.lineLooks = box.lineLooks.slice(first, first + count);
      // The count goes on from the paragraph above.
      if (block.kind === 'text') own.lineLooks = own.lineLooks.map((look, i) => (look && markers?.[first + i]?.number ? { ...look, start: markers[first + i]!.number } : look));
    }
    if (box.lineSpaces) own.lineSpaces = Array.from({ length: count }, (_, i) => lineSpaceAbove(box.lineSpaces, first + i) ?? 0);
    if (box.tabs) own.tabs = box.tabs;
    return { block: own, space: lineSpaceAbove(box.lineSpaces, first) };
  });
}

/* -------------------------------------------------------------------------- */
/* Table cells                                                                 */
/* -------------------------------------------------------------------------- */

/** The marker every line of a cell takes; undefined for a cell that is no list. */
export function cellListMarker(style: StyleMap): string | undefined {
  const type = style['list-style-type'];
  return type === 'none' ? undefined : type;
}

/** The lines of a cell that draws them one by one; undefined for one whose words simply flow. */
export function cellLines(cell: TableCell, style: StyleMap, typing?: number): DrawnLine[] | undefined {
  const list = cellListMarker(style);
  if (!list && !cell.lineLooks && !cell.lineSpaces) return undefined;
  const lines = drawnLines(cell.runs, cell, list, typing);
  if (typing === undefined && lines.length > 1 && lines.at(-1)!.runs.length === 0) lines.pop();
  return lines;
}

/** Whether the lines of a cell are numbered. */
export function isNumbered(lines: readonly DrawnLine[]): boolean {
  return lines.some((line) => line.marker && numberMarker(line.marker.type));
}

export type CellSide = 'left' | 'center' | 'right' | 'justify';

/** The side the words of a cell stand on. */
export function cellSide(align: string | undefined, rtl: boolean): CellSide {
  if (align === 'left' || align === 'center' || align === 'right' || align === 'justify') return align;
  return (align === 'end') === rtl ? 'left' : 'right';
}

/** One line of a cell. A marked one is as wide as its words, so that its marker stands beside them on any side. */
export function cellLineStyle({ runs, look, marker, space }: DrawnLine, side: CellSide, rtl: boolean): CSSProperties {
  const style: CSSProperties & Record<`--${string}`, string> = { ...lineLookStyle(look), ...markerFontStyle(look?.font) };
  if (space) style.marginTop = fitted(px(space));
  if (!marker) return { ...style, display: 'block' };
  style.listStyleType = marker.type;
  style.listStylePosition = look?.inside ? 'inside' : 'outside';
  const color = look?.color ?? runs.find((run) => run.text.trim())?.marks?.color;
  if (color) style['--open-artifacts-marker'] = color;
  if (look?.inside) return style;
  const shift = look?.shift ?? 0;
  const end = look?.end ?? 0;
  const at = look?.align ? cellSide(look.align, rtl) : side;
  const starts = at === (rtl ? 'right' : 'left');
  Object.assign(style, { width: 'fit-content', maxWidth: shift + end ? `calc(100% - ${px(shift + end)})` : '100%' });
  if (at === 'center') Object.assign(style, { position: 'relative', insetInlineStart: px((shift - end) / 2) });
  if (at === 'center' || starts) style.marginInlineEnd = 'auto';
  if (at === 'center' || (at !== 'justify' && !starts)) style.marginInlineStart = 'auto';
  return style;
}

/** The four sides of a `padding`, or of a cell's own when there is none. */
function paddingSides(padding: string | undefined): [top: string, right: string, bottom: string, left: string] {
  const [top = CELL_PADDING[0], right = padding ? top : CELL_PADDING[1], bottom = top, left = right] = padding?.split(/\s+/) ?? [];
  return [top, right, bottom, left];
}

/** Whether a cell reads from right to left: with its slide (`rtl`), or, in a list, by its first letter. */
export function cellReadsRtl(cell: TableCell, style: StyleMap, rtl: boolean): boolean {
  return rtl || (cellListMarker(style) !== undefined && startsRtl(cell.runs.map((run) => run.text).join('')));
}

/** The style of a `<td>`: a list keeps room for its markers on the side its words start from (`rtl`: the right). */
export function cellBoxStyle(style: StyleMap, rtl: boolean, resolveUrl?: (url: string) => string): CSSProperties {
  if (!cellListMarker(style)) return toReactStyle(style, { resolveUrl });
  const { 'list-style-type': _marker, 'list-style-position': _place, 'text-indent': hang, padding, ...rest } = style;
  if (rtl) rest['text-align'] ??= 'right';
  const sides = paddingSides(padding);
  const start = rtl ? 1 : 3;
  const room = Number.parseFloat(hang ?? '');
  sides[start] = `calc(${sides[start]} + ${room > 0 ? px(room) : `${CELL_MARKER_ROOM}em`})`;
  return { ...toReactStyle(rest, { resolveUrl }), padding: sides.join(' ') };
}
