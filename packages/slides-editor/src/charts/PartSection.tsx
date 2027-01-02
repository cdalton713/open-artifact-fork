/** One series of a chart, or one value of it: its color, its label and how it is drawn. */

import { useState, type ReactNode } from 'react';
import { chartIsDense, chartIsRound, chartRowName } from '@openartifactsai/slides-core';
import { ColorRow } from '../components/properties/ColorField.tsx';
import { Row, Section, SelectInput, SwitchInput } from '../components/properties/kit.tsx';
import { uiText } from '../i18n/locale.ts';
import { colorOfPart, editableSeries, partLabelled, withPartColor, withPartLabel, type ChartPart } from '../lib/chart-parts.ts';
import { pickPart } from '../state/chart-focus.ts';
import type { ChartTools } from './chart-tools.ts';
import { SeriesFields } from './SeriesFields.tsx';

export function PartSection({ tools, part, disabled }: { tools: ChartTools; part: ChartPart; disabled?: boolean }): ReactNode {
  const { chart, groups, picked, change } = tools;
  const [opened, setOpened] = useState(false);
  const round = chartIsRound(chart);
  const shown = editableSeries(chart);
  const rowName = (row: number): string => chartRowName(chart, row, tools.locale) || String(row + 1);

  const choice = round
    ? { label: uiText('Slice'), value: part.row, options: chart.categories.map((_, row) => ({ value: String(row), label: rowName(row) })), pick: (row: number) => ({ series: part.series, row }) }
    : { label: uiText('Editing'), value: part.series, options: shown.map((index) => ({ value: String(index), label: chart.series[index]?.name || String(index + 1) })), pick: (series: number) => ({ series }) };

  return (
    <Section
      title={part.row === undefined ? uiText('Series') : rowName(part.row)}
      collapsible
      open={opened || picked !== null}
      onOpenChange={(open) => {
        setOpened(open);
        pickPart(chart, null);
      }}
    >
      {round || shown.length > 1 ? (
        <Row label={choice.label}>
          <SelectInput aria-label={choice.label} value={String(choice.value ?? '')} options={choice.options} onChange={(value) => pickPart(chart, choice.pick(Number(value)))} />
        </Row>
      ) : null}
      <ColorRow
        label={uiText('Color')}
        aria-label={uiText('Color')}
        value={colorOfPart(chart, part)}
        groups={groups}
        disabled={disabled}
        onCommit={(color) => {
          if (color) change(uiText('Color'), (current) => withPartColor(current, part, color), 'chart-color');
        }}
      />
      {chartIsDense(chart) && part.row === undefined ? null : (
        <Row label={uiText('Label')}>
          <SwitchInput
            aria-label={uiText('Label')}
            checked={partLabelled(chart, part)}
            disabled={disabled}
            onChange={(on) => change(uiText('Label'), (current) => withPartLabel(current, part, on))}
          />
        </Row>
      )}
      {part.row === undefined ? <SeriesFields tools={tools} index={part.series} disabled={disabled} /> : null}
    </Section>
  );
}

/** The part the panel sets: the selected one, or the first of the chart. */
export function partInPanel({ chart, picked }: Pick<ChartTools, 'chart' | 'picked'>): ChartPart | null {
  if (picked && chart.series[picked.series]) return picked;
  if (!chart.series.length) return null;
  return chartIsRound(chart) ? { series: 0, row: 0 } : { series: editableSeries(chart)[0] ?? 0 };
}
