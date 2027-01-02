/**
 * A site's artifact inside a portal's frame. The site lets a listed portal (`OA_FRAME_ANCESTORS`) frame artifacts and
 * nothing else: its library and sign-in refuse every frame, so going there in place would leave a browser error page.
 */

type Win = Pick<Window, 'open' | 'location'> & { parent: unknown };

/** Whether this Shell shows a site's artifact (`boot.cloud`) in a portal's frame. */
export function inPortal(cloud: unknown, win: Win = window): boolean {
  return !!cloud && win.parent !== win;
}

/** Goes to another page of the site (the library, sign-in): in a new tab from a portal, else in this one. */
export function goToSite(href: string, cloud: unknown, win: Win = window): void {
  if (inPortal(cloud, win)) win.open(href, '_blank', 'noopener');
  else win.location.assign(href);
}

/**
 * The origins to address a message for the portal to: the parent's own when the browser names it and the site lists
 * it. Otherwise every listed one, and the browser delivers only to the one that matches.
 */
export function portalTargets(portals: readonly string[] | undefined, parent: string | undefined): readonly string[] {
  if (!portals) return [];
  return parent !== undefined && portals.includes(parent) ? [parent] : portals;
}
