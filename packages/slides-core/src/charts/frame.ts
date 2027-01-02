/** What a plot stands in: its ground, the grid, the lines of its axes and the marks on them. */

import type { Plot } from './plot.ts';
import { RISE } from './bars.ts';
import { lineMark, num, pair, pathMark, rectMark, type Point, type Sheet } from './sheet.ts';
import type { AxisScale } from './scale.ts';

/** Values between the ticks that get a finer line: `parts` steps in each, or the digits of a decade. */
function betweenTicks({ ticks, log }: AxisScale, parts: number): number[] {
  return ticks.slice(1).flatMap((tick, i) => {
    const before = ticks[i]!;
    const steps = log ? (tick / before < 11 ? 9 : 1) : parts;
    return Array.from({ length: Math.max(0, steps - 1) }, (_, k) => before + ((tick - before) * (k + 1)) / steps);
  });
}

/** Steps of 2 are halved twice, others split in five. */
const partsOf = ({ ticks }: AxisScale): number => (((ticks[1] ?? 1) - (ticks[0] ?? 0)).toExponential(1).startsWith('2.0') ? 4 : 5);

/** Length of a tick mark, in font sizes. */
export const TICK_MARK = 0.3;

/** `cuts`: where the grid across the names and the marks between them go, in px. */
export function drawFrame(sheet: Sheet, plot: Plot, cuts: readonly number[]): void {
  const { chart, behind, hair, size } = sheet;
  const { box, lying, scales, line, far, depth } = plot;
  const gridWidth = chart.gridWidth ?? hair;
  const axisWidth = chart.axisWidth ?? hair;
  const right = box.x + box.w;
  const bottom = box.y + box.h;
  if (chart.plotColor !== undefined || chart.plotEdgeColor !== undefined) {
    behind.push(rectMark(box, { fill: chart.plotColor, ...(chart.plotEdgeColor !== undefined && { stroke: chart.plotEdgeColor, width: hair }) }));
  }
  /** A point from how far along the names' direction, and how far along the values'. */
  const at = (along: number, value: number): Point => (lying ? [value, along] : [along, value]);
  const [start, end] = lying ? [box.y, bottom] : [box.x, right];
  const [low, high] = lying ? [box.x, right] : [bottom, box.y];
  const level = (value: number, color: string, width: number): void => void behind.push(lineMark(at(start, value), at(end, value), color, width));
  const upright = (along: number, color: string, width: number): void => void behind.push(lineMark(at(along, low), at(along, high), color, width));

  if (chart.minorGridColor !== undefined) {
    const parts = Math.round(chart.minorSteps ?? partsOf(scales.left));
    for (const value of betweenTicks(scales.left, parts)) level(plot.valueAt(value), chart.minorGridColor, hair);
  }
  if (chart.xMinorGridColor !== undefined) {
    const finer = scales.across ? betweenTicks(scales.across, partsOf(scales.across)).map(plot.acrossAt) : chart.categories.map((_, row) => plot.rowAt(row));
    for (const along of finer) upright(along, chart.xMinorGridColor, hair);
  }
  if (chart.yGrid !== false && depth === 0) for (const tick of scales.left.ticks) level(plot.valueAt(tick), sheet.grid, gridWidth);
  // Behind tilted bars the grid stands as far back as they reach.
  if (chart.yGrid !== false && depth > 0) {
    for (const tick of scales.left.ticks) {
      const from = plot.valueAt(tick);
      const [x, y] = lying ? [from, bottom] : [box.x, from];
      behind.push(pathMark(`M${pair([x, y])}l${pair([depth, -depth * RISE])}${lying ? `v${num(-box.h)}` : `h${num(box.w)}`}`, { stroke: sheet.grid, width: gridWidth }));
    }
    behind.push(lineMark([right, bottom], [right + depth, bottom - depth * RISE], sheet.grid, gridWidth));
  }
  if (chart.y2Grid && scales.right) for (const tick of scales.right.ticks) level(plot.valueAt(tick, true), sheet.grid, gridWidth);
  if (chart.xGrid) for (const along of cuts) upright(along, sheet.grid, gridWidth);

  const mark = chart.ticks ? size * TICK_MARK : 0;
  const valueLine = chart.yLineColor ?? sheet.axis;
  const numbersFar = chart.ySide === 'far' && !scales.right;
  if (chart.yLine) {
    const along = lying === numbersFar ? start : end;
    upright(along, valueLine, axisWidth);
    const tip = along + (along === start ? -mark : mark);
    for (const tick of mark > 0 ? scales.left.ticks : []) behind.push(lineMark(at(along, plot.valueAt(tick)), at(tip, plot.valueAt(tick)), valueLine, axisWidth));
  }
  if (chart.y2Line && scales.right) {
    upright(end, valueLine, axisWidth);
    for (const tick of mark > 0 ? scales.right.ticks : []) behind.push(lineMark([end, plot.valueAt(tick, true)], [end + mark, plot.valueAt(tick, true)], valueLine, axisWidth));
  }
  for (const along of mark > 0 ? cuts : []) behind.push(lineMark(at(along, line), at(along, line + (lying === far ? mark : -mark)), sheet.axis, axisWidth));
  behind.push(lineMark(at(start, plot.zero), at(end, plot.zero), sheet.axis, axisWidth));
}
