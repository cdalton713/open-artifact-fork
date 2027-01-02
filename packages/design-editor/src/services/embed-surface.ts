/**
 * The canvas shown by another page (lib/embed-surface.ts): which surface this is, and whether the person is in it.
 * The root element carries both for the styles (`data-embed-surface`, `data-embed-active`); a canvas on its own page
 * gets neither.
 */

import { create } from 'zustand';
import { watchPagePresence } from '@openartifactsai/editor-kit';
import { embedSurface, type EmbedSurface } from '../lib/embed-surface.ts';
import { useView } from '../state/view.ts';

export const useEmbed = create<{ surface: EmbedSurface; here: boolean; moved: boolean }>()(() => ({ surface: 'full', here: true, moved: false }));

/** Whether the canvas draws no selection now: always where it is only read, and while the person is elsewhere. */
export function selectionRests(): boolean {
  const { surface, here } = useEmbed.getState();
  return surface === 'view' || (surface === 'edit' && !here);
}

/** Settles the surface once the session is known, before the canvas first renders. */
export function startEmbedSurface(canEdit: boolean): void {
  const surface = embedSurface(window.parent !== window, location.search, canEdit);
  if (surface === 'full') return;
  const root = document.documentElement;
  root.dataset.embedSurface = surface;
  useEmbed.setState({ surface });
  // Reading only: a drag moves the canvas and picks nothing up.
  if (surface === 'view') {
    useView.getState().setTool('hand');
    useView.subscribe((state) => {
      if (state.tool === 'select') state.setTool('hand');
    });
  }
  watchPagePresence((here) => {
    root.toggleAttribute('data-embed-active', here);
    useEmbed.setState({ here });
  });
}
