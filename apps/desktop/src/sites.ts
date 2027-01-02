import { LOCAL_SITE, siteOrigin, type SiteView, type SitesView } from '@openartifactsai/protocol';
/**
 * The sites of the daemon's `GET sites` (the same list as Settings → Sharing and the Share panel), as this process
 * uses them: which origins a site tab may load, and what "Open site" does for one site. Pure: the tests check it
 * without Electron.
 *
 * A site's **live address** is where its live artifacts are, the page a tab shows: its `liveUrl` (the Link endpoint,
 * when it is another origin than the site's own address), else its own `url` when it offers live artifacts (`caps.live`)
 * or this computer is signed in there for them. Only `https`, or plain `http` on this computer (a site run here while
 * developing): `siteOrigin`. A site that offers snapshots only has none.
 *
 * "Open site" (`window.desktop.sites.open(id)`) names a site by its id, never by an address: the main process reads the
 * list again and opens what the list says.
 * - An enabled site with a live address: a site tab of it (the servers' partition: no preload, no daemon channel).
 * - An enabled site without one: its `account_url` when it names one, else its own `url`, in the system browser;
 *   `https` only (or loopback `http`), with no user or password in it. An `account_url` that is not such an address
 *   is refused (the site's own address is not tried instead).
 * - This network (`local`, no page of its own), a site that is turned off, and an id the list does not have: refused.
 *
 * The origins a site tab may load (`siteTabOrigins`): the live address of each enabled site. A snapshot-only site's
 * address is never among them: it opens in the system browser.
 */

/** What a site's live address is read from. */
export type LiveSite = Pick<SiteView, 'id' | 'url' | 'liveUrl' | 'enabled'> & Partial<Pick<SiteView, 'caps' | 'signedIn'>>;

/** A site's live address (an origin), or null when it offers no live artifacts here (see the module comment). */
export function liveOrigin(site: LiveSite | null | undefined): string | null {
  if (!site || site.id === LOCAL_SITE) return null;
  if (site.liveUrl) return siteOrigin(site.liveUrl);
  const live = !!site.caps?.live || (Array.isArray(site.signedIn) && site.signedIn.includes('live'));
  return live ? siteOrigin(site.url) : null;
}

/** The sites of a `GET sites` answer, as a list (an answer that is not one is none). */
const sitesOf = (view: Pick<SitesView, 'sites'> | null | undefined): SiteView[] => (Array.isArray(view?.sites) ? view.sites : []);

/** The live addresses of the enabled sites of a `GET sites` answer: the origins a site tab may load. */
export function siteTabOrigins(view: Pick<SitesView, 'sites'> | null | undefined): string[] {
  const origins: string[] = [];
  for (const site of sitesOf(view)) {
    if (site?.enabled !== true) continue;
    const origin = liveOrigin(site);
    if (origin) origins.push(origin);
  }
  return [...new Set(origins)];
}

/**
 * Whether each enabled site's live address can be reached (its `state` is not `offline`), by origin: what a site
 * tab's site is checked against (`tabs.serversChanged`) besides the Link remotes.
 */
export function siteReachable(view: Pick<SitesView, 'sites'> | null | undefined): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const site of sitesOf(view)) {
    if (site?.enabled !== true) continue;
    const origin = liveOrigin(site);
    if (origin && !out.has(origin)) out.set(origin, site.state !== 'offline');
  }
  return out;
}

/** An address for the system browser: `https`, or `http` on this computer, with no user or password; else null. */
export function siteBrowserAddress(address: unknown): string | null {
  if (typeof address !== 'string' || !address.trim()) return null;
  if (!siteOrigin(address)) return null;
  try {
    return new URL(address.trim()).href;
  } catch {
    return null;
  }
}

/** What "Open site" does for one site (see the module comment). */
export type SiteOpening =
  | { action: 'tab'; id: string; name: string; origin: string }
  | { action: 'external'; id: string; url: string }
  | { action: 'refuse'; error: string };

/** What "Open site" does for the site `id` of a `GET sites` answer. */
export function siteOpening(view: Pick<SitesView, 'sites'> | null | undefined, id: unknown): SiteOpening {
  if (typeof id !== 'string' || !id) return { action: 'refuse', error: 'not a site' };
  if (id === LOCAL_SITE) return { action: 'refuse', error: 'this network has no page of its own' };
  const site = sitesOf(view).find((entry) => entry?.id === id);
  if (!site) return { action: 'refuse', error: `no site called ${id}` };
  if (site.enabled !== true) return { action: 'refuse', error: `${id} is turned off` };
  const origin = liveOrigin(site);
  if (origin) return { action: 'tab', id: site.id, name: typeof site.name === 'string' && site.name ? site.name : site.id, origin };
  // The account page when the site names one (an address that is not acceptable is refused, never passed over),
  // else the site's own address.
  const url = site.account_url !== undefined && site.account_url !== null ? siteBrowserAddress(site.account_url) : siteBrowserAddress(site.url);
  if (url) return { action: 'external', id: site.id, url };
  return { action: 'refuse', error: `${id} has no address to open` };
}
