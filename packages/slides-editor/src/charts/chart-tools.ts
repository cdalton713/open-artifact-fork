/** What the panel and the toolbar need to change the selected chart. */

import { useMemo } from 'react';
import type { ChartLook, ChartNode, ChartSpec, NodePath, Slide } from '@openartifactsai/slides-core';
import { useColorGroups, type ColorGroup } from '../components/properties/ColorField.tsx';
import { chartPaints, type ChartPaints } from '../lib/chart-colors.ts';
import { chartLookAt } from '../lib/chart-look.ts';
import type { ChartPart } from '../lib/chart-parts.ts';
import { canWorkOnChart, changeChart } from '../services/charts.ts';
import { usePickedPart } from '../state/chart-focus.ts';

export interface ChartTools {
  chart: ChartSpec;
  path: NodePath;
  /** The slide's language, for its numbers and days. */
  locale: string;
  /** The part selected on the canvas. */
  picked: ChartPart | null;
  look: ChartLook;
  paints: ChartPaints;
  groups: ColorGroup[];
  change: (label: string, edit: (chart: ChartSpec) => ChartSpec, coalesce?: string) => void;
}

export function useChartTools(slide: Slide, path: NodePath, { chart }: ChartNode): ChartTools {
  const groups = useColorGroups();
  const swatches = useMemo(() => groups.flatMap(({ choices }) => choices.map(({ value }) => value)), [groups]);
  const look = useMemo(() => chartLookAt(slide, path), [slide, path]);
  const paints = useMemo(() => chartPaints(swatches, look), [swatches, look]);
  return {
    chart,
    path,
    locale: slide.lang ?? 'en-US',
    picked: usePickedPart(chart),
    look,
    paints,
    groups,
    change: (label, edit, coalesce) => {
      if (canWorkOnChart(path)) changeChart(path, label, edit, coalesce);
    },
  };
}
