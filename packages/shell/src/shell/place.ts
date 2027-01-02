/**
 * The place of an artifact the host is told about and can send back: a
 * slide, a Docs tab or block, a sheet. Pure, so it runs under `node --test`.
 */

import { BOARD_PAGE_FRAGMENT, DESIGN_PLACE_FRAGMENT, isDashboardAnchor, DOC_FRAGMENT, ELEMENT_FRAGMENT, FILM_PLACE_FRAGMENT, GROUP_FRAGMENT, SLIDE_FRAGMENT, isPagePlace, type ChromeCommand, type PageToShell, type ShellBoot } from '@openartifactsai/protocol';
import { designPlaceFragment, designShownFragment, sheetPageFragment } from './model.ts';

/**
 * The type whose places the artifact has: a custom type with a page of its own ({@link ShellBoot.pagePlaces}) finds
 * its place by the fragment as a page artifact does.
 */
export function placeType(boot: Pick<ShellBoot, 'type' | 'pagePlaces'>): ShellBoot['type'];
export function placeType(boot: Pick<ShellBoot, 'type' | 'pagePlaces'> | null | undefined): ShellBoot['type'] | undefined;
export function placeType(boot: Pick<ShellBoot, 'type' | 'pagePlaces'> | null | undefined): ShellBoot['type'] | undefined {
  return boot?.pagePlaces ? 'page' : boot?.type;
}

/** The fragment a page message reports as its place, or null when it reports none. */
export function placeOf(type: ShellBoot['type'], message: PageToShell): string | null {
  switch (message.openArtifacts) {
    case 'current_slide':
      return type === 'slides' && typeof message.hash === 'string' && SLIDE_FRAGMENT.test(message.hash) ? message.hash : null;
    case 'doc_place':
      return type === 'docs' && typeof message.hash === 'string' && DOC_FRAGMENT.test(message.hash) ? message.hash : null;
    case 'sheet_page':
      return type === 'sheets' && typeof message.page === 'string' && message.page ? '#' + new URLSearchParams({ page: message.page }).toString() : null;
    case 'design_page':
      return type === 'design' && (message.page === null || typeof message.page === 'string') ? designShownFragment(message.page, message.hash) : null;
    case 'film_place':
      return type === 'motion' && typeof message.hash === 'string' && (message.hash === '' || FILM_PLACE_FRAGMENT.test(message.hash))
        ? message.hash
        : null;
    case 'page_anchor':
      return typeof message.hash === 'string' && acceptsAnchor(type, message.hash) ? message.hash : null;
    default:
      return null;
  }
}

export function acceptsAnchor(type: string | undefined, hash: string): boolean {
  if (type === 'data') return isDashboardAnchor(hash);
  return type === 'page' && isPagePlace(hash);
}

/** What the page is told to show for a fragment the host sent, or null when the fragment is not a place of this type. */
export function gotoCommand(type: ShellBoot['type'], hash: unknown): ChromeCommand | null {
  if (typeof hash !== 'string' || hash.length > 1000) return null;
  if (type === 'slides') return SLIDE_FRAGMENT.test(hash) ? { cmd: 'goto_slide', hash } : null;
  if (type === 'whiteboard') {
    if (ELEMENT_FRAGMENT.test(hash)) return { cmd: 'goto_element', id: hash.slice('#element='.length) };
    if (GROUP_FRAGMENT.test(hash)) return { cmd: 'goto_group', group: hash.slice('#group='.length) };
    return BOARD_PAGE_FRAGMENT.test(hash) ? { cmd: 'goto_board_page', page: hash.slice('#page-'.length) } : null;
  }
  if (type === 'docs') return DOC_FRAGMENT.test(hash) ? { cmd: 'goto_doc', hash } : null;
  if (acceptsAnchor(type, hash)) return { cmd: 'goto_anchor', hash };
  if (type === 'motion') return FILM_PLACE_FRAGMENT.test(hash) ? { cmd: 'goto_moment', hash } : null;
  if (type === 'design') return DESIGN_PLACE_FRAGMENT.test(hash) || designPageOf(hash) ? { cmd: 'goto_design', hash } : null;
  if (type === 'sheets') {
    const page = new URLSearchParams(sheetPageFragment(hash).slice(1)).get('page');
    return page ? { cmd: 'goto_sheet', page } : null;
  }
  return null;
}

/** The page a `#page=<id>` fragment names, or `null`. */
function designPageOf(hash: string): string | null {
  return hash.startsWith('#page=') ? new URLSearchParams(hash.slice(1)).get('page') || null : null;
}

/**
 * The part of the Shell's address that a copied link carries: the place the
 * artifact is at (a slide, a whiteboard element, a moment of a film…), as far
 * as its type opens there. `''` when the fragment is no place of the type.
 */
export function sharedPlace(type: ShellBoot['type'] | undefined, fragment: string): string {
  if (type === 'sheets') return sheetPageFragment(fragment);
  if (type === 'design') return designPlaceFragment(fragment);
  return type !== undefined && gotoCommand(type, fragment) !== null ? fragment : '';
}

/**
 * The preview of the artboard a design canvas shows on its own (`#play-<name>`), as `#preview-<name>`: that artboard
 * alone, with no bar or editor controls, for someone to view on a phone. `null` when no one artboard is shown on its own.
 */
export function previewPlace(type: ShellBoot['type'] | undefined, fragment: string): string | null {
  if (type !== 'design') return null;
  const shown = /^#(?:play|preview)-([^=&#\s]{1,400})$/.exec(fragment);
  return shown ? `#preview-${shown[1]}` : null;
}
