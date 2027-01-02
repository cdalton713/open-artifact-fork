/** Pies and doughnuts: how large the circle gets beside its labels, its slices, and where each label goes. */

import { standsOut } from './look.ts';
import { DEFAULT_CHART_HOLE } from './model.ts';
import { greatest, num, pair, pathMark, placedAt, pointAttributes, sum, type Box, type Point, type Sheet } from './sheet.ts';
import { drawnSeries, labelPlace, pointColor } from './shown.ts';
import { askedColor, drawValueLabel, setValueLabel, type LabelSpot, type ValueLabel } from './value-labels.ts';

const TURN = 2 * Math.PI;
/** Smallest circle, as a share of the largest there is room for, that labels beside it may lead to. */
const LEAST_SHARE = 0.4;

/** Angles run clockwise from the top. */
interface Slice {
  series: number;
  row: number;
  from: number;
  to: number;
  middle: number;
  /** How far it is pulled out, in radiuses. */
  pull: number;
}

function slicesOf(sheet: Sheet): Slice[] {
  const { chart } = sheet;
  return drawnSeries(chart).flatMap((series) => {
    const { values, points } = chart.series[series]!;
    const whole = sum(values.map((value) => Math.abs(value ?? 0)));
    let from = ((chart.angle ?? 0) / 360) * TURN;
    return values.flatMap((value, row): Slice[] => {
      if (!value) return [];
      const to = from + (Math.abs(value) / whole) * TURN;
      const slice = { series, row, from, to, middle: (from + to) / 2, pull: chart.kind === 'pie' ? (points?.[row]?.pull ?? 0) / 100 : 0 };
      from = to;
      return [slice];
    });
  });
}

/** A circle seen from an angle: how flat it looks, and how thick, both in radiuses. */
interface Disc {
  flat: number;
  thick: number;
}

/** How far from the centre a label may be, along the middle of its slice, and still lie in the circle. */
function farthestInside(label: ValueLabel, middle: number, radius: number, disc: Disc, spare: number): number {
  const [halfW, halfH] = [label.w / 2, label.h / 2 / disc.flat];
  const towards = Math.abs(Math.sin(middle)) * halfW + Math.abs(Math.cos(middle)) * halfH;
  const rest = Math.max(0, radius - spare) ** 2 - halfW ** 2 - halfH ** 2 + towards ** 2;
  return rest < 0 ? -1 : Math.sqrt(rest) - towards;
}

/** Whether a label lies between the edges of its slice at a distance from the centre. */
function liesInSlice(label: ValueLabel, { from, to, middle }: Slice, distance: number, disc: Disc): boolean {
  if (distance < 0) return false;
  const [sin, cos] = [Math.sin(middle), Math.cos(middle)];
  return [-1, 1].every((right) =>
    [-1, 1].every((down) => {
      const x = distance * sin + (right * label.w) / 2;
      const y = -distance * cos + (down * label.h) / 2 / disc.flat;
      const [ahead, aside] = [x * sin - y * cos, x * cos + y * sin];
      return Math.abs(Math.atan2(aside, ahead)) <= (to - from) / 2;
    }),
  );
}

export function drawRound(sheet: Sheet): Box {
  const { chart, size, centered, placed } = sheet;
  const box: Box = placed ? { ...placed } : { ...sheet.room };
  if (centered && !placed) Object.assign(box, { x: box.x + size * 0.75, y: box.y + size * 0.75, w: box.w - size * 1.5, h: box.h - size * 1.5 });
  box.w = Math.max(1, box.w);
  box.h = Math.max(1, box.h);
  const tilt = chart.kind === 'pie' && chart.tilt !== undefined ? (chart.tilt / 180) * Math.PI : undefined;
  const disc: Disc = tilt === undefined ? { flat: 1, thick: 0 } : { flat: Math.sin(tilt), thick: Math.cos(tilt) / 5 };
  const slices = slicesOf(sheet);
  const pulled = 1 + greatest(slices.map(({ pull }) => pull));
  const tallness = disc.flat + disc.thick / 2;
  const roomiest = Math.min(box.w / 2, box.h / 2 / tallness);
  const middleX = box.x + box.w / 2;

  const setInside = ({ series, row }: Slice, radius: number): ValueLabel | undefined => setValueLabel(sheet, series, row, 0.8 * radius);
  const setOutside = ({ series, row, middle }: Slice, radius: number): ValueLabel | undefined => {
    const sin = Math.sin(middle);
    const beside = !placed ? box.w / 2 : sin < 0 ? middleX : sheet.width - middleX;
    return setValueLabel(sheet, series, row, Math.min(sheet.width / 4, beside - radius * Math.abs(sin) - size * 0.5));
  };
  const fits = (slice: Slice, label: ValueLabel, radius: number, limit = radius): boolean =>
    liesInSlice(label, slice, Math.min(limit, farthestInside(label, slice.middle, radius, disc, size * 0.4)), disc);
  const goesOutside = (slice: Slice, radius: number): boolean => {
    const place = labelPlace(chart, chart.series[slice.series], slice.row);
    if (place !== 'fit') return place === 'outside';
    const asked = askedColor(chart, slice.series, slice.row);
    const label = setInside(slice, radius);
    return label !== undefined && (asked === undefined || standsOut(asked, sheet.ground)) && !fits(slice, label, radius);
  };
  const isShifted = ({ series, row }: Slice): boolean => chart.series[series]!.points?.[row]?.shift !== undefined;

  /** The largest outer radius that leaves room for the labels a circle of `radius` has beside it. */
  const besideLabels = (radius: number): number =>
    slices.reduce((least, slice) => {
      if (placed || isShifted(slice) || !goesOutside(slice, radius / pulled)) return least;
      const label = setOutside(slice, radius);
      if (!label) return least;
      const [sin, cos] = [Math.abs(Math.sin(slice.middle)), Math.abs(Math.cos(slice.middle))];
      const [aside, above] = centered ? [sin, cos] : [1, 1];
      const across = (box.w / 2 - label.w - size * 0.5) / aside;
      const upwards = (box.h / 2 - (label.h * (1 + above)) / 2 - size * 0.3) / (above * disc.flat + disc.thick / 2);
      return Math.min(least, across, upwards);
    }, roomiest);
  let outer = besideLabels(roomiest);
  if (centered) {
    const tries = Array.from({ length: 24 }, (_, i) => roomiest * (1 - i / 40));
    outer = tries.find((radius) => besideLabels(radius) >= radius - 0.01) ?? LEAST_SHARE * roomiest;
  }
  const moved = slices.filter((slice) => !placed && isShifted(slice) && labelPlace(chart, chart.series[slice.series]) === 'outside');
  const kept = greatest(moved.map(({ series, row }) => Math.min(box.h / 8, setValueLabel(sheet, series, row)?.h ?? 0) + size * 0.3));
  outer = Math.max(1, Math.min(outer, (box.h / 2 - kept) / tallness));

  const radius = outer / pulled;
  const thick = disc.thick * radius;
  const center: Point = [middleX, box.y + (box.h - thick) / 2];
  const rings = chart.kind === 'doughnut' ? Math.max(1, drawnSeries(chart).length) : 1;
  const hole = chart.kind === 'doughnut' ? (radius * (chart.hole ?? DEFAULT_CHART_HOLE)) / 100 : 0;
  const ring = (radius - hole) / rings;

  const at = (slice: Slice, angle: number, distance: number, down = 0): Point => {
    const out = slice.pull * radius;
    const [x, y] = [out * Math.sin(slice.middle) + distance * Math.sin(angle), out * Math.cos(slice.middle) + distance * Math.cos(angle)];
    return [center[0] + x, center[1] - y * disc.flat + down];
  };
  /** An arc in two halves, so that a whole circle has two different ends. */
  const arc = (slice: Slice, from: number, to: number, distance: number, down = 0): string => {
    const command = `A${num(distance)} ${num(distance * disc.flat)} 0 0 ${to > from ? 1 : 0} `;
    return command + pair(at(slice, (from + to) / 2, distance, down)) + command + pair(at(slice, to, distance, down));
  };

  const shown = slices.filter(({ series, row }) => sheet.reveals(series, row));
  if (thick > 0) drawSides();
  for (const slice of shown) {
    const { series, row, from, to } = slice;
    const inner = hole + series * ring;
    const start = inner + ring;
    let d = `M${pair(at(slice, from, start))}${arc(slice, from, to, start)}`;
    d += inner > 0 ? `L${pair(at(slice, to, inner))}${arc(slice, to, from, inner)}Z` : `L${pair(at(slice, from, 0))}Z`;
    const own = chart.series[series]!;
    const edge = own.points?.[row]?.edgeColor ?? own.edgeColor;
    const line = edge !== undefined ? { stroke: edge, width: own.width ?? sheet.hair } : chart.edges === false ? {} : { stroke: sheet.ground, width: size / 12 };
    sheet.marks.push(pathMark(d, { fill: pointColor(chart, series, row), ...line }, pointAttributes(series, row)));
  }
  for (const slice of shown) drawLabel(slice);
  return { x: center[0] - outer, y: center[1] - outer * disc.flat, w: 2 * outer, h: outer * (2 * disc.flat + disc.thick) };

  /** The rim a tilted pie shows in front, and the cuts beside a slice that is pulled out. */
  function drawSides(): void {
    const backToFront = [...shown].sort((a, b) => Math.cos(b.middle) - Math.cos(a.middle));
    for (const slice of backToFront) {
      const faces: string[] = [];
      if (pulled > 1) {
        for (const angle of [slice.from, slice.to]) {
          const [tip, rim] = [at(slice, angle, 0), at(slice, angle, radius)];
          faces.push(`M${pair(tip)}L${pair(rim)}v${num(thick)}L${pair([tip[0], tip[1] + thick])}Z`);
        }
      }
      for (const round of [0, 1, 2]) {
        const from = Math.max(slice.from, round * TURN + TURN / 4);
        const to = Math.min(slice.to, round * TURN + (TURN * 3) / 4);
        if (to > from) faces.push(`M${pair(at(slice, from, radius))}${arc(slice, from, to, radius)}v${num(thick)}${arc(slice, to, from, radius, thick)}Z`);
      }
      const attributes = pointAttributes(slice.series, slice.row);
      const d = faces.join('');
      if (d !== '') sheet.marks.push(pathMark(d, { fill: pointColor(chart, slice.series, slice.row) }, attributes), pathMark(d, { fill: '#00000040' }, attributes));
    }
  }

  function drawLabel(slice: Slice): void {
    const { series, row, middle, from, to } = slice;
    const color = pointColor(chart, series, row);
    const [sin, cos] = [Math.sin(middle), Math.cos(middle)];
    const rim = at(slice, middle, radius, cos < 0 ? thick : 0);
    if (goesOutside(slice, radius)) {
      const label = setOutside(slice, outer);
      if (!label) return;
      const [x, y] = at(slice, middle, radius + size * 0.4, cos < 0 ? thick : 0);
      drawValueLabel(sheet, label, { x, y: y - (cos * label.h) / 2, anchor: Math.abs(sin) < 0.2 ? 'middle' : sin > 0 ? 'start' : 'end', belongsTo: rim });
      return;
    }
    const label = setInside(slice, radius);
    if (!label) return;
    const place = labelPlace(chart, chart.series[series], row);
    let distance = hole + series * ring + ring * (chart.kind === 'doughnut' || (centered && place !== 'inside') ? 0.5 : place === 'inside' ? 0.78 : 0.62);
    if (chart.kind === 'pie' && (place === 'fit' || (centered && place === 'inside'))) {
      const closer = place === 'fit' && fits(slice, label, radius, 0.65 * radius) ? 0.65 * radius : radius;
      distance = Math.min(closer, Math.max(radius / 2, farthestInside(label, middle, radius, disc, size * 0.4)));
    }
    const [x, y] = at(slice, middle, distance);
    const spot: LabelSpot = { x, y, under: color, belongsTo: rim };
    const shift = placedAt(sheet, chart.series[series]!.points?.[row]?.shift);
    if (shift) {
      const [aside, below] = [x + shift.x - center[0], (y + shift.y - center[1]) / disc.flat];
      const beyond = Math.hypot(aside, below) > radius;
      const angle = Math.abs(Math.atan2(Math.sin(Math.atan2(aside, -below) - middle), Math.cos(Math.atan2(aside, -below) - middle)));
      if (beyond) spot.under = undefined;
      else if (chart.kind === 'pie' && angle > (to - from) / 2 && fits(slice, label, radius)) {
        const asked = askedColor(chart, series, row);
        spot.unmoved = true;
        spot.recolored = asked !== undefined && !standsOut(asked, color);
      }
    }
    drawValueLabel(sheet, label, spot);
  }
}
