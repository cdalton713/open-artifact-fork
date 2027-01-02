/** The marks on the points of a line, a radar or a scatter chart. */

import type { ChartSeriesSpec, ChartSymbolKind } from './model.ts';
import { esc, num, pathMark, type Paint, type Point } from './sheet.ts';

/** Corners of each symbol in radiuses from its middle, x and y in turn. */
const CORNERS: Record<ChartSymbolKind, readonly number[]> = {
  square: [-0.9, -0.9, 0.9, -0.9, 0.9, 0.9, -0.9, 0.9],
  diamond: [0, -1.2, 1.2, 0, 0, 1.2, -1.2, 0],
  triangle: [0, -1.1, 1.1, 0.9, -1.1, 0.9],
  dash: [-1.1, -0.3, 1.1, -0.3, 1.1, 0.3, -1.1, 0.3],
  plus: crossCorners(0),
  x: crossCorners(Math.PI / 4),
  star: Array.from({ length: 10 }, (_, i) => {
    const [reach, angle] = [i % 2 === 0 ? 1.2 : 0.5, (i * Math.PI) / 5];
    return [reach * Math.sin(angle), -reach * Math.cos(angle)];
  }).flat(),
};

/** A cross with arms a third as thick as it is wide, turned by an angle. */
function crossCorners(turn: number): number[] {
  const [long, thin] = [1.1, 0.35];
  const arm = [[-thin, -long], [thin, -long], [thin, -thin]];
  return [0, 1, 2, 3].flatMap((quarter) =>
    arm.flatMap(([x, y]) => {
      const angle = turn + (quarter * Math.PI) / 2;
      return [x! * Math.cos(angle) - y! * Math.sin(angle), x! * Math.sin(angle) + y! * Math.cos(angle)];
    }),
  );
}

export function markerMark(series: ChartSeriesSpec, [x, y]: Point, radius: number, paint: Paint, attributes = ''): string {
  if (series.symbol === undefined) {
    const edge = paint.stroke === undefined ? '' : ` stroke="${esc(paint.stroke)}" stroke-width="${num(paint.width ?? 1)}"`;
    return `<circle ${attributes && `${attributes} `}cx="${num(x)}" cy="${num(y)}" r="${num(radius)}" fill="${esc(paint.fill ?? 'none')}"${edge}/>`;
  }
  const corners = CORNERS[series.symbol];
  const spots = corners.flatMap((across, i) => (i % 2 === 0 ? [`${num(x + across * radius)} ${num(y + corners[i + 1]! * radius)}`] : []));
  return pathMark(`M${spots.join('L')}Z`, paint, attributes);
}
