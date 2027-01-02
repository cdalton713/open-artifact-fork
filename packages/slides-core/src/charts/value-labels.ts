/** The label of one value: its words in lines, and drawing them, with a card behind them and a line to what they belong to. */

import { CHART_LINE, clipLine, setInLines } from './labels.ts';
import { inkOnFill, standsOut } from './look.ts';
import type { ChartLabelMode, ChartSpec } from './model.ts';
import {
  greatest,
  lineMark,
  placedAt,
  rectMark,
  textBlock,
  textUpwards,
  within,
  type Box,
  type ChartLabelHit,
  type Point,
  type Sheet,
  type TextLook,
} from './sheet.ts';
import { isRound, labelWords } from './shown.ts';

export interface ValueLabel {
  series: number;
  row: number;
  lines: readonly string[];
  size: number;
  bold: boolean;
  /** The room it takes as it is drawn, turned or not. */
  w: number;
  h: number;
}

/** How the labels of a chart are set where a value says nothing of its own. */
export const chartLabelLook = (sheet: Sheet): { size: number; bold: boolean } => ({
  size: sheet.chart.labelsSize ?? sheet.size,
  bold: sheet.chart.labelsBold ?? (sheet.bold || !sheet.centered),
});

/** Sets the label of a value; undefined when it has none. `room` is how wide its lines may get. */
export function setValueLabel(sheet: Sheet, series: number, row: number, room = sheet.width / 4): ValueLabel | undefined {
  const { chart } = sheet;
  const words = labelWords(chart, series, row, sheet.locale);
  if (!words) return undefined;
  const point = chart.series[series]?.points?.[row];
  const usual = chartLabelLook(sheet);
  const size = point?.labelSize ?? usual.size;
  const bold = point?.labelBold ?? usual.bold;
  const widthOf = (line: string): number => sheet.measure(line, size, bold);
  const quarter = sheet.width / 4;
  const own = point?.labelRoom === undefined ? room : point.labelRoom * sheet.width;
  const lines = words.flatMap((line) => {
    if (!sheet.centered) return [clipLine(line, quarter, widthOf)];
    const longestWord = greatest(line.split(' ').map(widthOf));
    return setInLines(line, Math.max(own, Math.min(quarter, longestWord)), 4, widthOf);
  });
  const along = greatest(lines.map(widthOf));
  const stacked = lines.length * size * CHART_LINE;
  const [w, h] = chart.labelsUpright ? [stacked, along] : [along, stacked];
  return { series, row, lines, size, bold, w, h };
}

/** The color the chart itself gives a label. */
export function askedColor(chart: ChartSpec, series: number, row: number): string | undefined {
  const own = chart.series[series];
  return own?.points?.[row]?.labelColor ?? own?.labelsColor ?? chart.labelsColor;
}

export interface LabelSpot {
  x: number;
  /** The middle of the block. */
  y: number;
  anchor?: TextLook['anchor'];
  /** The fill the words stand on. */
  under?: string;
  /** The label had to go where its own color does not read, and takes one that does. */
  recolored?: boolean;
  /** What it labels: once it is moved far from there, a line leads back. */
  belongsTo?: Point;
  /** Leaves out the shift the value asks for. */
  unmoved?: boolean;
  fromMiddle?: Point;
}

const isOpaque = (color: string): boolean => color.length === 7;

function inkFor(sheet: Sheet, label: ValueLabel, spot: LabelSpot, card: string | undefined): string {
  const { chart } = sheet;
  const asked = askedColor(chart, label.series, label.row);
  if (asked !== undefined && !(spot.recolored && card === undefined)) return asked;
  const under = card !== undefined && isOpaque(card) ? card : spot.under;
  if (under !== undefined && isOpaque(under)) return inkOnFill(under);
  const own = isRound(chart) ? undefined : chart.series[label.series]?.points?.[label.row]?.color;
  return own !== undefined && standsOut(own, sheet.ground) ? own : sheet.ink;
}

/** What typing over a label changes: the name in its first lines, and the value in the last. */
function addHits({ chart, hits }: Sheet, { series, row, lines }: ValueLabel, { x, y, w, h }: Box): void {
  const mode: ChartLabelMode | undefined = chart.series[series]?.labels ?? chart.labels;
  if (chart.series[series]?.points?.[row]?.label) {
    hits.push({ target: { part: 'label', series, index: row }, text: lines.join('\n'), x, y, w, h });
    return;
  }
  const value = { part: 'value', series, index: row } as const;
  if (!mode?.startsWith('name')) {
    hits.push({ target: value, text: lines.join('\n'), x, y, w, h });
    return;
  }
  const byRow = isRound(chart) || chart.kind === 'scatter';
  const target: ChartLabelHit['target'] = byRow ? { part: 'category', index: row } : { part: 'series', index: series };
  const text = byRow ? (chart.categories[row] ?? '') : chart.series[series]!.name;
  const named = mode === 'name' ? lines.length : Math.max(1, lines.length - 1);
  const share = chart.labelsUpright ? w / lines.length : h / lines.length;
  if (chart.labelsUpright) hits.push({ target, text, x, y, w: named * share, h });
  else hits.push({ target, text, x, y, w, h: named * share });
  if (named === lines.length) return;
  if (chart.labelsUpright) hits.push({ target: value, text: lines.at(-1)!, x: x + named * share, y, w: share, h });
  else hits.push({ target: value, text: lines.at(-1)!, x, y: y + named * share, w, h: share });
}

/** Draws a label at a spot, moved by the value's own shift. */
export function drawValueLabel(sheet: Sheet, label: ValueLabel, spot: LabelSpot): void {
  const { chart, labels } = sheet;
  const { series, row, lines, size, w, h } = label;
  const settings = chart.series[series]!;
  const upright = chart.labelsUpright === true;
  const asked = spot.anchor ?? 'middle';
  const anchor = sheet.centered || upright ? 'middle' : asked;
  const shift = spot.unmoved ? undefined : placedAt(sheet, settings.points?.[row]?.shift);
  const towards = asked === 'start' ? 1 : asked === 'end' ? -1 : 0;
  const x = spot.x + (shift?.x ?? 0) + (anchor === asked ? 0 : (towards * w) / 2);
  const y = spot.y + (shift?.y ?? 0);

  if (settings.leaderColor !== undefined && shift && spot.belongsTo && anchor === 'middle') {
    const [fromX, fromY] = spot.belongsTo;
    const near: Point = [within(fromX, x - w / 2, x + w / 2), within(fromY, y - h / 2, y + h / 2)];
    if (Math.hypot(near[0] - fromX, near[1] - fromY) > size) labels.push(lineMark(spot.belongsTo, near, settings.leaderColor, sheet.hair));
  }

  const left = anchor === 'start' ? x : anchor === 'end' ? x - w : x - w / 2;
  const box: Box = { x: left, y: y - h / 2, w, h };
  const card = settings.points?.[row]?.labelBackColor ?? settings.labelsBackColor ?? chart.labelsBackColor;
  const edge = settings.labelsEdgeColor ?? chart.labelsEdgeColor;
  if (card !== undefined || edge !== undefined) {
    const wide = { ...box, x: box.x - size * 0.2, w: w + size * 0.4 };
    labels.push(rectMark(wide, { fill: card, ...(edge !== undefined && { stroke: edge, width: sheet.hair }) }));
  }

  const color = inkFor(sheet, label, spot, card);
  const look: TextLook = { size, bold: label.bold, color, anchor };
  if (upright) {
    const leading = size * CHART_LINE;
    lines.forEach((line, i) => labels.push(textUpwards(line, [x + (i - (lines.length - 1) / 2) * leading, y], look)));
  } else {
    labels.push(textBlock(lines, x, y, look));
  }
  const reach = Math.max(0, size * 2 - w) / 2;
  addHits(sheet, label, { ...box, x: box.x - reach, w: w + 2 * reach });
  sheet.taken.push(box);
  sheet.valueLabels.push({ series, row, lines, color, fromMiddle: spot.fromMiddle });
}
