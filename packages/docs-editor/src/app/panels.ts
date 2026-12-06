/** The panels beside the page: one at a time, so the version list and the comments list take each other's place. */
import type { DocsState } from './store.ts';

type Panels = Pick<DocsState, 'history' | 'comments'>;

/** What else changes when `state` follows `before`: the panel that was open closes when the other one opens. */
export function onePanel(state: Panels, before: Panels): Partial<Panels> | null {
  if (state.history && !before.history && state.comments === 'all') return { comments: 'margin' };
  if (state.comments === 'all' && before.comments !== 'all' && state.history) return { history: false };
  return null;
}
