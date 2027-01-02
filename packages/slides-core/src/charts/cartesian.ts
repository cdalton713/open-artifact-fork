/** Charts with axes: the plot, and on it areas, bars and lines from the back to the front. */

import { drawBars, isBar } from './bars.ts';
import { drawEndNames, drawLine, drawTrend } from './lines.ts';
import { CHART_LINE } from './labels.ts';
import { layPlot, type Plot } from './plot.ts';
import { greatest, textBlock, within, type Sheet } from './sheet.ts';
import { drawnSeries, hasTotals, isStacked, labelPlace, legendPlace, onRight, seriesKind, totalWords, valueSpans, type Span } from './shown.ts';
import { chartLabelLook, setValueLabel } from './value-labels.ts';

type Spans = readonly (readonly (Span | null)[])[];

/** The top of each stack: the sum of its values above zero. */
function stackTops(sheet: Sheet, spans: Spans): number[] {
  const { chart } = sheet;
  const stacked = drawnSeries(chart).filter((i) => isStacked(chart, chart.series[i]!));
  return chart.categories.map((_, row) => greatest(stacked.map((i) => spans[i]![row]?.to ?? 0)));
}

/** How far past the plot the labels at the ends of its bars and lines reach. */
function reachOutside(sheet: Sheet, spans: Spans, plot: Plot, beside: number): { before: number; past: number } {
  const { chart, size, centered } = sheet;
  const { lying, scales, box } = plot;
  const length = lying ? box.w : box.h;
  const spare = size * 0.4;
  let before = 0;
  let past = 0;
  for (const i of drawnSeries(chart)) {
    const series = chart.series[i]!;
    const right = onRight(chart, series);
    if (plot.isReversed(right)) continue;
    const scale = (right && scales.right) || scales.left;
    spans[i]!.forEach((span, row) => {
      const label = span && labelPlace(chart, series, row) === 'outside' ? setValueLabel(sheet, i, row) : undefined;
      if (!span || !label) return;
      const extent = (lying ? label.w : label.h) + spare;
      const share = within(scale.along(span.to), 0, 1);
      const falls = span.to < (isBar(chart, series) ? span.from : 0);
      if (share > 0.5 && !falls) past = Math.max(past, (extent - beside - length * (1 - share)) / share);
      if (falls && isBar(chart, series) && !centered) before = Math.max(before, extent - length * share);
    });
  }
  if (hasTotals(chart)) {
    const look = chartLabelLook(sheet);
    stackTops(sheet, spans).forEach((top, row) => {
      const extent = lying !== (chart.labelsUpright === true) ? sheet.measure(totalWords(chart, row, sheet.locale), look.size, look.bold) : look.size * CHART_LINE;
      past = Math.max(past, extent + spare - length * (1 - within(scales.left.along(top), 0, 1)));
    });
  }
  return { before, past };
}

function drawTotals(sheet: Sheet, spans: Spans, plot: Plot): void {
  const { chart, size } = sheet;
  const look = { size: chartLabelLook(sheet).size, bold: true, color: sheet.ink };
  const last = chart.series.length - 1;
  stackTops(sheet, spans).forEach((top, row) => {
    if (!sheet.reveals(last, row)) return;
    const [end, middle] = [plot.valueAt(top), plot.rowAt(row)];
    const words = [totalWords(chart, row, sheet.locale)];
    sheet.labels.push(plot.lying ? textBlock(words, end + size * 0.35, middle, { ...look, anchor: 'start' }) : textBlock(words, middle, end - size * 0.75, { ...look, anchor: 'middle' }));
  });
}

/** A chart without a value yet shows where its columns will stand. */
function drawEmpty(sheet: Sheet, plot: Plot): void {
  const { box, lying, slot } = plot;
  const faint = `fill="${sheet.ink}" fill-opacity="0.07"`;
  sheet.chart.categories.forEach((_, row) => {
    const start = plot.rowAt(row) - slot * 0.3;
    const [x, y, w, h] = lying ? [box.x, start, box.w / 2, slot * 0.6] : [start, box.y + box.h / 2, slot * 0.6, box.h / 2];
    sheet.behind.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" ${faint}/>`);
  });
}

export function drawCartesian(sheet: Sheet): Plot {
  const { chart } = sheet;
  const spans = valueSpans(chart);
  const { plot, draw } = layPlot(sheet, spans, (first, beside) => reachOutside(sheet, spans, first, beside));
  draw();
  const drawn = drawnSeries(chart);
  const kinds = drawn.map((i) => ({ i, kind: seriesKind(chart, chart.series[i]!) }));
  for (const { i, kind } of kinds) if (kind === 'area') drawLine(sheet, plot, spans, i, []);
  const bars = drawBars(sheet, plot, spans);
  for (const { i, kind } of kinds) if (kind === 'line' || kind === 'scatter') drawLine(sheet, plot, spans, i, bars);
  for (const i of drawn) drawTrend(sheet, plot, spans, i);
  if (hasTotals(chart)) drawTotals(sheet, spans, plot);
  if (legendPlace(chart) === 'end') drawEndNames(sheet, plot, spans);
  const isEmpty = chart.kind !== 'scatter' && !spans.some((series, i) => !onRight(chart, chart.series[i]!) && series.some((span) => span !== null));
  if (isEmpty) drawEmpty(sheet, plot);
  return plot;
}
