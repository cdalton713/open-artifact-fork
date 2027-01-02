/** The further settings of a chart: its parts in full, its text and its description. */

import type { ReactNode } from 'react';
import {
  CHART_TEXT_SIZE,
  CHART_TEXT_SIZE_RANGE,
  LIMITS,
  chartIsDense,
  chartLegendPlace,
  readPx,
  tidyAlt,
  updateNodeAt,
  type ChartLabelMode,
  type ChartLabelPlace,
  type ChartLegendPosition,
  type ChartNode,
} from '@openartifactsai/slides-core';
import { ColorRow } from '../components/properties/ColorField.tsx';
import { CommitInput, NumberInput, Row, Section, SelectInput, SwitchInput, type Option } from '../components/properties/kit.tsx';
import { commitCss, type Target } from '../components/properties/shared.tsx';
import { FontRow } from '../components/properties/TextSection.tsx';
import { uiText } from '../i18n/locale.ts';
import { canHaveTable, canHaveTotals, canStack, labelMode, labelModes, labelPlaces, legendPlaces, spareRoom, withDataTable, withLabelMode, withLabelPlace, withLegend } from '../lib/chart-edits.ts';
import { changeCurrent } from '../services/commands.ts';
import type { ChartTools } from './chart-tools.ts';

const LEGEND_PLACES: Record<ChartLegendPosition, string> = {
  none: uiText('None'),
  top: uiText('Top'),
  bottom: uiText('Bottom'),
  left: uiText('Left'),
  right: uiText('Right'),
  end: uiText('Line ends'),
};

const LABEL_MODES: Record<ChartLabelMode, string> = {
  none: uiText('None'),
  value: uiText('Value'),
  percent: uiText('Percent'),
  name: uiText('Name'),
  'name value': uiText('Name and value'),
  'name percent': uiText('Name and percent'),
};

const LABEL_PLACES: Record<ChartLabelPlace, string> = {
  fit: uiText('Auto'),
  outside: uiText('Outside'),
  inside: uiText('Inside'),
  center: uiText('Center'),
  below: uiText('Bottom'),
  left: uiText('Left'),
  right: uiText('Right'),
};

const STACKS = { none: uiText('None'), stacked: uiText('Stacked'), percent: uiText('To 100%') } as const;

const named = <T extends string>(values: readonly T[], names: Record<T, string>): Option<T>[] => values.map((value) => ({ value, label: names[value] }));

interface ChartOptionsProps {
  tools: ChartTools;
  target: Target;
  node: ChartNode;
  /** The series whose labels the position row shows. */
  index: number;
  disabled?: boolean;
}

export function ChartOptions({ tools, target, node, index, disabled }: ChartOptionsProps): ReactNode {
  const { chart, change } = tools;
  const places = labelPlaces(chart, index);
  const room = spareRoom(chart);
  const roomName = room?.key === 'hole' ? uiText('Hole') : uiText('Gap');

  const select = <T extends string>(label: string, value: T, options: Option<T>[], onChange: (value: T) => void): ReactNode => (
    <Row label={label}>
      <SelectInput<T> aria-label={label} value={value} options={options} disabled={disabled} onChange={onChange} />
    </Row>
  );

  return (
    <Section title={uiText('More options')} collapsible>
      <Row label={uiText('Title')}>
        <CommitInput
          aria-label={uiText('Title')}
          value={chart.title?.replaceAll('\n', ' ') ?? ''}
          disabled={disabled}
          staysOnCommit
          onCommit={(title) => change(uiText('Title'), (current) => ({ ...current, title: title || undefined }))}
        />
      </Row>
      {select(uiText('Legend'), chartLegendPlace(chart), named(legendPlaces(chart), LEGEND_PLACES), (place) => change(uiText('Legend'), (current) => withLegend(current, place)))}
      {chartIsDense(chart)
        ? null
        : select(uiText('Labels'), labelMode(chart), named(labelModes(chart), LABEL_MODES), (mode) => change(uiText('Labels'), (current) => withLabelMode(current, mode)))}
      {places ? select(uiText('Position'), places.value, named(places.options, LABEL_PLACES), (place) => change(uiText('Position'), (current) => withLabelPlace(current, place))) : null}
      {canStack(chart)
        ? select(uiText('Stack'), chart.stack ?? 'none', named(['none', 'stacked', 'percent'], STACKS), (stack) =>
            change(uiText('Stack'), (current) => ({ ...current, stack: stack === 'none' ? undefined : stack })),
          )
        : null}
      {room ? (
        <Row label={roomName}>
          <NumberInput
            aria-label={roomName}
            value={room.percent}
            min={room.min}
            max={room.max}
            step={5}
            unit="%"
            disabled={disabled}
            staysOnCommit
            onCommit={(percent) => change(roomName, (current) => ({ ...current, [room.key]: percent ?? undefined }))}
          />
        </Row>
      ) : null}
      {canHaveTotals(chart) ? (
        <Row label={uiText('Totals')}>
          <SwitchInput aria-label={uiText('Totals')} checked={chart.totals === true} disabled={disabled} onChange={(on) => change(uiText('Totals'), (current) => ({ ...current, totals: on || undefined }))} />
        </Row>
      ) : null}
      {canHaveTable(chart) ? (
        <Row label={uiText('Data table')}>
          <SwitchInput aria-label={uiText('Data table')} checked={chart.table === true} disabled={disabled} onChange={(on) => change(uiText('Data table'), (current) => withDataTable(current, on))} />
        </Row>
      ) : null}
      {disabled ? null : <TextRows tools={tools} target={target} node={node} />}
      <Row label={uiText('Alt text')}>
        <CommitInput
          aria-label={uiText('Alt text')}
          value={node.alt ?? ''}
          maxLength={LIMITS.alt}
          disabled={disabled}
          staysOnCommit
          onCommit={(text) =>
            changeCurrent(uiText('Alt text'), (slide) =>
              updateNodeAt(slide, tools.path, (current) => (current.kind === 'chart' ? { ...current, alt: tidyAlt(text) || undefined } : current)),
            )
          }
        />
      </Row>
    </Section>
  );
}

function TextRows({ tools: { look, groups }, target, node }: Pick<ChartOptionsProps, 'tools' | 'target' | 'node'>): ReactNode {
  const size = readPx(node.style['font-size']) ?? null;
  const setSize = (px: number | null): void => void commitCss(target, 'font-size', px === null ? '' : `${px}px`, uiText('Font size'));
  const setColor = (color: string | null): void => void commitCss(target, 'color', color ?? '', uiText('Text color'), 'text-color');
  return (
    <>
      <FontRow target={target} resolved={null} isSlide={false} />
      <Row label={uiText('Size')} onReset={size === null ? undefined : () => setSize(null)}>
        <NumberInput aria-label={uiText('Font size')} value={size} {...CHART_TEXT_SIZE_RANGE} unit="px" placeholder={String(CHART_TEXT_SIZE)} inherited staysOnCommit onCommit={setSize} />
      </Row>
      <ColorRow
        label={uiText('Text color')}
        aria-label={uiText('Text color')}
        value={node.style.color ?? null}
        effective={look.ink}
        emptyLabel={uiText('Auto')}
        groups={groups}
        onReset={node.style.color === undefined ? undefined : () => setColor(null)}
        onCommit={setColor}
      />
    </>
  );
}
