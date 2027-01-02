/** How a box deals with text that does not fit it. */

import type { FitMode, SlideNode } from './model.ts';

/** The fit a box is drawn with: text in columns or in vertical lines keeps its size, and only grows its box when asked to. */
export function fitOf(node: SlideNode): FitMode {
  if (node.fit === 'grow') return 'grow';
  const columns = ((node.kind === 'text' || node.kind === 'list' || node.kind === 'textbox') && node.columns?.count) || Number(node.style['column-count'] ?? 1);
  const vertical = node.style['writing-mode']?.startsWith('vertical') ?? false;
  return columns > 1 || vertical ? 'none' : (node.fit ?? 'shrink');
}
