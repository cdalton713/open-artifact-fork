/**
 * Direct inline text editor overlay when double-clicking a chart's title,
 * axis title, series label, category label, or number on the stage.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { chartToCells, nodeAt, typeIntoChart, updateNodeAt, type ChartLabelHit, type ChartSpec, type NodePath } from '@openartifactsai/slides-core';
import { announce } from '@openartifactsai/editor-kit';
import { isComposingKey } from '@openartifactsai/ui';
import { notANumberMessage } from '@openartifactsai/ui/number-entry';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { withWrittenLabel } from '../lib/chart-parts.ts';
import { focusStage } from '../lib/focus-landing.ts';
import { SCRUBBED } from '../lib/number-scrub.ts';
import { commandLetter } from '../lib/shortcut-keys.ts';
import { editChartData } from '../services/chart-data.ts';
import { changeCurrent, currentSlide } from '../services/commands.ts';

export interface ActiveChartEdit {
  path: NodePath;
  hit: ChartLabelHit;
  /** Chart element bounding rect in viewport coordinates. */
  rect: DOMRect;
  /** Chart logical width and height used by the SVG hit boxes. */
  chartWidth: number;
  chartHeight: number;
}

type LabelTarget = ChartLabelHit['target'];
type ValueTarget = Extract<LabelTarget, { part: 'value' }>;

/** Undo in a field with nothing typed takes back the slide's last change. */
const NOTHING_TYPED = { [SCRUBBED]: '' } as const;

/** What the field starts with: a number as the data table shows it, words on one line. */
function shownText({ path, hit }: ActiveChartEdit): string {
  if (hit.target.part !== 'value') return hit.text.replaceAll('\n', ' ');
  const slide = currentSlide();
  const node = slide && nodeAt(slide, path);
  return node?.kind === 'chart' ? (chartToCells(node.chart, slide?.lang)[hit.target.index + 1]?.[hit.target.series + 1] ?? '') : hit.text;
}

function writeNumber(path: NodePath, { index, series }: ValueTarget, text: string): void {
  const locale = currentSlide()?.lang;
  editChartData(path, (chart) => {
    const next = typeIntoChart(chart, { row: index + 1, column: series + 1 }, [[text]], locale);
    if (next === chart) announce(notANumberMessage(undefined, undefined, { uiText, uiFormat }));
    return next;
  });
}

function applyChartLabel(chart: ChartSpec, target: Exclude<LabelTarget, ValueTarget>, value: string): ChartSpec {
  const trimmed = value.trim();
  switch (target.part) {
    case 'title':
      return { ...chart, title: trimmed || undefined };
    case 'xTitle':
      return { ...chart, xTitle: trimmed || undefined };
    case 'yTitle':
      return { ...chart, yTitle: trimmed || undefined };
    case 'y2Title':
      return { ...chart, y2Title: trimmed || undefined };
    case 'series':
      return {
        ...chart,
        series: chart.series.map((s, i) => (i === target.index ? { ...s, name: trimmed || s.name } : s)),
      };
    case 'category':
      return {
        ...chart,
        categories: chart.categories.map((cat, i) => (i === target.index ? trimmed : cat)),
      };
    case 'label':
      return withWrittenLabel(chart, { series: target.series, row: target.index }, trimmed);
  }
}

export function ChartDirectEdit({ edit, onDone }: { edit: ActiveChartEdit | null; onDone: () => void }): ReactNode {
  return edit ? createPortal(<LabelField key={JSON.stringify([edit.path, edit.hit.target])} edit={edit} onDone={onDone} />, document.body) : null;
}

function LabelField({ edit, onDone }: { edit: ActiveChartEdit; onDone: () => void }): ReactNode {
  const [shown] = useState(() => shownText(edit));
  const [value, setValue] = useState(shown);
  const inputRef = useRef<HTMLInputElement>(null);
  // Closing takes the focus from the field, and leaving the field closes it.
  const closed = useRef(false);

  const close = (keep: boolean, by: 'key' | 'pointer'): void => {
    if (closed.current) return;
    closed.current = true;
    const { target } = edit.hit;
    if (keep && value !== shown) {
      if (target.part === 'value') writeNumber(edit.path, target, value);
      else
        changeCurrent(uiText('Chart formatting'), (slide) =>
          updateNodeAt(slide, edit.path, (node) => (node.kind === 'chart' ? { ...node, chart: applyChartLabel(node.chart, target, value) } : node)),
        );
    }
    onDone();
    // The arrow keys move the chart again.
    if (by === 'key') focusStage();
  };
  const latestClose = useRef(close);
  useEffect(() => {
    latestClose.current = close;
  });

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    // The field is fixed to the window, so it does not follow the slide it lies on.
    const scrolled = (): void => latestClose.current(true, 'pointer');
    window.addEventListener('wheel', scrolled, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('wheel', scrolled, true);
    };
  }, []);

  const sx = edit.rect.width / (edit.chartWidth || 1);
  const sy = edit.rect.height / (edit.chartHeight || 1);
  const width = Math.max(96, edit.hit.w * sx + 16);
  const { part } = edit.hit.target;
  const centered = part === 'value' || part === 'label' || part === 'category';
  return (
    <input
      ref={inputRef}
      type="text"
      aria-label={uiText('Chart text or number')}
      {...(value === shown ? NOTHING_TYPED : {})}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => close(true, 'pointer')}
      onKeyDown={(e) => {
        if (isComposingKey(e.nativeEvent)) return;
        // The save key goes on to the page, which saves this text with the rest.
        if (commandLetter(e) === 's') close(true, 'key');
        else if (e.key === 'Enter' || e.key === 'Tab' || e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close(e.key !== 'Escape', 'key');
        }
      }}
      style={{
        position: 'fixed',
        left: edit.rect.left + (centered ? edit.hit.x + edit.hit.w / 2 : edit.hit.x) * sx - (centered ? width / 2 : 0),
        top: edit.rect.top + edit.hit.y * sy,
        width,
        textAlign: centered ? 'center' : undefined,
        height: Math.max(26, edit.hit.h * sy + 6),
        zIndex: 1100,
      }}
      className="rounded border border-chrome-accent bg-chrome px-2 text-xs text-chrome-fg shadow-md outline-none"
    />
  );
}
