/**
 * Whether another artifact shows this doc inside itself, read off the page's address. The text then shows without the
 * page's bars, takes neither the keyboard nor the scrolling of the page around it, and in a card to read can't be edited
 * or commented on, whoever looks at it.
 */

export type DocSurface = 'page' | 'read' | 'edit';

/** The surface of a page at `search`. Being framed is not enough: the Shell frames the doc's own page too. */
export function surfaceAt(framed: boolean, search: string): DocSurface {
  if (!framed) return 'page';
  const params = new URLSearchParams(search);
  const card = params.get('open_artifacts_card');
  if (card === 'read') return 'read';
  return card === 'edit' || params.get('open_artifacts_embed') === '1' ? 'edit' : 'page';
}

export const surface: DocSurface = typeof window === 'undefined' ? 'page' : surfaceAt(window.parent !== window, window.location?.search ?? '');
export const inCard: boolean = surface !== 'page';
