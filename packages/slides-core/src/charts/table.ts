/** The data table under a chart: a row for each series, its values below their places in the plot. */

import { clipLine } from './labels.ts';
import { formatChartValue, seriesColor } from './model.ts';
import { greatest, lineMark, nameAttributes, rectMark, textBlock, type Sheet } from './sheet.ts';
import { valueFormat } from './shown.ts';

export interface TableRoom {
  /** Height of a row, and the width of the names in front of the plot. */
  row: number;
  names: number;
}

export function tableRoom({ chart, size, width, height, measure }: Sheet): TableRoom {
  const widest = greatest(chart.series.map((series) => measure(series.name, size)));
  return { row: Math.min(size * 1.5, height / 2 / chart.series.length), names: Math.min(width / 4, widest + size * 1.6) };
}

/** Draws the table below `top`, its columns under the slots of a plot from `left` to `right`. */
export function drawTable(sheet: Sheet, { row: high, names }: TableRoom, { left, right, top }: { left: number; right: number; top: number }): void {
  const { chart, size, measure, behind, labels, hits } = sheet;
  const rows = Math.max(1, chart.categories.length);
  const column = (right - left) / rows;
  const from = left - names;
  const bottom = top + chart.series.length * high;
  const color = sheet.quiet;
  const written = chart.series.map((series) =>
    chart.categories.map((_, row) => formatChartValue(series.values[row] ?? null, valueFormat(chart, series), sheet.locale)),
  );
  const widest = greatest(written.flat().map((words) => measure(words, size)));
  const nameSize = high / 1.5;
  const valueSize = size * Math.min(high / size / 1.5, (0.9 * column) / Math.max(1, widest));

  for (let i = 0; i <= chart.series.length; i++) behind.push(lineMark([from, top + i * high], [right, top + i * high], sheet.grid, sheet.hair));
  for (let i = 0; i <= rows; i++) behind.push(lineMark([left + i * column, top], [left + i * column, bottom], sheet.grid, sheet.hair));
  chart.series.forEach((series, i) => {
    const y = top + i * high;
    const middle = y + high / 2;
    const swatch = nameSize * 0.6;
    labels.push(rectMark({ x: from + size * 0.3, y: middle - swatch / 2, w: swatch, h: swatch }, { fill: seriesColor(chart, i) }));
    const name = clipLine(series.name, names - size * 1.4, (line) => measure(line, nameSize));
    labels.push(textBlock([name], from + size * 1.2, middle, { size: nameSize, color }, nameAttributes('series', i)));
    hits.push({ target: { part: 'series', index: i }, text: series.name, x: from, y, w: names, h: high });
    written[i]!.forEach((words, row) => {
      if (words === '') return;
      const x = left + ((chart.xReverse ? rows - 1 - row : row) + 0.5) * column;
      labels.push(textBlock([words], x, middle, { size: valueSize, color, anchor: 'middle' }));
      hits.push({ target: { part: 'value', series: i, index: row }, text: words, x: x - column / 2, y, w: column, h: high });
    });
  });
}
