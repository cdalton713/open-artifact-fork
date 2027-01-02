/**
 * The title and thumbnail on a Shell with no Library behind it (a type server's own Shell, `boot.typeServer`). The page
 * that mounts such a Shell may keep them itself and say so with {@link setDetailsHost}: the Share panel then has a
 * Settings page that shows them and saves through the page's callbacks. Without it, such a Shell has no such page. Only
 * the mounting page can set them: they are callbacks in this module, never a message a framed editor or an artifact
 * could send. Pure apart from its small store, so it runs under `node --test`.
 */

import type { ThumbnailViewRequest } from '@openartifactsai/protocol';
import { create } from 'zustand';

/** The thumbnail the page shows now. */
export interface DetailsShown {
  /** An address an `<img>` loads (`data:`, `blob:`, a URL), or null for none. */
  thumbnail: string | null;
  /** Whether it was picked in Edit thumbnail: Use original then goes back to the page's own. */
  thumbnailPicked: boolean;
}

/** How the page keeps the details. Each part it leaves out is left out of the Settings page. */
export interface DetailsHost extends Partial<DetailsShown> {
  /** Keeps a new title (trimmed, 1 to 200 characters). A doc's title is its page's, renamed there whatever this says. */
  rename?(title: string): void | Promise<void>;
  /** Keeps a picked thumbnail (a 1200×630 JPEG `data:` URL), or with null goes back to the page's own; resolves to what shows now. */
  pickThumbnail?(picture: string | null): DetailsShown | Promise<DetailsShown>;
  /** A PNG of the page's current view at that size (CSS pixels) and place (`hash`): Take screenshot. */
  viewPicture?(request: Omit<ThumbnailViewRequest, 'id'>): Promise<Blob>;
}

interface DetailsHostStore extends DetailsShown {
  host: DetailsHost | null;
  /** The title last saved through the page; null: the boot's. */
  title: string | null;
}

export const useDetailsHost = create<DetailsHostStore>()(() => ({ host: null, title: null, thumbnail: null, thumbnailPicked: false }));

/**
 * Says how the page keeps the artifact's details, or with null that it does not. Called by the page that mounts the
 * Shell, before or after it renders; called again, it replaces what was set. No effect on a Shell with a Library.
 */
export function setDetailsHost(host: DetailsHost | null): void {
  useDetailsHost.setState({ host, title: null, thumbnail: host?.thumbnail ?? null, thumbnailPicked: !!host?.thumbnailPicked });
}

/** What the Settings page may change: the title, the thumbnail, and whether Take screenshot can make one. */
export interface DetailsRights {
  title: boolean;
  thumbnail: boolean;
  view: boolean;
}

/** What decides {@link detailsRights}. */
export interface DetailsAsked {
  /** A type server's own Shell (no Library behind it). */
  typeServer: boolean;
  /** The person may edit the artifact. */
  mayEdit: boolean;
  /** A cloud host: it keeps the title, and no thumbnail. */
  cloud: boolean;
  /** A doc: its page renames it. */
  docs: boolean;
  /** The doc's page offers its rename. */
  docRenames: boolean;
  host: DetailsHost | null;
}

/**
 * What the person may change on the Settings page, or null for no title and thumbnail there. With a Library: the title (a doc's
 * when its page renames it) and, on this computer, the thumbnail. A type server's own Shell: what the page that mounts
 * it keeps ({@link setDetailsHost}), nothing without it.
 */
export function detailsRights(asked: DetailsAsked): DetailsRights | null {
  if (!asked.mayEdit) return null;
  if (!asked.typeServer) return { title: !asked.docs || asked.docRenames, thumbnail: !asked.cloud, view: true };
  const host = asked.host;
  if (!host) return null;
  const rights = { title: asked.docs ? asked.docRenames : !!host.rename, thumbnail: !!host.pickThumbnail, view: !!host.pickThumbnail && !!host.viewPicture };
  return rights.title || rights.thumbnail ? rights : null;
}

/** Saves the title through the page. */
export async function hostRename(title: string): Promise<void> {
  const { host } = useDetailsHost.getState();
  if (!host?.rename) throw new Error('The title is not kept here.');
  await host.rename(title);
  useDetailsHost.setState({ title });
}

/** Saves the thumbnail through the page (null: its own again). */
export async function hostPickThumbnail(picture: string | null): Promise<void> {
  const { host } = useDetailsHost.getState();
  if (!host?.pickThumbnail) throw new Error('The thumbnail is not kept here.');
  const shown = await host.pickThumbnail(picture);
  useDetailsHost.setState({ thumbnail: shown.thumbnail ?? null, thumbnailPicked: !!shown.thumbnailPicked });
}

/** A picture of the current view, from the page. */
export async function hostViewPicture(request: Omit<ThumbnailViewRequest, 'id'>): Promise<Blob> {
  const { host } = useDetailsHost.getState();
  if (!host?.viewPicture) throw new Error('No picture of the view here.');
  return host.viewPicture(request);
}
