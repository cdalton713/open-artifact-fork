/** A radar: a spoke for each row, and each series a closed line around the middle. */

import { CHART_LINE, setInLines } from './labels.ts';
import { markerMark } from './markers.ts';
import { formatChartValue, seriesColor } from './model.ts';
import { plotScales, type Plot } from './plot.ts';
import { greatest, lineMark, nameAttributes, pair, pathMark, pointAttributes, textBlock, within, type Point, type Sheet } from './sheet.ts';
import { axisFormat, drawsLine, drawsMarkers, rowName, valueSpans } from './shown.ts';
import { drawValueLabel, setValueLabel } from './value-labels.ts';
import { dashOf, lineWidth, markerSize } from './strokes.ts';

export function drawRadar(sheet: Sheet): Pick<Plot, 'box' | 'scales'> {
  const { chart, size, placed } = sheet;
  const box = placed ?? sheet.room;
  const scales = plotScales(sheet, valueSpans(chart), true);
  const scale = scales.left;
  const rows = chart.categories.length;
  const turnOf = (row: number): number => (row / rows) * 2 * Math.PI;
  /** Whether the name stands left or right of the web, not above or below it. */
  const beside = (row: number): boolean => Math.abs(Math.sin(turnOf(row))) > 0.2;
  const names = chart.xLabels === false ? [] : chart.categories.map((_, row) => {
    return setInLines(rowName(chart, row, sheet.locale), sheet.width / (beside(row) ? 5 : 2), 3, (line) => sheet.measure(line, size));
  });
  const room = { w: box.w / 2, h: box.h / 2 };
  if (!placed) {
    room.w -= size + greatest(names.flatMap((lines, row) => (beside(row) ? lines.map((line) => sheet.measure(line, size)) : [])));
    room.h -= 2 * size;
  }
  const radius = Math.max(1, Math.min(room.w, room.h));
  const [cx, cy] = [box.x + box.w / 2, box.y + box.h / 2];
  const at = (row: number, distance: number): Point => [cx + distance * Math.sin(turnOf(row)), cy - distance * Math.cos(turnOf(row))];
  const reach = (value: number): number => radius * within(scale.along(value), 0, 1);
  const closed = (points: readonly Point[]): string => `M${points.map(pair).join('L')}Z`;

  if (chart.yGrid !== false) {
    for (const tick of scale.ticks) sheet.behind.push(pathMark(closed(chart.categories.map((_, row) => at(row, reach(tick)))), { stroke: sheet.grid, width: chart.gridWidth ?? sheet.hair }));
  }
  for (let row = 0; row < rows; row++) sheet.behind.push(lineMark([cx, cy], at(row, radius), sheet.axis, chart.axisWidth ?? sheet.hair));
  if (chart.yLabels !== false) {
    const look = { size: chart.ySize ?? size, bold: chart.yBold, color: chart.yColor ?? sheet.quiet, anchor: 'end' } as const;
    for (const tick of scale.ticks) sheet.labels.push(textBlock([formatChartValue(tick, axisFormat(chart, false), sheet.locale)], cx - size * 0.4, cy - reach(tick), look));
  }
  names.forEach((lines, row) => {
    const [sin, cos] = [Math.sin(turnOf(row)), Math.cos(turnOf(row))];
    const [x, y] = at(row, radius + size * 0.5);
    const high = lines.length * size * CHART_LINE;
    const middle = y - (cos * high) / 2;
    const anchor = !beside(row) ? 'middle' : sin > 0 ? 'start' : 'end';
    const wide = greatest(lines.map((line) => sheet.measure(line, size)));
    sheet.labels.push(textBlock(lines, x, middle, { size, color: sheet.quiet, anchor }, nameAttributes('category', row)));
    const from = anchor === 'start' ? x : anchor === 'end' ? x - wide : x - wide / 2;
    sheet.hits.push({ target: { part: 'category', index: row }, text: rowName(chart, row, sheet.locale), x: from, y: middle - high / 2, w: wide, h: high });
  });

  chart.series.forEach((series, i) => {
    if (!sheet.reveals(i)) return;
    const color = seriesColor(chart, i);
    const width = lineWidth(sheet, series);
    const points = series.values.flatMap((value, row) => (value === null || row >= rows || !sheet.reveals(i, row) ? [] : [{ row, spot: at(row, reach(value)), far: reach(value) }]));
    if (points.length > 1 && drawsLine(chart, series)) {
      const d = closed(points.map(({ spot }) => spot));
      const filled = chart.radar === 'filled';
      const paint = filled ? { fill: color, ...(series.edgeColor !== undefined && { stroke: series.edgeColor, width }) } : { stroke: color, width, dash: dashOf(series, width) };
      sheet.marks.push(pathMark(d, paint, pointAttributes(i)));
    }
    if (drawsMarkers(chart, series)) {
      for (const { row, spot } of points) {
        const own = series.points?.[row];
        const edge = own?.edgeColor ?? series.edgeColor;
        const paint = { fill: own?.color ?? series.markerColor ?? color, ...(edge !== undefined && { stroke: edge, width: sheet.hair }) };
        sheet.marks.push(markerMark(series, spot, markerSize(sheet, series) / 2, paint, pointAttributes(i, row)));
      }
    }
    for (const { row, spot, far } of points) {
      const label = setValueLabel(sheet, i, row);
      if (!label) continue;
      const [x, y] = at(row, far + label.h);
      drawValueLabel(sheet, label, { x, y, belongsTo: spot });
    }
  });
  return { box: { x: cx - radius, y: cy - radius, w: 2 * radius, h: 2 * radius }, scales };
}
