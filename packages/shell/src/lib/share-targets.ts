/**
 * The Share panel's site cards, as data: from what the daemon says of an artifact's shares (`GET shares`, the protocol's
 * `SharesView`) to what each card shows. Pure: no DOM, no store, so it runs under `node --test`.
 *
 * Every card has the same blocks (people with access, general access, links, content, footer); whether a block is
 * drawn, and which of its options can be used and why not, is read from the site's `SiteCaps` and the card's
 * `ShareTarget` only, never from which site it is. A site that starts offering something needs no new panel.
 */

import {
  LOCAL_SITE,
  OFFICIAL_SITE,
  OFFICIAL_SITE_URL,
  SHARE_ROLES_WIDEST_FIRST,
  accessStanding,
  roleStanding,
  syncModesOf,
  syncStanding,
  type GeneralAccess,
  type OptionStanding,
  type ShareLiveDetail,
  type ShareRole,
  type ShareSiteView,
  type ShareTargetSummary,
  type SharesView,
  type ShareView,
  type SiteView,
  type SyncMode,
} from '@openartifactsai/protocol';
import type { MessageKey } from './i18n.ts';
import { hostLabel, type Said, type SyncView } from './publish.ts';

/** The order the access levels are offered in. */
const ACCESS_ORDER: readonly GeneralAccess[] = ['restricted', 'link', 'public'];

/** The card of this computer's own network. */
export function isLocal(card: Pick<ShareSiteView, 'site'>): boolean {
  return card.site.id === LOCAL_SITE;
}

// ---- the way a card shares ------------------------------------------------------------------------------------------

/**
 * The {@link SyncMode} a card is drawn for: its share's; else, before it is shared, the one the person picked (when the
 * site has it), else the first the site offers now, else the first it has at all. `null`: it has none.
 */
export function cardSync(card: Pick<ShareSiteView, 'site' | 'target' | 'offers'>, picked?: SyncMode | null): SyncMode | null {
  if (isLocal(card)) return 'live';
  if (card.target) return card.target.sync;
  const modes = syncModesOf(card.site.caps);
  if (picked && (modes.includes(picked) || syncStanding(card.site.caps, picked) !== 'unavailable')) return picked;
  return card.offers[0] ?? modes[0] ?? null;
}

/** One side of the choice between the two ways of sharing ({@link syncOptions}). */
export interface SyncOption {
  sync: SyncMode;
  standing: OptionStanding;
  /** It can be picked. */
  usable: boolean;
  /** Why not, when it cannot. */
  reason: MessageKey | null;
  /** `upgrade`: the site's page to do it on. */
  upgradeUrl: string | null;
}

/**
 * The choice at the top of a card between "the version I update" (`snapshot`) and "live", for a site that has both
 * (or offers one and names the other as coming or on another plan); `null` for every other site. Snapshot first.
 */
export function syncOptions(card: Pick<ShareSiteView, 'site'>): SyncOption[] | null {
  if (isLocal(card)) return null;
  const caps = card.site.caps;
  const options = (['snapshot', 'live'] as const).map((sync): SyncOption => {
    const standing = syncStanding(caps, sync);
    return {
      sync,
      standing,
      usable: standing === 'available',
      reason: standing === 'available' ? null : standingReason(standing, sync),
      upgradeUrl: standing === 'upgrade' ? (caps.upgrade?.url ?? null) : null,
    };
  });
  const shown = options.filter((option) => option.standing === 'available' || option.standing === 'upgrade' || option.standing === 'upcoming');
  return shown.length === 2 && shown.some((option) => option.usable) ? shown : null;
}

/** Switching a shared artifact from one way to the other asks first when it makes the site's copy the original. */
export function switchAsks(from: SyncMode | null, to: SyncMode): boolean {
  return from === 'snapshot' && to === 'live';
}

// ---- why an option is not there -------------------------------------------------------------------------------------

/** What a greyed option says, by why it cannot be used. `sync`: the way the card shares now. */
export function standingReason(standing: OptionStanding, sync: SyncMode | null): MessageKey | null {
  switch (standing) {
    case 'available':
      return null;
    case 'upcoming':
      return 'shareSoon';
    case 'upgrade':
      return 'sharePaid';
    case 'other_sync':
      return sync === 'snapshot' ? 'shareNeedsLive' : 'shareNeedsSnapshot';
    case 'unavailable':
      return 'shareNotOffered';
  }
}

// ---- live shares: where their access is changed ----------------------------------------------------------------------

/**
 * Where a live share's access is changed: `here` (this panel, through `shares.settings`), `reconnect` (here once the
 * person connects this computer again), or `site` (only on the site's own page). A daemon that does not say is `site`;
 * `here` without the site's sharing state to draw is `site` too. `null`: not a live share on the web.
 */
export function manageMode(card: Pick<ShareSiteView, 'site' | 'target' | 'manage' | 'sharing'>): 'here' | 'reconnect' | 'site' | null {
  if (isLocal(card) || card.target?.sync !== 'live') return null;
  if (card.manage === 'here') return card.sharing ? 'here' : 'site';
  if (card.manage === 'reconnect') return 'reconnect';
  return 'site';
}

// ---- general access -------------------------------------------------------------------------------------------------

/** The general-access levels a card's select offers: exactly the ones the site offers for `sync`, in a fixed order. */
export function accessChoices(card: Pick<ShareSiteView, 'site'>, sync: SyncMode | null): GeneralAccess[] {
  if (!sync) return [];
  return ACCESS_ORDER.filter((access) => accessStanding(card.site.caps, sync, access) === 'available');
}

/**
 * The card's general access now: on this network, whether it is open to it; on a site with its sharing state here,
 * that; else the share's own. Before anything is shared: what it would start as (`link`, as a first share does).
 */
export function currentAccess(card: Pick<ShareSiteView, 'site' | 'target' | 'local' | 'sharing' | 'manage'>): GeneralAccess {
  if (isLocal(card)) return card.local?.lan ? 'link' : 'restricted';
  if (manageMode(card) === 'here' && card.sharing?.cloud) return card.sharing.cloud.access;
  return card.target?.access ?? 'link';
}

// ---- links ----------------------------------------------------------------------------------------------------------

/** One role's row in a card's links. */
export interface LinkLine {
  role: ShareRole;
  standing: OptionStanding;
  /** The site offers it now. */
  usable: boolean;
  /** Its link is on (a usable role of a share). */
  on: boolean;
  url: string | null;
  /** What can be done with it. */
  copy: boolean;
  toggle: boolean;
  reset: boolean;
  /** Before it is shared: the link comes once it is. */
  later: boolean;
  /** Why it cannot be used, when it cannot. */
  reason: MessageKey | null;
  /** `upgrade`: the site's page to upgrade on. */
  upgradeUrl: string | null;
}

/**
 * The sharing state a card's people, access and links are drawn from and changed through: this network's, or a live
 * site's when this computer may change it there (`manage: 'here'`). `null` for every other card.
 */
export function editableView(card: Pick<ShareSiteView, 'site' | 'target' | 'local' | 'sharing' | 'manage'>): ShareView | null {
  if (isLocal(card)) return card.local ?? null;
  return manageMode(card) === 'here' ? (card.sharing ?? null) : null;
}

/**
 * A card's link rows, widest role first. A role the site offers for `sync` is usable: copy it (and, where this panel
 * changes the share, turn it on or off and reset it). One it does not offer is greyed with why ({@link standingReason}).
 */
export function linkLines(card: Pick<ShareSiteView, 'site' | 'target' | 'local' | 'sharing' | 'manage'>, sync: SyncMode | null): LinkLine[] {
  if (!sync) return [];
  const editable = editableView(card);
  const mode = manageMode(card);
  return SHARE_ROLES_WIDEST_FIRST.map((role): LinkLine => {
    const standing = isLocal(card) ? 'available' : roleStanding(card.site.caps, sync, role);
    const base: LinkLine = {
      role,
      standing,
      usable: standing === 'available',
      on: false,
      url: null,
      copy: false,
      toggle: false,
      reset: false,
      later: false,
      reason: standingReason(standing, sync),
      upgradeUrl: standing === 'upgrade' ? (card.site.caps.upgrade?.url ?? null) : null,
    };
    if (standing !== 'available') return base;
    if (editable) {
      const link = editable.links[role];
      if (!link) return { ...base, usable: false, standing: 'unavailable', reason: 'shareNotOffered' };
      return { ...base, on: link.on, url: link.url ?? null, copy: link.on && !!link.url, toggle: true, reset: true };
    }
    const target = card.target;
    if (!target) return { ...base, later: true };
    if (target.sync === 'snapshot') {
      // A snapshot has one link, for the widest role it gives.
      const on = (target.role ?? 'viewer') === role && !!target.url;
      return { ...base, on, url: on ? target.url : null, copy: on };
    }
    // A live share whose links are changed elsewhere: as the daemon said them, to copy.
    const link = target.links?.[role];
    const on = !!link?.on;
    return { ...base, on, url: link?.url ?? null, copy: on && !!link?.url, later: mode === 'site' && !link };
  });
}

/** The links show while they let someone in: general access is not `restricted`. */
export function showsLinks(access: GeneralAccess): boolean {
  return access !== 'restricted';
}

// ---- the blocks of a card -------------------------------------------------------------------------------------------

/** Which blocks a card draws. */
export interface CardBlocks {
  /** The way it shares; `null`: the site offers nothing (see `refusal`). */
  sync: SyncMode | null;
  /** The site's sign-in comes first: this computer is not signed in there for `sync`. */
  signIn: boolean;
  /** Share… (or, on this network, Share) is offered. */
  start: boolean;
  /** Why it cannot be shared there at all, shown in the card. */
  refusal: { code: string; message: string } | null;
  /** People with access (the owner, members, guests). */
  people: boolean;
  /** General access. */
  access: boolean;
  /** The links (one per role). */
  links: boolean;
  /** The changes go through this panel (else the blocks are read-only). */
  editable: boolean;
  /** The content block: a snapshot's revision, or a live share's sync. */
  content: SyncMode | null;
  /** A live share whose access is set on the site: "Manage on the site". */
  manageOnSite: boolean;
  /** A live share this computer could manage once connected again. */
  reconnect: boolean;
  /** Stop sharing. */
  stop: boolean;
}

/** Whether this computer is signed in to the site for `sync`. */
export function signedInFor(site: Pick<SiteView, 'id' | 'signedIn' | 'state'>, sync: SyncMode | null): boolean {
  if (site.id === LOCAL_SITE) return true;
  if (!sync) return site.state === 'ready';
  return site.signedIn.includes(sync);
}

/** The blocks of one card, for the way it shares (`picked`: the person's choice before it is shared). */
export function blocksOf(card: ShareSiteView, picked?: SyncMode | null): CardBlocks {
  const sync = cardSync(card, picked);
  const target = card.target;
  const local = isLocal(card);
  const refusal = target ? null : (card.refusal ?? null);
  if (local) {
    const view = card.local ?? null;
    const usable = !card.refusal && !!view;
    return {
      sync: 'live',
      signIn: false,
      start: false,
      refusal: card.refusal ?? null,
      people: usable,
      access: usable,
      links: usable,
      editable: usable,
      content: null,
      manageOnSite: false,
      reconnect: false,
      stop: !!target,
    };
  }
  const mode = manageMode(card);
  const signedIn = signedInFor(card.site, sync);
  const hasCaps = !!sync && !!card.site.caps[sync];
  const access = target ? target.sync === 'snapshot' || mode === 'here' || mode === 'reconnect' : hasCaps && !refusal;
  const currentlyLinks = showsLinks(target ? currentAccess(card) : 'link');
  return {
    sync,
    signIn: !target && !signedIn && card.site.state !== 'unsupported' && hasCaps,
    start: !target && !!sync && card.offers.includes(sync) && signedIn,
    refusal: refusal && (signedIn || refusal.code !== 'unauthorized') ? refusal : null,
    people: !!target && mode === 'here',
    access,
    links: access && currentlyLinks,
    editable: mode === 'here',
    content: target ? target.sync : null,
    manageOnSite: mode === 'site',
    reconnect: mode === 'reconnect',
    stop: !!target,
  };
}

// ---- a card's one line, collapsed -----------------------------------------------------------------------------------

/** What a collapsed card says beside its name. */
export function cardSummary(card: ShareSiteView): Said {
  const target = card.target;
  if (isLocal(card)) {
    if (card.refusal) return { key: 'shareCardCannot' };
    const view = card.local;
    if (!view?.lan) return { key: 'onlyThisComputer' };
    const joined = view.guests?.length ?? 0;
    const links = SHARE_ROLES_WIDEST_FIRST.filter((role) => view.links[role]?.on).length;
    if (joined) return { key: joined === 1 ? 'shareCardJoinedOne' : 'shareCardJoined', vars: { count: joined, links } };
    return { key: links === 1 ? 'shareCardLinksOne' : 'shareCardLinks', vars: { count: links } };
  }
  if (target) {
    if (target.state === 'working') return { key: 'shareCardWorking' };
    if (target.state === 'failed') return { key: 'shareCardFailed' };
    if (target.sync === 'snapshot') return { key: 'shareCardSnapshot' };
    return { key: 'shareCardLive' };
  }
  if (card.site.state === 'offline') return { key: 'shareCardOffline' };
  if (card.site.state === 'unsupported') return { key: 'shareCardUnsupported' };
  if (card.site.state === 'signed_out') return { key: 'shareCardSignedOut' };
  return { key: 'shareCardNotShared' };
}

// ---- which cards are open -------------------------------------------------------------------------------------------

/**
 * Which cards are open, by site. The first time the panel has the view: the cards with a share; with none anywhere,
 * the default site's and this network's (where the panel always had its network sharing). After that a card that
 * becomes shared opens, and nothing closes by itself: what the person opened or closed stays so.
 */
export function openCards(previous: Readonly<Record<string, boolean>> | null, view: Pick<SharesView, 'sites'>): Record<string, boolean> {
  if (previous) {
    const next = { ...previous };
    for (const card of view.sites) if (card.target && next[card.site.id] === undefined) next[card.site.id] = true;
    return next;
  }
  const open: Record<string, boolean> = {};
  const shared = view.sites.filter((card) => card.target);
  if (shared.length) {
    for (const card of shared) open[card.site.id] = true;
    return open;
  }
  for (const card of view.sites) if (card.site.isDefault || isLocal(card)) open[card.site.id] = true;
  return open;
}

// ---- shares on turned-off sites ---------------------------------------------------------------------------------------

/** One "still shared on …" line under the cards. */
export interface LingeringLine {
  site: string;
  /** The site as the line names it. */
  name: string;
  url: string | null;
  sync: SyncMode;
}

/** The shares on sites turned off in the settings (and on addresses no site has any more), one line each. */
export function lingeringLines(view: Pick<SharesView, 'lingering'>): LingeringLine[] {
  return view.lingering
    .filter((card) => card.target)
    .map((card) => ({ site: card.site.id, name: siteName(card.site), url: card.target!.url, sync: card.target!.sync }));
}

/** A site's name as the panel shows it ("This network" is the panel's own word, `null` here). */
export function siteName(site: Pick<SiteView, 'id' | 'name' | 'url'>): string {
  if (site.id === LOCAL_SITE) return '';
  return site.name || (site.url ? hostLabel(site.url) : site.id);
}

// ---- the Share button's mark ----------------------------------------------------------------------------------------

/** One place the artifact is shared, for the Share button's mark and its tooltip. */
export interface SharePlace {
  site: string;
  /** The site's name; empty for this network (the panel's own word). */
  name: string;
  url: string | null;
}

/**
 * Where the artifact is shared, in the sites' order: the panel's view when it has one (every card with a share, then
 * the lingering ones), else the library's `shares`, else (an older daemon) the three older marks.
 */
export function sharePlaces(input: {
  view?: Pick<SharesView, 'sites' | 'lingering'> | null;
  summaries?: readonly ShareTargetSummary[] | null;
  network?: boolean;
  webShareUrl?: string | null;
  remoteUrl?: string | null;
}): SharePlace[] {
  if (input.view) {
    return [...input.view.sites, ...input.view.lingering]
      .filter((card) => card.target)
      .map((card) => ({ site: card.site.id, name: siteName(card.site), url: isLocal(card) ? null : card.target!.url }));
  }
  if (input.summaries) {
    return input.summaries.map((summary) => ({
      site: summary.site,
      name: summary.site === LOCAL_SITE ? '' : summary.site === OFFICIAL_SITE ? hostLabel(OFFICIAL_SITE_URL) : summary.site,
      url: summary.site === LOCAL_SITE ? null : summary.url,
    }));
  }
  const places: SharePlace[] = [];
  if (input.network) places.push({ site: LOCAL_SITE, name: '', url: null });
  if (input.webShareUrl) places.push({ site: OFFICIAL_SITE, name: hostLabel(input.webShareUrl), url: input.webShareUrl });
  if (input.remoteUrl) places.push({ site: 'remote', name: hostLabel(input.remoteUrl), url: input.remoteUrl });
  return places;
}

// ---- a live share's sync --------------------------------------------------------------------------------------------

/**
 * How a live share's sync stands, as the panel says it: signed out of the site (nothing moves until it is connected
 * again), the site unreachable, a failed sync, changes waiting, or up to date.
 */
export function liveSync(site: Pick<SiteView, 'signedIn' | 'state'>, detail: ShareLiveDetail): SyncView {
  const count = detail.pending.length;
  if (!site.signedIn.includes('live')) return { kind: 'signed_out', count };
  if (site.state === 'offline') return { kind: 'offline', count };
  if (detail.lastError) {
    if (detail.code === 'unreachable') return { kind: 'offline', count };
    if (detail.code === 'signed_out') return { kind: 'signed_out', count };
    return { kind: 'failed', error: detail.lastError, count };
  }
  if (count) return { kind: 'waiting', count };
  return { kind: 'in_sync', at: detail.lastSyncAt ?? detail.syncedAt };
}

// ---- an older daemon ------------------------------------------------------------------------------------------------

/**
 * Whether a failed `GET shares` means the daemon has no such route (one from before sites): the panel then shows its
 * older sections. An artifact the daemon does not know is a 404 too, with another message.
 */
export function sharesRouteMissing(error: { code: string; status: number; message: string }): boolean {
  return error.status === 404 && error.code === 'not_found' && /^No \/api\/open-artifacts?\.shares\b/.test(error.message);
}
