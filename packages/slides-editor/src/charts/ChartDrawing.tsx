/** Draws a chart into the room its padding leaves. */

import { useMemo, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { renderChartSvg, type ChartLook, type ChartSpec, type RenderedChart } from '@openartifactsai/slides-core';
import { chartTextWidth, useFontLoads } from './text-width.ts';

export interface ChartDrawingProps {
  chart: ChartSpec;
  look: ChartLook;
  family?: string;
  padding?: string;
  /** Size of the room, slide px. */
  width: number;
  height: number;
  locale?: string;
  room: RefObject<HTMLDivElement | null>;
}

export interface DrawnChart extends RenderedChart {
  /** The same object while the drawing is the same: React puts new marks in for a new one, and a mark replaced mid-click gets no double-click. */
  markup: { __html: string };
}

export function useDrawnChart({ chart, look, family, width, height, locale }: ChartDrawingProps): DrawnChart {
  const fontLoads = useFontLoads();
  const drawn = useMemo(
    () => renderChartSvg(chart, { width, height, fontFamily: family, fontSize: look.size, ink: look.ink, bold: look.bold, ground: look.ground, measure: chartTextWidth(family), locale }),
    [chart, look, family, width, height, locale, fontLoads],
  );
  const markup = useMemo(() => ({ __html: drawn.svg }), [drawn.svg]);
  return { ...drawn, markup };
}

export const roomStyle = (padding: string | undefined): CSSProperties => ({ position: 'absolute', inset: padding ?? 0 });

export function ChartDrawing(props: ChartDrawingProps): ReactNode {
  const { markup } = useDrawnChart(props);
  return <div ref={props.room} style={roomStyle(props.padding)} dangerouslySetInnerHTML={markup} />;
}
