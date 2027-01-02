// The site switcher in the library's heading, as logic: what its button says and the rows of its panel, from the
// daemon's `GET sites` (the same answer as Settings → Sharing). There is no "current site": the library is always this
// computer's. Switching is choosing the default site, where a share goes when no site is named. No DOM, so it runs
// under `node --test`.
import { LOCAL_SITE, type SitesView, type SiteView } from '@openartifactsai/protocol';
import { canShareTo, siteHost } from '@openartifactsai/library-page/settings';

/** A site that is not ready, as the small dot beside it says: signed out, not reachable, or of no use here. */
export type SiteDot = 'signed_out' | 'offline' | 'unsupported' | null;

/** The dot of a site: none for this network or a site that is ready. */
export const dotOf = (site: Pick<SiteView, 'id' | 'state'>): SiteDot => (site.id === LOCAL_SITE || site.state === 'ready' ? null : site.state);

/** The default site: the daemon's `defaultSite`, when it is a site on the web that is listed and on. */
export function defaultSiteOf(view: Pick<SitesView, 'sites' | 'defaultSite'> | null): SiteView | null {
  if (!view?.defaultSite || view.defaultSite === LOCAL_SITE) return null;
  return view.sites.find((site) => site.id === view.defaultSite && site.enabled) ?? null;
}

/** The button: the default site, or none (new artifacts stay on this computer until shared to a site chosen then). */
export interface SwitcherButton {
  /** The default site; `null`: none. */
  site: SiteView | null;
  dot: SiteDot;
}

/** The button, from the sites; `null` while they have not been read. */
export function switcherButton(view: SitesView | null): SwitcherButton | null {
  if (!view) return null;
  const site = defaultSiteOf(view);
  return { site, dot: site ? dotOf(site) : null };
}

/** The button's words: what it shows, and its longer label. `say` is the app's words. */
export function buttonWords(button: SwitcherButton | null, say: (key: string, params?: Record<string, string>) => string): { text: string; label: string } {
  if (!button) return { text: say('sites.title'), label: say('sites.title') };
  if (!button.site) return { text: say('sites.onlyHere'), label: say('sites.buttonNone') };
  const name = button.site.name;
  const state = button.dot ? say(`sites.state.${button.dot}`) : '';
  return { text: name, label: [say('sites.button', { name }), state].filter(Boolean).join(' · ') };
}

/**
 * What clicking a row does: `none` clears the default (this network's row: only on this computer), `default` makes the
 * site the default, `signin` signs this computer in first and then makes it the default; `null`: nothing (it is the
 * default already, or it cannot be one).
 */
export type RowPick = 'none' | 'default' | 'signin' | null;

/** One row of the panel. */
export interface SwitcherRow {
  site: SiteView;
  /** This computer's network: "Only on this computer". */
  local: boolean;
  host: string;
  /** What it offers, as one badge: live collaboration, or snapshots; `null`: neither (or this network). */
  offers: 'live' | 'snapshot' | null;
  /** It is the default (this network's row: there is none). */
  checked: boolean;
  pick: RowPick;
  /** It has an Open button: every site but this network. */
  open: boolean;
  dot: SiteDot;
}

/** The panel's rows: every site that is on, in the daemon's order (this network first). */
export function switcherRows(view: SitesView): SwitcherRow[] {
  const chosen = defaultSiteOf(view);
  return view.sites
    .filter((site) => site.enabled)
    .map((site) => {
      const local = site.id === LOCAL_SITE;
      const checked = local ? chosen === null : chosen?.id === site.id;
      const pick: RowPick = checked ? null : local ? 'none' : !canShareTo(site) ? null : site.account ? 'default' : 'signin';
      return {
        site,
        local,
        host: siteHost(site),
        offers: local ? null : site.caps.live ? 'live' : site.caps.snapshot ? 'snapshot' : null,
        checked,
        pick,
        open: !local,
        dot: dotOf(site),
      };
    });
}
