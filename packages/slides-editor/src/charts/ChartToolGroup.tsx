/** The tools of a selected chart in the strip beside it: those of the whole chart, or of the part selected in it. */

import { useRef, useState, type ReactNode } from 'react';
import { ChartColumn, ChartLine, ChevronDown, Eye, Palette, Table2, type LucideIcon } from 'lucide-react';
import { chartIsDense, type ChartNode, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { ChromeButton, FoldGroup } from '@openartifactsai/editor-kit/react';
import { Popover } from '@openartifactsai/ui';
import { ColorPanel } from '../components/properties/ColorField.tsx';
import { stripSubject } from '../components/strip-subject.ts';
import { uiText } from '../i18n/locale.ts';
import { withColoring } from '../lib/chart-colors.ts';
import { colorOfPart, partLabelled, withPartColor, withPartLabel, type ChartPart } from '../lib/chart-parts.ts';
import { openChartData } from '../services/charts.ts';
import { useChartTools, type ChartTools } from './chart-tools.ts';
import { ChartKindField } from './ChartKindGrid.tsx';
import { Colorings, ShownParts } from './ChartToggles.tsx';
import { SeriesFields, hasSeriesFields } from './SeriesFields.tsx';

const ICON = { className: 'size-4', strokeWidth: 1.75 } as const;

interface ToolCardProps {
  name: string;
  /** The button's picture, or the color it sets. */
  icon: LucideIcon | string;
  disabled: boolean;
  className?: string;
  children: (close: () => void, leave: () => void) => ReactNode;
}

/** A button with a card of settings. `leave` closes the card without taking the focus back to the button. */
export function ToolCard({ name, icon: Icon, disabled, className, children }: ToolCardProps): ReactNode {
  const [open, setOpen] = useState(false);
  const leaving = useRef(false);
  const close = (): void => setOpen(false);
  return (
    <Popover
      open={open}
      side="bottom"
      align="start"
      subject={stripSubject}
      finalFocus={() => !leaving.current}
      onOpenChange={(next) => {
        leaving.current = false;
        setOpen(next);
      }}
      trigger={
        <ChromeButton aria-label={name} title={name} disabled={disabled} className="gap-0 pl-1.5 pr-0.5">
          {typeof Icon === 'string' ? <span aria-hidden className="size-4 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)]" style={{ background: Icon }} /> : <Icon {...ICON} />}
          <ChevronDown className="size-3.5 not-in-disabled:text-chrome-muted" strokeWidth={1.5} />
        </ChromeButton>
      }
    >
      <div data-open-artifacts-format-bar className={className}>
        {children(close, () => {
          leaving.current = true;
          close();
        })}
      </div>
    </Popover>
  );
}

interface ChartToolGroupProps {
  slide: Slide;
  path: NodePath;
  node: ChartNode;
  /** The chart cannot be changed. */
  locked: boolean;
}

export function ChartToolGroup({ slide, path, node, locked }: ChartToolGroupProps): ReactNode {
  const tools = useChartTools(slide, path, node);
  const { chart, picked } = tools;
  if (picked && chart.series[picked.series]) return <PartTools tools={tools} part={picked} locked={locked} />;
  return (
    <FoldGroup>
      <ToolCard name={uiText('Chart type')} icon={ChartColumn} disabled={locked} className="w-44">
        {() => <ChartKindField tools={tools} />}
      </ToolCard>
      <ToolCard name={uiText('Colors')} icon={Palette} disabled={locked}>
        {() => <Colorings tools={tools} />}
      </ToolCard>
      <ToolCard name={uiText('Show')} icon={Eye} disabled={locked} className="w-max">
        {(_close, leave) => <ShownParts tools={tools} onTitleOpening={leave} />}
      </ToolCard>
      <ChromeButton disabled={locked} onClick={openChartData}>
        <Table2 {...ICON} />
        {uiText('Edit data')}
      </ChromeButton>
    </FoldGroup>
  );
}

function PartTools({ tools, part, locked }: { tools: ChartTools; part: ChartPart; locked: boolean }): ReactNode {
  const { chart, groups, paints, change } = tools;
  const color = colorOfPart(chart, part);
  const labelled = partLabelled(chart, part);
  return (
    <FoldGroup>
      <ToolCard name={uiText('Color')} icon={color} disabled={locked} className="w-60">
        {(close) => (
          <ColorPanel
            value={color}
            groups={groups}
            onClose={close}
            onPick={(next) => {
              if (next) change(uiText('Color'), (current) => withPartColor(current, part, next), 'chart-color');
            }}
          />
        )}
      </ToolCard>
      <ChromeButton disabled={locked} onClick={() => change(uiText('Colors'), (current) => withColoring(current, 'highlight', paints, part))}>
        {uiText('Highlight')}
      </ChromeButton>
      {chartIsDense(chart) ? null : (
        <ChromeButton pressed={labelled} disabled={locked} onClick={() => change(uiText('Label'), (current) => withPartLabel(current, part, !labelled))}>
          {uiText('Label')}
        </ChromeButton>
      )}
      {part.row === undefined && hasSeriesFields(chart, part.series) ? (
        <ToolCard name={uiText('Series')} icon={ChartLine} disabled={locked} className="-mx-3 w-60">
          {() => <SeriesFields tools={tools} index={part.series} />}
        </ToolCard>
      ) : null}
    </FoldGroup>
  );
}
