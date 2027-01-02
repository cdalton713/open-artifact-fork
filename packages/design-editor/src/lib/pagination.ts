/**
 * Pagination of Flow artboards. The paging itself (paper sizes, where pages are cut) lives in
 * `@openartifactsai/export-kit`; this adds what an artboard entry says about its paper.
 */

import { PAPER, type Paper } from '@openartifactsai/export-kit';

export {
  BREAK_MARGIN,
  MAX_FLOW_PAGES,
  MAX_UNSPLIT_PICTURE,
  PAPER,
  breakMargin,
  flowPages,
  keepTogetherSpans,
  pageSlices,
  paginate,
  type Interval,
  type KeepBlock,
  type PageSlice,
  type PaginateOptions,
  type Paper,
} from '@openartifactsai/export-kit';

/** Aim for Letter's 2550 pixels at 300 dpi, with one to three samples per CSS pixel. */
export function flowPictureScale(width: number): number {
  return Math.max(1, Math.min(3, Math.ceil(2550 / width)));
}

/** The paper of an artboard entry, when it paginates. */
export function flowPaper(entry: { print?: unknown; paper?: unknown }): { paper: Paper; width: number; height: number } | null {
  if (entry.print !== 'flow') return null;
  const paper: Paper = entry.paper === 'a4' ? 'a4' : 'letter';
  return { paper, ...PAPER[paper] };
}
