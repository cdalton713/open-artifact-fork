/** Picks a part of the selected chart by a click on its mark. */

import { nodeAt, type NodePath } from '@openartifactsai/slides-core';
import { chartMarkAt, partOfMark } from '../../charts/marks.ts';
import { clickedPart } from '../../lib/chart-parts.ts';
import { canWorkOnChart } from '../../services/charts.ts';
import { pickedPart, pickPart } from '../../state/chart-focus.ts';
import { useDeck } from '../../state/deck.ts';
import { elementOf } from './geometry.ts';
import { DRAG_THRESHOLD, type StageContext } from './gestures.ts';

/** Follows a press on a chart that was already all that is selected. A press that turns into a drag moves the chart. */
export function watchChartClick(ctx: StageContext, path: NodePath, down: PointerEvent): void {
  if (!canWorkOnChart(path)) return;
  const watch = new AbortController();
  const options = { capture: true, signal: watch.signal };
  for (const name of ['pointerdown', 'pointercancel']) window.addEventListener(name, () => watch.abort(), options);
  window.addEventListener(
    'pointerup',
    (up) => {
      watch.abort();
      if (Math.hypot(up.clientX - down.clientX, up.clientY - down.clientY) >= DRAG_THRESHOLD) return;
      const slide = useDeck.getState().slides[ctx.slideId]?.slide;
      const node = slide && nodeAt(slide, path);
      const element = elementOf(ctx.root, path);
      if (node?.kind !== 'chart' || !element) return;
      const mark = chartMarkAt(element, up.clientX, up.clientY);
      pickPart(node.chart, clickedPart(node.chart, pickedPart(node.chart), mark ? partOfMark(mark) : null));
    },
    options,
  );
}
