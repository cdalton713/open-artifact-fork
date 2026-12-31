/** What a block says in place of a drawing that could not be drawn. */
import { uiText } from '@openartifactsai/ui/language';
import { type Publication, record } from './model.ts';

export interface DrawingFailure {
  title: string;
  /** What is wrong with it; empty for a reader who is not told. */
  reason: string;
  /** Its source, to copy; null for a reader who does not get it. */
  code: string | null;
}

/** Whether it draws a chart, a table or a figure from data, told by its source when it could not be read. */
export function isChart({ visual, code }: Publication): boolean {
  if (record(visual)) return record(visual.definition);
  try {
    const source: unknown = JSON.parse(code ?? '');
    return record(source) && record(source.definition);
  } catch {
    return false;
  }
}

/** `item` as far as it could be read, and what stopped this page from drawing it. */
export function drawingFailure(item: Publication | null, stopped: unknown): DrawingFailure {
  const here = item?.visual && stopped instanceof Error ? stopped.message : '';
  return {
    title: item && isChart(item) ? uiText('A chart couldn\u2019t be drawn.') : uiText('A widget couldn\u2019t be shown.'),
    reason: item?.error ?? here,
    code: item?.code ?? null,
  };
}
