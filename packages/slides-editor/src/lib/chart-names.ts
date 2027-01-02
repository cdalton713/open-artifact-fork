/** The names of the chart types, as the type picker and an object's spoken name show them. */

import type { ChartDisplayKind } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';

/** Every chart type with its name, in the order the type picker lists them. */
export function chartKindOptions(): { value: ChartDisplayKind; label: string }[] {
  return [
    { value: 'column', label: uiText('Bar chart') },
    { value: 'stacked-column', label: uiText('Stacked bar chart') },
    { value: 'bar', label: uiText('Horizontal bar chart') },
    { value: 'stacked-bar', label: uiText('Stacked horizontal bar chart') },
    { value: 'combo', label: uiText('Bar and line chart') },
    { value: 'line', label: uiText('Line chart') },
    { value: 'area', label: uiText('Area chart') },
    { value: 'pie', label: uiText('Pie chart') },
    { value: 'doughnut', label: uiText('Doughnut chart') },
    { value: 'scatter', label: uiText('Scatter chart') },
    { value: 'radar', label: uiText('Radar chart') },
    { value: 'waterfall', label: uiText('Waterfall chart') },
    { value: 'funnel', label: uiText('Funnel chart') },
    { value: 'bubble', label: uiText('Bubble chart') },
  ];
}

/** The name of one chart type. */
export function chartKindName(kind: ChartDisplayKind): string {
  return chartKindOptions().find((option) => option.value === kind)?.label ?? uiText('Chart');
}
