/** One axis of a chart: its title, its numbers and where they start and end. */

import type { ReactNode } from 'react';
import { chartIsFunnel, chartIsRadar, type ChartSpec } from '@openartifactsai/slides-core';
import { CommitInput, NumberInput, Row, Section, SelectInput, SwitchInput } from '../components/properties/kit.tsx';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { axisFactor, numberFormats, rightSampleNumber, type ChartAxisName } from '../lib/chart-edits.ts';
import type { ChartTools } from './chart-tools.ts';

const FIELDS = {
  x: { title: 'xTitle', labels: 'xLabels', min: 'xMin', max: 'xMax' },
  y: { title: 'yTitle', labels: 'yLabels', min: 'yMin', max: 'yMax' },
  y2: { title: 'y2Title', labels: 'y2Labels', min: 'y2Min', max: 'y2Max' },
} as const satisfies Record<ChartAxisName, Record<string, keyof ChartSpec>>;

/** The number format of a chart or an axis, each choice written out with a number of the chart. */
export function FormatRow({ value, sample, disabled, onChange }: { value: string | undefined; sample: number; disabled?: boolean; onChange: (format: string | undefined) => void }): ReactNode {
  return (
    <Row label={uiText('Format')}>
      <SelectInput
        aria-label={uiText('Format')}
        value={value ?? ''}
        disabled={disabled}
        options={[{ value: '', label: uiText('Auto') }, ...numberFormats(value, sample)]}
        onChange={(next) => onChange(next || undefined)}
      />
    </Row>
  );
}

export function AxisSection({ tools: { chart, change }, axis, name, disabled }: { tools: ChartTools; axis: ChartAxisName; name: string; disabled?: boolean }): ReactNode {
  const field = FIELDS[axis];
  const factor = axisFactor(chart, axis);
  const limited = axis === 'x' ? chart.kind === 'scatter' : !chartIsFunnel(chart);
  const set = (label: string, patch: Partial<ChartSpec>): void => change(label, (current) => ({ ...current, ...patch }));

  const limit = (label: string, key: 'min' | 'max'): ReactNode => {
    const value = chart[field[key]];
    return (
      <Row label={label}>
        <NumberInput
          aria-label={label}
          value={value === undefined ? null : value * factor}
          unit={factor > 1 ? '%' : undefined}
          placeholder={uiText('Auto')}
          disabled={disabled}
          staysOnCommit
          onCommit={(entered) => set(label, { [field[key]]: entered === null ? undefined : entered / factor })}
        />
      </Row>
    );
  };

  return (
    <Section title={name} collapsible>
      {chartIsRadar(chart) ? null : (
        <Row label={uiText('Title')}>
          <CommitInput
            aria-label={uiFormat`${name} title`}
            value={chart[field.title] ?? ''}
            disabled={disabled}
            staysOnCommit
            onCommit={(title) => set(uiText('Title'), { [field.title]: title || undefined })}
          />
        </Row>
      )}
      {axis === 'y' ? null : (
        <Row label={uiText('Axis labels')}>
          <SwitchInput
            aria-label={uiText('Axis labels')}
            checked={chart[field.labels] !== false}
            disabled={disabled}
            onChange={(on) => set(uiText('Axis labels'), { [field.labels]: on ? undefined : false })}
          />
        </Row>
      )}
      {limited ? limit(uiText('Start'), 'min') : null}
      {limited ? limit(uiText('End'), 'max') : null}
      {axis === 'y2' ? (
        <FormatRow value={chart.y2Format} sample={rightSampleNumber(chart)} disabled={disabled} onChange={(y2Format) => set(uiText('Format'), { y2Format })} />
      ) : null}
    </Section>
  );
}
