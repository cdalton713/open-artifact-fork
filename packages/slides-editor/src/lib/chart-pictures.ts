/** A small picture of each chart kind, in the color of the text around it. */

import { renderChartSvg, setChartDisplayKind, type ChartDisplayKind, type ChartSeriesSpec, type ChartSpec } from '@openartifactsai/slides-core';

/** Drawn this many times larger than it shows, where a chart has room for all of its parts. */
const SCALE = 10;
export const CHART_PICTURE = { width: 20, height: 18 } as const;

const paint = (strength: number): string => `color-mix(in srgb, currentColor ${strength}%, transparent)`;
const TONES = ['currentColor', paint(44), paint(69)] as const;

interface Drawing {
  /** The names of the rows, or the places along a scatter chart. */
  rows: readonly string[];
  series: ChartSeriesSpec[];
  look?: Partial<ChartSpec>;
}

const three = ['1', '2', '3'];
const line = { color: TONES[0], width: 1.5 * SCALE } as const;

function drawing(kind: ChartDisplayKind): Drawing {
  switch (kind) {
    case 'pie':
    case 'doughnut':
      return { rows: three, series: [{ name: '', values: [5, 3, 2], points: { 0: { color: TONES[0] }, 1: { color: TONES[1] }, 2: { color: TONES[2] } } }] };
    case 'line':
      return { rows: ['1', '2', '3', '4'], series: [{ name: '', values: [1, 6, 4, 9], ...line }] };
    case 'scatter':
      return {
        rows: ['1', '2', '3', '4', '5'],
        series: [{ name: '', values: [2, 5, 3, 8, 6], color: TONES[0], markerSize: 4 * SCALE }],
        look: { xMin: 0.5, xMax: 5.5, yMin: 1, yMax: 9 },
      };
    case 'bubble':
      return {
        rows: ['1.2', '2.6', '4'],
        series: [
          { name: '', values: [3, 7, 4], color: TONES[0] },
          { name: '', values: [3, 5, 9], sizes: true },
        ],
        look: { xMin: 0, xMax: 5.5, yMin: 0, yMax: 9.5 },
      };
    case 'combo':
      return {
        rows: three,
        series: [
          { name: '', values: [5, 8, 6], color: TONES[1] },
          { name: '', values: [3, 5, 9], kind: 'line', ...line },
        ],
      };
    case 'radar':
      return { rows: ['1', '2', '3', '4', '5'], series: [{ name: '', values: [8, 6, 9, 5, 7], ...line }] };
    case 'waterfall':
      return { rows: ['1', '2', '3', '4'], series: [{ name: '', values: [4, 3, -2, 4], color: TONES[0] }] };
    case 'funnel':
      return { rows: three, series: [{ name: '', values: [9, 6, 3], color: TONES[0] }] };
    default:
      return {
        rows: three,
        series: [
          { name: '', values: [5, 8, 6], color: TONES[0] },
          { name: '', values: [3, 4, 9], color: TONES[1] },
        ],
      };
  }
}

const drawn = new Map<ChartDisplayKind, string>();

/** The picture of `kind` as SVG markup that fills its box. */
export function chartPicture(kind: ChartDisplayKind): string {
  const known = drawn.get(kind);
  if (known !== undefined) return known;
  const { rows, series, look } = drawing(kind);
  const plain = setChartDisplayKind({ kind: 'column', categories: [...rows], series }, kind);
  const chart: ChartSpec = {
    ...plain,
    // The kind of single series, and the column of bubble sizes, do not outlast a change of kind.
    series,
    legend: 'none',
    labels: 'none',
    xLabels: false,
    yLabels: false,
    yGrid: false,
    axisColor: 'transparent',
    plot: '0 0 1 1',
    gap: 50,
    hole: 55,
    ...look,
  };
  const { svg } = renderChartSvg(chart, { width: CHART_PICTURE.width * SCALE, height: CHART_PICTURE.height * SCALE, fontSize: 1, ground: 'transparent' });
  drawn.set(kind, svg);
  return svg;
}
