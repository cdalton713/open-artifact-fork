/**
 * Where a link to another artifact goes, and the page that shows that artifact inside this one: on this page's own
 * host only, at a checked id and place, to read unless editing it there was asked for. Pure.
 */
import { canEditInCard } from './card-in-use.ts';

const LIVE_TYPES: ReadonlySet<string> = new Set(['slides', 'docs', 'data', 'sheets', 'design', 'motion', 'whiteboard']);

/** Whether an artifact of this type can be shown live; one the host has not told the type of may be. */
export const showsLive = (type: string | undefined): boolean => type === undefined || LIVE_TYPES.has(type);

/** The page a link is on. */
export interface CardHost {
  /** Where artifacts' pages are. */
  origin: string;
  /** The artifact the link is in, which never shows inside itself. */
  self: string;
  /** This page is itself inside another artifact's: what it links to only opens. */
  nested: boolean;
  /** The person may edit what is shown. */
  editable: boolean;
  /** Artifacts of the type `page` show too. They have no editor: `editable` is whether what is done in one is kept. */
  pages?: boolean;
}

export interface LinkedFrame {
  /** The artifact's own page. */
  href: string;
  /** The address of the frame that shows it here; left out when it only opens. */
  frame?: string;
  /** The frame may edit it; of a page, may save what it saves (a vote, an answer). */
  editable?: boolean;
}

/** The page of artifact `id` at `hash` (`#…` or empty), and its frame when `type` is known and can be shown. */
export function linkedFrame({ id, hash }: { id: string; hash: string }, host: CardHost, type: string | undefined, edit: boolean): LinkedFrame | undefined {
  if (host.self === id) return undefined;
  let page: URL;
  try {
    page = new URL('/a/' + id, host.origin);
    if (!/^https?:$/.test(page.protocol) || page.origin !== host.origin) return undefined;
  } catch {
    return undefined;
  }
  page.hash = hash;
  const href = page.href;
  const plain = type === 'page';
  if (host.nested || !(plain ? host.pages : showsLive(type))) return { href };
  page.searchParams.set('toolbar', '0');
  page.searchParams.set('ask', '0');
  const editable = edit && host.editable && (plain || canEditInCard(type, hash));
  page.searchParams.set('open_artifacts_card', editable ? 'edit' : 'read');
  // As a page shows another one inside it: it then says how tall it is, and shows no artifact of its own.
  if (plain) page.searchParams.set('open_artifacts_embed', '1');
  if (!page.hash && !editable && (type === 'slides' || type === 'data')) page.hash = '#view-inline';
  return { href, frame: page.href, editable };
}
