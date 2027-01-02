/** The sections of the properties panel for a selected chart. */

import type { ReactNode } from 'react';
import { Table2 } from 'lucide-react';
import { chartIsDense, chartIsRound, chartSeriesOnRight, pathKey, type ChartNode, type ChartSpec, type NodePath } from '@openartifactsai/slides-core';
import { IconButton, Row, Section, SelectInput } from '../components/properties/kit.tsx';
import { targetLocked, type Target } from '../components/properties/shared.tsx';
import { uiText } from '../i18n/locale.ts';
import { sampleNumber, withNumberFormat } from '../lib/chart-edits.ts';
import { editChartData } from '../services/chart-data.ts';
import { openChartData } from '../services/charts.ts';
import { pickPart } from '../state/chart-focus.ts';
import { useChartTools } from './chart-tools.ts';
import { AxisSection, FormatRow } from './AxisSection.tsx';
import { ChartDataTable } from './ChartDataTable.tsx';
import { ChartKindField } from './ChartKindGrid.tsx';
import { ChartOptions } from './ChartOptions.tsx';
import { Colorings, ShownParts } from './ChartToggles.tsx';
import { PartSection, partInPanel } from './PartSection.tsx';

export function ChartSection({ target }: { target: Target }): ReactNode {
  const [node] = target.nodes;
  const [path] = target.paths;
  if (target.nodes.length !== 1 || node?.kind !== 'chart' || !path) return null;
  return <ChartFields key={`${target.slide.id}/${pathKey(path)}`} target={target} node={node} path={path} />;
}

type Build = NonNullable<ChartSpec['build']> | 'all';

function ChartFields({ target, node, path }: { target: Target; node: ChartNode; path: NodePath }): ReactNode {
  const tools = useChartTools(target.slide, path, node);
  const { chart, picked, change } = tools;
  const locked = targetLocked(target);
  const part = partInPanel(tools);
  const index = part?.series ?? 0;
  const lying = chart.kind === 'bar';
  const builds: { value: Build; label: string }[] = [
    { value: 'all', label: uiText('All at once') },
    { value: 'series', label: uiText('By series') },
    ...(chartIsDense(chart) ? [] : [{ value: 'category' as const, label: uiText('By row') }]),
  ];

  return (
    <>
      <Section title={uiText('Chart')} actions={locked ? undefined : <IconButton label={uiText('Edit data')} icon={<Table2 />} onClick={openChartData} />}>
        <div className="py-1 pl-4 pr-3">
          <ChartKindField tools={tools} disabled={locked} />
        </div>
        {locked ? null : (
          <ChartDataTable
            chart={chart}
            locale={target.slide.lang}
            picked={picked}
            onPick={(next) => pickPart(chart, next)}
            onEdit={(edit, pasted) => editChartData(path, edit, pasted)}
          />
        )}
        <Row label={uiText('Show')}>
          <ShownParts tools={tools} disabled={locked} />
        </Row>
        <Row label={uiText('Colors')}>
          <Colorings tools={tools} disabled={locked} />
        </Row>
        <FormatRow value={chart.format} sample={sampleNumber(chart, index)} disabled={locked} onChange={(format) => change(uiText('Format'), (current) => withNumberFormat(current, format))} />
        <Row label={uiText('Presenting')}>
          <SelectInput<Build>
            aria-label={uiText('Presenting')}
            value={chart.build ?? 'all'}
            options={builds}
            disabled={locked}
            onChange={(build) => change(uiText('Presenting'), (current) => ({ ...current, build: build === 'all' ? undefined : build }))}
          />
        </Row>
      </Section>

      {part ? <PartSection tools={tools} part={part} disabled={locked} /> : null}

      {chartIsRound(chart) ? null : (
        <>
          <AxisSection tools={tools} axis="x" name={lying ? uiText('Vertical axis') : uiText('Horizontal axis')} disabled={locked} />
          <AxisSection tools={tools} axis="y" name={lying ? uiText('Horizontal axis') : uiText('Vertical axis')} disabled={locked} />
          {chart.series.some((series) => chartSeriesOnRight(chart, series)) ? <AxisSection tools={tools} axis="y2" name={uiText('Right axis')} disabled={locked} /> : null}
        </>
      )}

      <ChartOptions tools={tools} target={target} node={node} index={index} disabled={locked} />
    </>
  );
}
