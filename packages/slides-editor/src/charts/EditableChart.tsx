/** A chart on the stage: while it is all that is selected, its marks can be picked and its words typed over. */

import { useEffect, useLayoutEffect, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import type { ChartLabelHit, NodePath } from '@openartifactsai/slides-core';
import { useChartFocus, usePickedPart, useSelectedAlone } from '../state/chart-focus.ts';
import { stageScale, useView } from '../state/view.ts';
import { canWorkOnChart } from '../services/charts.ts';
import { isCoarsePointer } from '../services/pointer.ts';
import { roomStyle, useDrawnChart, type ChartDrawingProps } from './ChartDrawing.tsx';
import { chartLabelAt } from './marks.ts';

export interface EditableChartProps {
  drawing: ChartDrawingProps;
  slideId: string | null;
  path: NodePath;
  /** Types over a label. False when the stage is busy with something else. */
  onLabelEdit: (hit: ChartLabelHit, rect: DOMRect) => boolean;
}

export function EditableChart({ drawing, slideId, path, onLabelEdit }: EditableChartProps): ReactNode {
  const { chart, room, width, height } = drawing;
  const { hits, markup } = useDrawnChart(drawing);
  const open = useSelectedAlone(slideId, path) && canWorkOnChart(path);
  const picked = usePickedPart(chart);
  const titleAsked = useChartFocus((focus) => focus.titleAsked);
  const scale = useView(stageScale);

  useLayoutEffect(() => {
    if (!open || !picked || !room.current) return;
    const point = picked.row === undefined ? '' : `[data-chart-point="${picked.row}"]`;
    const marks = room.current.querySelectorAll(`[data-chart-series="${picked.series}"]${point}:not(text)`);
    for (const mark of marks) mark.toggleAttribute('data-chart-picked', true);
    return () => {
      for (const mark of marks) mark.removeAttribute('data-chart-picked');
    };
  }, [open, picked, room, markup]);

  useEffect(() => {
    const title = open && titleAsked ? hits.find((hit) => hit.target.part === 'title') : undefined;
    if (!title || !room.current) return;
    useChartFocus.setState({ titleAsked: false });
    onLabelEdit(title, room.current.getBoundingClientRect());
  }, [open, titleAsked, hits]);

  const typeOver = (event: MouseEvent<HTMLDivElement>): void => {
    if (!open || isCoarsePointer()) return;
    const hit = chartLabelAt(event.currentTarget, hits, { width, height }, event.clientX, event.clientY);
    if (hit && onLabelEdit(hit, event.currentTarget.getBoundingClientRect())) event.stopPropagation();
  };

  return (
    <div
      ref={room}
      data-chart-open={open || undefined}
      style={{ ...roomStyle(drawing.padding), '--screen-px': `${1 / scale}px` } as CSSProperties}
      onDoubleClick={typeOver}
      dangerouslySetInnerHTML={markup}
    />
  );
}
