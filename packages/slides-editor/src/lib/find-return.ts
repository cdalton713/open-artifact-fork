/** When closing the find bar puts the focus back where it was. */

import { pathKey, type NodePath } from '@openartifactsai/slides-core';
import type { ViewMode } from '../state/view.ts';

/** What the person was on: the slide on stage and what is selected there. */
export interface FindPlace {
  mode: ViewMode;
  current: string | null;
  selection: readonly NodePath[];
}

/** True when the stage still shows what the find bar was opened over: the same slide with the same selection. */
export function backWhereFindOpened(opened: FindPlace, now: FindPlace): boolean {
  if (opened.mode === 'grid' || now.mode !== opened.mode || now.current !== opened.current) return false;
  return opened.selection.length === now.selection.length && opened.selection.every((path, i) => pathKey(path) === pathKey(now.selection[i]!));
}
