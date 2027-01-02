/** The chart types as small pictures: to change a chart's type, and to insert one. */

import { useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import { chartDisplayKind, chartIsDense, switchChartKind, type ChartDisplayKind } from '@openartifactsai/slides-core';
import { ChromeMenuItem, Tip, TipGroup } from '@openartifactsai/editor-kit/react';
import { ChoiceGrid, type PictureChoice } from '../components/ChoiceGrid.tsx';
import { uiText } from '../i18n/locale.ts';
import { chartKindOptions } from '../lib/chart-names.ts';
import { CHART_PICTURE, chartPicture } from '../lib/chart-pictures.ts';
import { nextInGrid } from '../lib/choice-steps.ts';
import type { ChartTools } from './chart-tools.ts';

export function ChartKindPicture({ kind }: { kind: ChartDisplayKind }): ReactNode {
  return <span aria-hidden className="block shrink-0 [&>svg]:block" style={CHART_PICTURE} dangerouslySetInnerHTML={{ __html: chartPicture(kind) }} />;
}

export interface ChartKindGridProps {
  value: ChartDisplayKind | null;
  onChange: (kind: ChartDisplayKind) => void;
  /** Leaves out the types that only suit a few values. */
  dense?: boolean;
  disabled?: boolean;
  className?: string;
}

/** The chart types to choose from, the current one marked. */
export function ChartKindGrid({ value, onChange, dense = false, disabled, className }: ChartKindGridProps): ReactNode {
  const options = useMemo(
    () =>
      chartKindOptions()
        .filter((option) => !dense || (option.value !== 'pie' && option.value !== 'doughnut'))
        .map((option): PictureChoice<ChartDisplayKind> => ({ ...option, picture: <ChartKindPicture kind={option.value} /> })),
    [dense],
  );
  return <ChoiceGrid aria-label={uiText('Chart type')} value={value} options={options} onChange={onChange} disabled={disabled} className={className} />;
}

/** The type of the selected chart. */
export function ChartKindField({ tools: { chart, paints, change }, disabled }: { tools: ChartTools; disabled?: boolean }): ReactNode {
  const kind = chartDisplayKind(chart);
  return (
    <ChartKindGrid
      value={kind}
      dense={chartIsDense(chart)}
      disabled={disabled}
      onChange={(next) => change(uiText('Chart type'), (current) => switchChartKind(current, chartDisplayKind(current), next, paints.colors))}
    />
  );
}

const COLUMNS = 5;

/** The chart types in a menu: pictures in rows of five that the arrow keys cross both ways, or a named list on phones. */
export function ChartKindMenuItems({ named, onPick }: { named: boolean; onPick: (kind: ChartDisplayKind) => void }): ReactNode {
  const grid = useRef<HTMLDivElement>(null);
  const options = chartKindOptions();

  if (named) {
    return options.map(({ value, label }) => (
      <ChromeMenuItem key={value} icon={<ChartKindPicture kind={value} />} onSelect={() => onPick(value)}>
        {label}
      </ChromeMenuItem>
    ));
  }

  const step = (event: KeyboardEvent<HTMLDivElement>): void => {
    const items = [...(grid.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const at = items.indexOf(event.target as HTMLElement);
    const next = at < 0 ? null : nextInGrid(event.key, at, items.length, COLUMNS, getComputedStyle(event.currentTarget).direction === 'rtl');
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    items[next]?.focus();
  };

  return (
    <TipGroup>
      <Menu.Group ref={grid} aria-label={uiText('Chart')} className="grid grid-cols-5 gap-1 p-1" onKeyDownCapture={step}>
        {options.map(({ value, label }, index) => (
          <Tip key={value} label={label}>
            <Menu.Item
              role="menuitemradio"
              aria-checked={false}
              aria-label={label}
              aria-posinset={index + 1}
              aria-setsize={options.length}
              className="flex size-7 cursor-default items-center justify-center rounded-[6px] text-chrome-fg outline-none data-[highlighted]:bg-chrome-hover [@media(pointer:coarse)]:size-8"
              onClick={() => onPick(value)}
            >
              <ChartKindPicture kind={value} />
            </Menu.Item>
          </Tip>
        ))}
      </Menu.Group>
    </TipGroup>
  );
}
