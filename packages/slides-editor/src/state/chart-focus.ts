/**
 * The part of the selected chart that is selected on the canvas, and what the
 * chart's controls were asked to open. All of it ends with the selection.
 */

import { create } from 'zustand';
import { pathKey, samePath, type ChartSpec, type NodePath } from '@openartifactsai/slides-core';
import type { ChartPart } from '../lib/chart-parts.ts';
import { useView } from './view.ts';

interface ChartFocus {
  /** Rows and series are those of the chart it was picked in: after a change of either it may be another part. */
  picked: { part: ChartPart; rows: number; series: number } | null;
  /** The data table takes the focus as soon as it shows. */
  dataAsked: boolean;
  /** The title is typed on the canvas as soon as it is drawn. */
  titleAsked: boolean;
  /** The title that was last hidden, to show it again. */
  hiddenTitle: string | null;
}

const NOTHING: ChartFocus = { picked: null, dataAsked: false, titleAsked: false, hiddenTitle: null };

export const useChartFocus = create<ChartFocus>()(() => NOTHING);

export function pickPart(chart: ChartSpec, part: ChartPart | null): void {
  useChartFocus.setState({ picked: part && { part, rows: chart.categories.length, series: chart.series.length } });
}

function pickedIn({ picked }: ChartFocus, chart: ChartSpec): ChartPart | null {
  return picked && picked.rows === chart.categories.length && picked.series === chart.series.length ? picked.part : null;
}

/** The selected part of `chart`, the one selected on the stage. */
export const usePickedPart = (chart: ChartSpec): ChartPart | null => useChartFocus((focus) => pickedIn(focus, chart));
export const pickedPart = (chart: ChartSpec): ChartPart | null => pickedIn(useChartFocus.getState(), chart);

/** Whether the element is all that is selected on the stage. */
export function selectedAlone(slideId: string | null, path: NodePath): boolean {
  const { current, selection } = useView.getState();
  return isAlone(slideId, path, current, selection);
}
export const useSelectedAlone = (slideId: string | null, path: NodePath): boolean =>
  useView(({ current, selection }) => isAlone(slideId, path, current, selection));

function isAlone(slideId: string | null, path: NodePath, current: string | null, selection: readonly NodePath[]): boolean {
  return slideId !== null && slideId === current && selection.length === 1 && samePath(selection[0]!, path);
}

const place = ({ current, selection, mode, textEdit, presenting }: ReturnType<typeof useView.getState>): string =>
  JSON.stringify([current, selection.map(pathKey), mode, textEdit && pathKey(textEdit.path), presenting !== null]);

useView.subscribe((now, before) => {
  if (useChartFocus.getState() !== NOTHING && place(now) !== place(before)) useChartFocus.setState(NOTHING, true);
});
