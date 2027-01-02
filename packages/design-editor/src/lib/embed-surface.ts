/**
 * How much of the editor a canvas shows: all of it on its own page, the canvas alone where another page shows it to
 * read, and all of it with a resting selection where another page shows it to edit. Pure, so it runs under `node --test`.
 */

export type EmbedSurface = 'full' | 'view' | 'edit';

/**
 * The surface for a page at `search`. It is shown by another page when the address says so: in a card
 * (`open_artifacts_card`) or inside a page artifact (`open_artifacts_embed=1`). Being framed is not enough, as a host
 * frames the editor's own page too.
 */
export function embedSurface(framed: boolean, search: string, canEdit: boolean): EmbedSurface {
  if (!framed) return 'full';
  const params = new URLSearchParams(search);
  const card = params.get('open_artifacts_card');
  if (card !== 'read' && card !== 'edit' && params.get('open_artifacts_embed') !== '1') return 'full';
  return card !== 'read' && canEdit ? 'edit' : 'view';
}

/** Whether the camera shows something else than at `from` (rounding aside). */
export function cameraMoved(from: { x: number; y: number; zoom: number }, to: { x: number; y: number; zoom: number }): boolean {
  return Math.abs(to.x - from.x) > 0.5 || Math.abs(to.y - from.y) > 0.5 || Math.abs(to.zoom - from.zoom) > 0.001;
}
