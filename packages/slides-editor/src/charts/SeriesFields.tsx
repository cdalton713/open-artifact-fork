/** How one series is drawn among the others. */

import type { ReactNode } from 'react';
import {
  chartDrawsMarkers,
  chartIsRadar,
  chartSeriesKind,
  withSeriesKind,
  withSeriesOnAxis,
  type ChartComboKind,
  type ChartSeriesSpec,
  type ChartSpec,
} from '@openartifactsai/slides-core';
import { Row, SelectInput, SwitchInput } from '../components/properties/kit.tsx';
import { uiText } from '../i18n/locale.ts';
import { canGoRight, drawnAsLine, seriesCombine } from '../lib/chart-edits.ts';
import type { ChartTools } from './chart-tools.ts';

/** Whether a series has any of these settings. */
export const hasSeriesFields = (chart: ChartSpec, index: number): boolean => {
  const series = chart.series[index];
  return series !== undefined && (seriesCombine(chart) || drawnAsLine(chart, series));
};

export function SeriesFields({ tools: { chart, change }, index, disabled }: { tools: ChartTools; index: number; disabled?: boolean }): ReactNode {
  const series = chart.series[index];
  if (!series) return null;

  const toggle = (label: string, checked: boolean, patch: (on: boolean) => Partial<ChartSeriesSpec>): ReactNode => (
    <Row label={label}>
      <SwitchInput
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(on) => change(label, (current) => ({ ...current, series: current.series.map((one, i) => (i === index ? { ...one, ...patch(on) } : one)) }))}
      />
    </Row>
  );

  return (
    <>
      {seriesCombine(chart) ? (
        <>
          <Row label={uiText('Draw as')}>
            <SelectInput<ChartComboKind>
              aria-label={uiText('Draw as')}
              value={chartSeriesKind(chart, series) as ChartComboKind}
              disabled={disabled}
              options={[
                { value: 'column', label: uiText('Bar') },
                { value: 'line', label: uiText('Line') },
                { value: 'area', label: uiText('Area') },
              ]}
              onChange={(kind) => change(uiText('Draw as'), (current) => withSeriesKind(current, index, kind))}
            />
          </Row>
          <Row label={uiText('On right axis')}>
            <SwitchInput
              aria-label={uiText('On right axis')}
              checked={series.axis === 'right'}
              disabled={disabled || !canGoRight(chart, index)}
              onChange={(on) => change(uiText('On right axis'), (current) => withSeriesOnAxis(current, index, on ? 'right' : 'left'))}
            />
          </Row>
        </>
      ) : null}
      {drawnAsLine(chart, series) ? (
        <>
          {toggle(uiText('Markers'), chartDrawsMarkers(chart, series), (markers) => ({ markers }))}
          {chartIsRadar(chart) ? null : toggle(uiText('Smooth'), series.smooth === true, (smooth) => ({ smooth }))}
          {toggle(uiText('Dashed'), series.dashed === true, (dashed) => ({ dashed }))}
        </>
      ) : null}
    </>
  );
}
