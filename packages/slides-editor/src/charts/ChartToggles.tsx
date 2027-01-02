/** The quick settings of a chart, in the panel and in the toolbar: the parts it shows, and its colors. */

import type { ReactNode } from 'react';
import { ChromeButton, Tip, TipGroup } from '@openartifactsai/editor-kit/react';
import { uiText } from '../i18n/locale.ts';
import { CHART_COLORINGS, coloringSample, withColoring, type ChartColoring } from '../lib/chart-colors.ts';
import { chartExtras, withExtra, type ChartExtra } from '../lib/chart-edits.ts';
import { askForChartTitle } from '../services/charts.ts';
import { useChartFocus } from '../state/chart-focus.ts';
import type { ChartTools } from './chart-tools.ts';

const EXTRA_NAMES: Record<ChartExtra, string> = {
  title: uiText('Title'),
  legend: uiText('Legend'),
  labels: uiText('Labels'),
  axis: uiText('Axis'),
  gridlines: uiText('Gridlines'),
};

const COLORING_NAMES: Record<ChartColoring, string> = {
  deck: uiText('Presentation colors'),
  shades: uiText('Shades'),
  highlight: uiText('Highlight'),
};

interface TogglesProps {
  tools: ChartTools;
  disabled?: boolean;
}

/** `onTitleOpening` is called before the title takes the focus on the canvas. */
export function ShownParts({ tools: { chart, change }, disabled, onTitleOpening }: TogglesProps & { onTitleOpening?: () => void }): ReactNode {
  const press = (extra: ChartExtra, on: boolean): void => {
    const { hiddenTitle } = useChartFocus.getState();
    if (extra === 'title' && !on) useChartFocus.setState({ hiddenTitle: chart.title ?? null });
    change(EXTRA_NAMES[extra], (current) => withExtra(current, extra, on, hiddenTitle ?? uiText('Title')));
    // A title it never had is a placeholder: it is typed over at once.
    if (extra === 'title' && on && hiddenTitle === null) {
      onTitleOpening?.();
      askForChartTitle();
    }
  };
  return (
    <div role="group" aria-label={uiText('Show')} className="flex flex-wrap gap-0.5 py-0.5">
      {chartExtras(chart).map(({ extra, shown }) => (
        <ChromeButton key={extra} pressed={shown} disabled={disabled} className="h-6! px-1.5! text-[12px]!" onClick={() => press(extra, !shown)}>
          {EXTRA_NAMES[extra]}
        </ChromeButton>
      ))}
    </div>
  );
}

export function Colorings({ tools: { paints, picked, change }, disabled }: TogglesProps): ReactNode {
  return (
    <TipGroup>
      <div role="group" aria-label={uiText('Colors')} className="flex gap-1 py-0.5">
        {CHART_COLORINGS.map((coloring) => (
          <Tip key={coloring} label={COLORING_NAMES[coloring]}>
            <ChromeButton
              aria-label={COLORING_NAMES[coloring]}
              disabled={disabled}
              className="gap-0.5! bg-chrome-field px-2!"
              onClick={() => change(uiText('Colors'), (current) => withColoring(current, coloring, paints, (coloring === 'highlight' && picked) || undefined))}
            >
              {coloringSample(coloring, paints).map((color, index) => (
                <span key={index} aria-hidden className="h-3.5 w-2.5 rounded-[2px]" style={{ background: color }} />
              ))}
            </ChromeButton>
          </Tip>
        ))}
      </div>
    </TipGroup>
  );
}
