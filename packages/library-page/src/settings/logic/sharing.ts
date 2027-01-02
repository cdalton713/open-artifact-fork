/**
 * Settings → Sharing, as logic: what a site offers in a few words, which sites can be the default, when "Share new
 * artifacts automatically" can be on, what turning a site off asks first, whether a site is turned off by this
 * computer's setup, and what the add dialog says of an address. It reads the daemon's `sites` answer (`SitesView`) as it is. No DOM, no store, so it runs under
 * `node --test`.
 */

import { LOCAL_SITE, OFFICIAL_SITE, type ShareRole, type SiteCaps, type SiteLock, type SiteProbe, type SitesView, type SiteView, type SyncMode } from '@openartifactsai/protocol';
import type { Say } from './usage.ts';

const ROLE_WORD: Record<ShareRole, 'sharingRoleView' | 'sharingRoleComment' | 'sharingRoleEdit'> = {
  viewer: 'sharingRoleView',
  commenter: 'sharingRoleComment',
  editor: 'sharingRoleEdit',
};
const ROLE_ORDER: readonly ShareRole[] = ['viewer', 'commenter', 'editor'];

/** Roles in their order (view, comment, edit), in words, joined. */
function rolesText(roles: readonly ShareRole[], say: Say): string {
  return ROLE_ORDER.filter((role) => roles.includes(role))
    .map((role) => say(ROLE_WORD[role]))
    .join(say('sharingListSep'));
}

/** What a lock (`upcoming`, `upgrade`) names that the site does not offer yet, in words; '' when nothing. */
function lockText(lock: SiteLock, caps: SiteCaps, say: Say): string {
  const has = new Set([...(caps.snapshot?.roles ?? []), ...(caps.live?.roles ?? [])]);
  const access = new Set([...(caps.snapshot?.access ?? []), ...(caps.live?.access ?? [])]);
  const pieces: string[] = [];
  const roles = (lock.roles ?? []).filter((role) => !has.has(role));
  if (roles.length) pieces.push(rolesText(roles, say));
  else if (lock.live && !caps.live) pieces.push(say('sharingLockLive'));
  if (lock.people && !caps.live?.people?.length && !caps.snapshot?.people?.length) pieces.push(say('sharingLockPeople'));
  for (const level of lock.access ?? []) {
    if (access.has(level)) continue;
    pieces.push(say(level === 'public' ? 'sharingAccessPublic' : level === 'restricted' ? 'sharingAccessRestricted' : 'sharingAccessLink'));
  }
  return pieces.join(say('sharingListSep'));
}

/**
 * What a site offers, in a few words, each a piece the page joins with " · ": `Read-only snapshots`, `Collaboration:
 * view, comment, edit`, then what is coming and what a paid upgrade adds. This computer's network has
 * its own line. Empty when the site offers nothing (its `problem` says why).
 */
export function siteOffers(site: Pick<SiteView, 'id' | 'caps'>, say: Say): string[] {
  if (site.id === LOCAL_SITE) return [say('sharingLocalOffers')];
  const { caps } = site;
  const pieces: string[] = [];
  if (caps.live) pieces.push(say('sharingLive', { roles: rolesText(caps.live.roles, say) }));
  if (caps.snapshot) {
    const roles = caps.snapshot.roles;
    pieces.push(roles.length === 1 && roles[0] === 'viewer' ? say('sharingSnapshotReadOnly') : say('sharingSnapshot', { roles: rolesText(roles, say) }));
  }
  const upcoming = caps.upcoming ? lockText(caps.upcoming, caps, say) : '';
  if (upcoming) pieces.push(say('sharingUpcoming', { what: upcoming }));
  const upgrade = caps.upgrade ? lockText(caps.upgrade, caps, say) : '';
  if (upgrade) pieces.push(say('sharingUpgrade', { what: upgrade }));
  return pieces;
}

/** A site's host, for the list (`artifacts.acme.com`); '' for this computer's network. */
export function siteHost(site: Pick<SiteView, 'url'>): string {
  if (!site.url) return '';
  try {
    return new URL(site.url).host;
  } catch {
    return site.url;
  }
}

/** An account as a line names it: its name, and its email when that says more. */
const accountName = (account: { name: string; email?: string }): string => (account.email && account.email !== account.name ? `${account.name} (${account.email})` : account.name || account.email || '');

/** Whether a site shares both ways (the version I update, and live). */
const twoWays = (site: Pick<SiteView, 'caps'>): boolean => !!site.caps.snapshot && !!site.caps.live;

/**
 * Who this computer is signed in as on a site, in words: one line per way when the site has both and the two accounts
 * differ (or only one way is signed in: that way is named); else one line; "Not signed in" when neither. Empty for this
 * computer's network.
 */
export function accountLines(site: Pick<SiteView, 'id' | 'account' | 'accounts' | 'caps' | 'signedIn'>, say: Say): string[] {
  if (site.id === LOCAL_SITE) return [];
  const snapshot = site.accounts?.snapshot ? accountName(site.accounts.snapshot) : '';
  const live = site.accounts?.live ? accountName(site.accounts.live) : '';
  const named = (sync: SyncMode, name: string): string => say(sync === 'snapshot' ? 'sharingSignedInSnapshot' : 'sharingSignedInLive', { name });
  if (snapshot && live) return snapshot === live ? [say('sharingSignedInAs', { name: snapshot })] : [named('snapshot', snapshot), named('live', live)];
  if (twoWays(site) && (snapshot || live)) return [snapshot ? named('snapshot', snapshot) : named('live', live)];
  const one = snapshot || live || (site.account ? accountName(site.account) : '');
  return [one ? say('sharingSignedInAs', { name: one }) : say('sharingSignedOut')];
}

/**
 * On a site with both ways that this computer is signed in to for one way only: the other way, which is signed in on
 * its own (its own approval, at the Link endpoint for live where the site keeps live artifacts elsewhere), and the host
 * that approval is at. `null` otherwise.
 */
export function secondSignIn(site: Pick<SiteView, 'id' | 'url' | 'liveUrl' | 'caps' | 'signedIn' | 'enabled' | 'state'>): { sync: SyncMode; host: string } | null {
  if (site.id === LOCAL_SITE || !site.enabled || site.state === 'unsupported' || !twoWays(site)) return null;
  const has = (sync: SyncMode) => site.signedIn.includes(sync);
  if (has('snapshot') === has('live')) return null;
  const sync: SyncMode = has('snapshot') ? 'live' : 'snapshot';
  return { sync, host: signInHost(site, sync) };
}

/** The host a sign-in for `sync` is approved at: the Link endpoint for live where the site has one of its own. */
export function signInHost(site: Pick<SiteView, 'url' | 'liveUrl'>, sync: SyncMode | null | undefined): string {
  return siteHost({ url: sync === 'live' ? (site.liveUrl ?? site.url) : site.url });
}

/** Whether removing the site turns automatic sharing off: it is the default site and new artifacts go to it by themselves. */
export const removeTurnsAutoOff = (view: Pick<SitesView, 'autoShare' | 'defaultSite'>, site: Pick<SiteView, 'id' | 'isDefault'>): boolean =>
  view.autoShare === 'auto' && (site.isDefault || view.defaultSite === site.id);

/** The official site turned off by this computer's install preset: shown off, and it cannot be turned on here. */
export const offByPreset = (site: Pick<SiteView, 'id' | 'preset' | 'enabled'>): boolean => site.id === OFFICIAL_SITE && site.preset === true && !site.enabled;

/** Whether a site can be shared to at all: on the web, turned on, and offering snapshots or live artifacts. */
export const canShareTo = (site: Pick<SiteView, 'id' | 'enabled' | 'caps' | 'state'>): boolean =>
  site.id !== LOCAL_SITE && site.enabled && site.state !== 'unsupported' && !!(site.caps.snapshot || site.caps.live);

/** The sites the Default site menu offers: those that can be shared to, and the default it has now whatever it is. */
export function defaultChoices(view: Pick<SitesView, 'sites' | 'defaultSite'>): SiteView[] {
  return view.sites.filter((site) => canShareTo(site) || (site.id === view.defaultSite && site.id !== LOCAL_SITE));
}

/**
 * The site the daemon takes as the default when the person has chosen none: the official site while it is on, else the
 * only added site that is on, else none. "None" in the menu means something only when this is null: otherwise the
 * daemon goes on using this one.
 */
export function fallbackDefault(view: Pick<SitesView, 'sites'>): string | null {
  const official = view.sites.find((site) => site.id === OFFICIAL_SITE);
  if (official?.enabled) return OFFICIAL_SITE;
  const added = view.sites.filter((site) => !site.builtin && site.enabled);
  return added.length === 1 ? added[0]!.id : null;
}

/** Whether the Default site menu offers "None": when there is no default now, or choosing none would leave none. */
export const offersNone = (view: Pick<SitesView, 'sites' | 'defaultSite'>): boolean => view.defaultSite === null || fallbackDefault(view) === null;

/** Why "Share new artifacts automatically" cannot be on now; null when it can. */
export type AutoShareBlock = 'webOff' | 'noDefault' | 'notLive';

/** The automatic sharing switch: whether it is on, whether it can be turned on, and why not. */
export interface AutoShareState {
  on: boolean;
  /** The switch cannot be touched: it is off and cannot be turned on. One that is on can always be turned off. */
  disabled: boolean;
  block: AutoShareBlock | null;
  /** The default site's name, for the words of `notLive`. */
  site: string;
}

/** Automatic sharing goes to the default site, and only to one that shares `live` (the daemon's rule). */
export function autoShareOf(view: Pick<SitesView, 'enabled' | 'sites' | 'defaultSite' | 'autoShare'>): AutoShareState {
  const on = view.autoShare === 'auto';
  const site = view.sites.find((s) => s.id === view.defaultSite) ?? null;
  const block: AutoShareBlock | null = !view.enabled ? 'webOff' : !site ? 'noDefault' : !site.caps.live ? 'notLive' : null;
  return { on, disabled: !on && block !== null, block, site: site?.name ?? '' };
}

/** What turning a site off asks first. */
export interface TurnOffPlan {
  site: SiteView;
  /** How many artifacts of this computer are shared there now: the person chooses to hide it only, or stop them too. */
  shared: number;
  /** It is the default site now. */
  isDefault: boolean;
  /** The sites the person picks the next default from (it being the default); empty: there will be none. */
  nextDefaults: SiteView[];
  /** It is the default, no other can be, and automatic sharing is on: that stops. */
  autoStops: boolean;
  /** Anything to ask: shares there, or it is the default. Otherwise it is turned off at once. */
  ask: boolean;
}

/** What turning the site `id` off asks first; null for a site that cannot be turned off (this network, or unknown). */
export function turnOffPlan(view: Pick<SitesView, 'sites' | 'defaultSite' | 'autoShare'>, id: string): TurnOffPlan | null {
  const site = view.sites.find((s) => s.id === id);
  if (!site || site.id === LOCAL_SITE) return null;
  const isDefault = view.defaultSite === site.id || site.isDefault;
  const nextDefaults = isDefault ? view.sites.filter((s) => s.id !== site.id && canShareTo(s)) : [];
  return {
    site,
    shared: site.shared,
    isDefault,
    nextDefaults,
    autoStops: isDefault && nextDefaults.length === 0 && view.autoShare === 'auto',
    ask: site.shared > 0 || isDefault,
  };
}

/** The address the person typed, as an address: `https://` put before a bare host. */
export function siteAddressOf(typed: string): string {
  const text = typed.trim();
  if (!text) return '';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
}

/**
 * Whether a refused address may be tried again over plain http with the person's word (`insecureHttp`): it is plain
 * http to somewhere other than this computer. The daemon still decides; this only offers the question it asks for.
 */
export function mayAskPlainHttp(address: string): boolean {
  try {
    const url = new URL(address);
    if (url.protocol !== 'http:') return false;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    return !(host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host));
  } catch {
    return false;
  }
}

/** Whether the host of `address` is a subdomain of the host of `parent` (host names, ports aside): `app.open-artifacts.ai` of `open-artifacts.ai`. */
export function onSubdomainOf(address: string, parent: string | null): boolean {
  if (!parent) return false;
  try {
    const host = new URL(address).hostname.toLowerCase();
    const base = new URL(parent).hostname.toLowerCase();
    return !!base && host.endsWith(`.${base}`);
  } catch {
    return false;
  }
}

/**
 * What the add dialog's review says of an address it read (`sites.probe`), with the sites this computer has:
 *
 * - `officialLive`: the address is the official site's live origin (its `liveUrl`), which this computer has already as
 *   part of the official site. `signedIn`: signed in there for live already; else the dialog offers that sign-in.
 * - `known`: this computer has the site already, under `name`.
 * - `officialHost`: an address this computer does not have, on a subdomain of the official site's host. It is added as
 *   a site of its own; the daemon takes it as the official site's once the official site names it as its live origin.
 * - `new`: any other address.
 */
export type AddSiteCase =
  | { kind: 'new' }
  | { kind: 'known'; name: string }
  | { kind: 'officialLive'; official: SiteView; signedIn: boolean }
  | { kind: 'officialHost'; official: SiteView };

/** The add dialog's case for `probe` (see {@link AddSiteCase}); `view`: the sites, `null` when they could not be read. */
export function addSiteCase(probe: Pick<SiteProbe, 'url' | 'known'>, view: Pick<SitesView, 'sites'> | null): AddSiteCase {
  const official = view?.sites.find((site) => site.id === OFFICIAL_SITE && site.builtin) ?? null;
  if (probe.known) {
    const usable = official && official.enabled && official.state !== 'unsupported';
    if (probe.known === OFFICIAL_SITE && usable && official.liveUrl && official.liveUrl === probe.url) {
      return { kind: 'officialLive', official, signedIn: official.signedIn.includes('live') };
    }
    return { kind: 'known', name: probe.known };
  }
  if (official && onSubdomainOf(probe.url, official.url)) return { kind: 'officialHost', official };
  return { kind: 'new' };
}

/** Whether the add dialog's "Make this the default site" starts checked: there is no default site, or it is this network. */
export const defaultOnAdd = (view: Pick<SitesView, 'defaultSite'> | null): boolean => !!view && (view.defaultSite === null || view.defaultSite === LOCAL_SITE);
