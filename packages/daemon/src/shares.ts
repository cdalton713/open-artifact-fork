/**
 * An artifact's shares on the sites (`sites.ts`), and the `shares.*` routes' work.
 *
 * Three drivers do the sharing; each wraps what was there before and adds nothing to it:
 *
 * - `local` (this computer's network): the type server's `/__open-artifacts/share`, kept in the artifact's
 *   `.sharing.json` (what `artifact.share` does);
 * - `snapshot` (a share service): `web-share.ts`, the record's `share`;
 * - `live` (a site connected through Link): `link.ts`, the record's `remote`.
 *
 * An artifact has at most one share of each protocol on the web: one live site (the record's `remote`) and one
 * snapshot (the record's `share`). Starting another on a second site is refused, naming the site it is on.
 */

import {
  LOCAL_SITE,
  OpenArtifactsError,
  SHARE_ROLES_WIDEST_FIRST,
  WEB_SHARE_DISABLED,
  accessStanding,
  artifactUrl,
  roleStanding,
  syncModesOf,
  type ArtifactRecord,
  type GeneralAccess,
  type OptionStanding,
  type ShareFacts,
  type ShareListed,
  type ShareRequest,
  type ShareRole,
  type ShareSettingsRequest,
  type ShareSiteView,
  type ShareStartRequest,
  type ShareTarget,
  type ShareTargetSummary,
  type ShareView,
  type SharesView,
  type SiteView,
  type SyncMode,
  type WebShareEnded,
  type WebShareStatusView,
} from '@openartifactsai/protocol';
import { DATA_TYPE, type DataPublishStatus } from './data-refresh.ts';
import type { LinkHub } from './link.ts';
import type { SiteEntry, SiteRegistry } from './sites.ts';
import type { ArtifactStore } from './store.ts';
import type { WebShareHub } from './web-share.ts';

/** The artifact's sharing on this computer's network, through its type server. */
export interface LocalShareAccess {
  view: () => Promise<ShareView>;
  update: (change: Omit<ShareRequest, 'id'>) => Promise<ShareView>;
}

/** Options of {@link Shares}. */
export interface SharesOptions {
  store: ArtifactStore;
  sites: SiteRegistry;
  link: LinkHub;
  webShare: WebShareHub;
  /** The artifact's sharing on the network (throws `unsupported` when its type cannot). */
  local: (record: ArtifactRecord) => Promise<LocalShareAccess>;
  /** Why the artifact's type cannot be shared on the network, without starting anything; `null`: it can. */
  localRefusal: (record: ArtifactRecord) => string | null;
  /** Whether it is shared on the network (`.sharing.json`). */
  sharedOnLan: (record: ArtifactRecord) => boolean;
  /** A dashboard's data, as `artifacts.data` answers it. */
  dataStatus: (id: string) => DataPublishStatus;
  /** The person's word (or its taking back) that a dashboard's data goes with it. */
  confirmData: (id: string, on: boolean) => Promise<void>;
  /** The artifact's type is not a built-in one: a site needs it too. */
  customType: (record: ArtifactRecord) => boolean;
  /** The artifact's sharing changed (lists are told). */
  changed: (id: string) => void;
  log: (line: string) => void;
}

const message = (error: unknown): string => (error as Error)?.message ?? String(error);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const ACCESS: readonly GeneralAccess[] = ['restricted', 'link', 'public'];

/** What an option the site does not offer is answered with. */
function standingRefusal(standing: OptionStanding, what: string, site: string): OpenArtifactsError | null {
  if (standing === 'available') return null;
  const why: Record<Exclude<OptionStanding, 'available'>, string> = {
    upcoming: `${site} does not offer ${what} yet.`,
    upgrade: `${site} offers ${what} on another plan.`,
    other_sync: `${site} offers ${what} only for the other way of sharing.`,
    unavailable: `${site} does not offer ${what}.`,
  };
  return new OpenArtifactsError('unsupported', why[standing], { status: 422 });
}

/** The daemon's shares. */
export class Shares {
  private readonly o: SharesOptions;
  /** Snapshots being started, by artifact: the site the first upload goes to (the hub's progress does not say). */
  private readonly starting = new Map<string, string>();

  constructor(options: SharesOptions) {
    this.o = options;
  }

  private get sites(): SiteRegistry {
    return this.o.sites;
  }

  // ---- where an artifact is shared --------------------------------------------------------------------------------

  /** The site id of the artifact's snapshot, or `null`. */
  private snapshotSite(record: ArtifactRecord): string | null {
    return record.share ? this.sites.siteIdOfEndpoint(record.share.endpoint) : null;
  }

  /** The site id of the artifact's live share (its remote's name), or `null`. */
  private liveSite(record: ArtifactRecord): string | null {
    return record.remote?.name ?? null;
  }

  /** What lists show of the artifact's shares (`ArtifactView.shares`), in the sites' order. No network, no type server. */
  summaries(record: ArtifactRecord): ShareTargetSummary[] {
    const out: ShareTargetSummary[] = [];
    // The network's links carry their tokens: a list never shows them (the Share panel asks `shares`).
    if (this.o.sharedOnLan(record)) out.push({ site: LOCAL_SITE, sync: 'live', url: null, access: 'link', state: 'on' });
    if (record.share) {
      const working = this.o.webShare.status(record.id).progress;
      out.push({
        site: this.sites.siteIdOfEndpoint(record.share.endpoint),
        sync: 'snapshot',
        url: record.share.url,
        access: 'link',
        role: 'viewer',
        state: working && working.phase === 'failed' ? 'failed' : working && working.phase !== 'done' ? 'working' : 'on',
      });
    }
    if (record.remote) {
      const status = this.o.link.artifactStatus(record.id);
      out.push({ site: record.remote.name, sync: 'live', url: record.remote.url, access: 'restricted', state: status?.lastError ? 'failed' : 'on' });
    }
    const order = this.sites.orderOf();
    const rank = (site: string): number => {
      const at = order.indexOf(site);
      return at < 0 ? order.length : at;
    };
    return out.sort((a, b) => rank(a.site) - rank(b.site));
  }

  /** Whether the artifact is shared anywhere (the list's sharing filter). */
  sharedAnywhere(record: ArtifactRecord): boolean {
    return this.o.sharedOnLan(record) || !!record.share || !!record.remote;
  }

  // ---- the Share panel --------------------------------------------------------------------------------------------

  /** A site that is not on the list any more (a share left at an address since changed). */
  private strayView(id: string): SiteView {
    let host = id;
    try {
      host = new URL(id).host;
    } catch {
      /* not an address */
    }
    return { id, name: host, url: id.startsWith('http') ? id : null, builtin: false, isDefault: false, enabled: false, account: null, state: 'offline', caps: {}, signedIn: [], shared: 0 };
  }

  /** The ways the artifact could be shared on a site now, and why none when there are none. */
  private offersOf(record: ArtifactRecord, entry: SiteEntry, enabled: boolean): { offers: SyncMode[]; refusal?: { code: string; message: string } } {
    if (entry.id === LOCAL_SITE) {
      const why = this.o.localRefusal(record);
      return why ? { offers: [], refusal: { code: 'unsupported', message: why } } : { offers: ['live'] };
    }
    if (!enabled) return { offers: [], refusal: { code: WEB_SHARE_DISABLED, message: 'Sharing to the web is turned off on this computer.' } };
    const caps = this.sites.caps(entry);
    const offers = syncModesOf(caps).filter((mode) => {
      if (mode === 'live') return !!entry.remote && (!record.remote || record.remote.name === entry.remote);
      const at = this.snapshotSite(record);
      return !at || at === entry.id;
    });
    if (offers.length) return { offers };
    const elsewhere = record.remote && caps.live ? `It is shared live on ${record.remote.name} already.` : record.share && caps.snapshot ? `Its snapshot is on ${this.snapshotSite(record)} already.` : null;
    if (elsewhere) return { offers: [], refusal: { code: 'conflict', message: elsewhere } };
    if (caps.live && !entry.remote) return { offers: [], refusal: { code: 'unauthorized', message: `Sign this computer in to ${entry.id} first.` } };
    return { offers: [], refusal: { code: 'unsupported', message: `${entry.id} offers nothing Open Artifacts can share to.` } };
  }

  private localTarget(view: ShareView): ShareTarget | null {
    if (!view.lan) return null;
    const on = SHARE_ROLES_WIDEST_FIRST.filter((role) => view.links[role]?.on);
    const first = on.map((role) => view.links[role]?.url).find((url): url is string => typeof url === 'string' && !!url) ?? null;
    return {
      site: LOCAL_SITE,
      sync: 'live',
      url: first,
      access: on.length ? 'link' : 'restricted',
      ...(on[0] ? { role: on[0] } : {}),
      links: view.links,
      ...(view.guests ? { people: view.guests.length } : {}),
      state: 'on',
    };
  }

  private snapshotTarget(siteId: string, status: WebShareStatusView): ShareTarget | null {
    const share = status.share;
    const progress = status.progress;
    if (!share) {
      // A first upload under way (or failed) to this site.
      if (!progress || progress.kind !== 'start' || this.starting.get(status.id) !== siteId || progress.phase === 'done') return null;
      return {
        site: siteId,
        sync: 'snapshot',
        url: null,
        access: 'link',
        role: 'viewer',
        state: progress.phase === 'failed' ? 'failed' : 'working',
        ...(progress.phase === 'failed' && progress.error ? { error: { code: progress.code ?? 'error', message: progress.error } } : {}),
      };
    }
    const failed = progress?.phase === 'failed' ? progress : null;
    const autoFailed = status.auto.last_error ? { code: status.auto.code ?? 'error', message: status.auto.last_error } : null;
    return {
      site: siteId,
      sync: 'snapshot',
      url: share.url,
      access: 'link',
      role: 'viewer',
      updated_at: share.updated_at,
      behind: status.behind,
      auto: share.auto,
      allow_copy: share.allow_copy,
      state: failed ? 'failed' : progress && progress.phase !== 'done' ? 'working' : 'on',
      ...(failed?.error ? { error: { code: failed.code ?? 'error', message: failed.error } } : autoFailed ? { error: autoFailed } : {}),
    };
  }

  private liveTarget(record: ArtifactRecord): { target: ShareTarget; detail: NonNullable<ShareSiteView['live']> } | null {
    if (!record.remote) return null;
    const status = this.o.link.artifactStatus(record.id);
    const data = record.type === DATA_TYPE ? this.o.dataStatus(record.id) : null;
    const autoPending = this.o.link.autoPending(record);
    return {
      // General access on the site is not read from here yet: a newly published artifact starts restricted there.
      target: {
        site: record.remote.name,
        sync: 'live',
        url: record.remote.url,
        access: 'restricted',
        synced_at: record.remote.syncedAt,
        pending: status?.pending.length ?? 0,
        state: status?.lastError ? 'failed' : 'on',
        ...(status?.lastError ? { error: { code: status.code ?? 'error', message: status.lastError } } : {}),
      },
      detail: {
        view_url: record.remote.url,
        syncedAt: record.remote.syncedAt,
        lastSyncAt: status?.lastSyncAt ?? null,
        pending: status?.pending ?? [],
        lastError: status?.lastError ?? null,
        code: status?.code ?? null,
        dataPublish: data ? data.publish : null,
        ...(autoPending ? { autoPending: true } : {}),
      },
    };
  }

  /** `GET shares?id=`: one entry per site that is on, and the shares left on sites that are off. */
  async view(rawId: unknown): Promise<SharesView> {
    const record = this.o.store.require(rawId);
    const sites = await this.sites.list();
    const enabled = sites.enabled;
    const entries = new Map(this.sites.entries().map((entry) => [entry.id, entry]));
    const status = this.o.webShare.status(record.id);
    const snapshotAt = this.snapshotSite(record) ?? (this.starting.has(record.id) ? this.starting.get(record.id)! : null);
    const liveAt = this.liveSite(record);
    const out: SharesView = { id: record.id, enabled, sites: [], lingering: [] };
    const seen = new Set<string>();
    for (const site of sites.sites) {
      const entry = entries.get(site.id);
      if (!entry) continue;
      seen.add(site.id);
      const card: ShareSiteView = { site, target: null, offers: [] };
      if (site.id === LOCAL_SITE) {
        const why = this.o.localRefusal(record);
        if (why) card.refusal = { code: 'unsupported', message: why };
        else {
          try {
            const local = await (await this.o.local(record)).view();
            card.local = local;
            card.target = this.localTarget(local);
          } catch (error) {
            card.refusal = { code: (error as OpenArtifactsError).code ?? 'error', message: message(error) };
          }
          if (!card.refusal) card.offers = ['live'];
        }
        out.sites.push(card);
        continue;
      }
      if (snapshotAt === site.id) {
        card.snapshot = status;
        card.target = this.snapshotTarget(site.id, status);
      }
      if (liveAt === site.id) {
        const live = this.liveTarget(record);
        if (live) {
          card.live = live.detail;
          // A site with both: the live share is the one its card shows.
          card.target = live.target;
        }
      }
      if (!site.enabled) {
        if (card.target) out.lingering.push(card);
        continue;
      }
      const offered = this.offersOf(record, entry, enabled);
      card.offers = offered.offers;
      if (offered.refusal && !card.target) card.refusal = offered.refusal;
      out.sites.push(card);
    }
    // Shares on an address no site has any more: kept in view, so they can be stopped.
    for (const [at, sync] of [
      [snapshotAt, 'snapshot'],
      [liveAt, 'live'],
    ] as const) {
      if (!at || seen.has(at)) continue;
      const card: ShareSiteView = { site: this.strayView(at), target: null, offers: [] };
      if (sync === 'snapshot') {
        card.snapshot = status;
        card.target = this.snapshotTarget(at, status);
      } else {
        const live = this.liveTarget(record);
        if (live) {
          card.live = live.detail;
          card.target = live.target;
        }
      }
      if (card.target) out.lingering.push(card);
    }
    const ended = this.o.webShare.endedOn(record.id);
    if (ended) out.ended = { [this.sites.siteIdOfEndpoint(ended.endpoint)]: ended.ended } as Record<string, WebShareEnded>;
    return out;
  }

  // ---- the routes ---------------------------------------------------------------------------------------------------

  /** The site a route names (unset: the default site), refused when unknown, and when off unless `evenOff`. */
  private site(raw: unknown, evenOff = false): SiteEntry {
    if (raw === undefined || raw === null || raw === '') {
      const id = this.sites.defaultId();
      if (!id) {
        throw new OpenArtifactsError('invalid_argument', 'No site to share to: name one.', { fix: 'open-artifacts site list shows the sites; pass --site <name>.' });
      }
      raw = id;
    }
    const entry = this.sites.require(raw);
    if (!evenOff) {
      const off = this.sites.disabled(entry);
      if (off) throw off;
    }
    return entry;
  }

  /** Sharing to the web is turned off (`sharing.enabled: false`). */
  private requireEnabled(entry: SiteEntry): void {
    if (entry.id === LOCAL_SITE || this.sites.sharing().enabled) return;
    throw new OpenArtifactsError(WEB_SHARE_DISABLED, 'Sharing to the web is turned off on this computer (sharing.enabled is false).', {
      status: 403,
      fix: 'The person turns it on in the settings (Sharing), or runs open-artifacts config set sharing.enabled true.',
    });
  }

  /** How the artifact is shared on the site now: `live` before `snapshot` (a site can have it both ways only if it was so before). */
  private sharedAs(record: ArtifactRecord, entry: SiteEntry): SyncMode | null {
    if (entry.id === LOCAL_SITE) return this.o.sharedOnLan(record) ? 'live' : null;
    if (entry.remote && record.remote?.name === entry.remote) return 'live';
    if (this.snapshotSite(record) === entry.id) return 'snapshot';
    return null;
  }

  private notShared(record: ArtifactRecord, entry: SiteEntry): OpenArtifactsError {
    return new OpenArtifactsError('not_found', `${artifactUrl(record.id)} is not shared on ${entry.id}.`, { status: 404, fix: `open-artifacts share ${record.id} --status shows where it is shared.` });
  }

  /** `GET shares.facts?id=&site=[&sync=]`. */
  async facts(rawId: unknown, rawSite: unknown, rawSync: unknown): Promise<ShareFacts> {
    const record = this.o.store.require(rawId);
    const entry = this.site(rawSite);
    if (entry.id === LOCAL_SITE) throw new OpenArtifactsError('invalid_argument', 'Sharing on this network needs no confirmation: nothing leaves this computer.');
    const sync = this.syncFor(record, entry, rawSync);
    if (sync === 'snapshot') return { id: record.id, site: entry.id, sync, snapshot: await this.o.webShare.facts(record.id, entry.url) };
    const remote = entry.remote ? this.o.link.remotes.get(entry.remote) : null;
    const signedIn = !!remote?.refreshToken;
    const data = record.type === DATA_TYPE ? this.o.dataStatus(record.id) : null;
    const user = signedIn && remote?.user ? remote.user : null;
    return {
      id: record.id,
      site: entry.id,
      sync,
      live: {
        host: entry.url!,
        signedIn,
        user: user ? { name: user.name || user.id, ...(typeof (user as { email?: unknown }).email === 'string' ? { email: (user as { email: string }).email } : {}) } : null,
        asksForData: !!data?.live && !data.publish,
        // Whether the site has the type already is known only when it is sent: a custom type may need to go too.
        sendsType: this.o.customType(record),
      },
    };
  }

  /** The way to share the artifact on the site: the one asked for (checked), else the first the site offers. */
  private syncFor(record: ArtifactRecord, entry: SiteEntry, raw: unknown): SyncMode {
    if (raw !== undefined && raw !== null && raw !== '' && raw !== 'snapshot' && raw !== 'live') throw new OpenArtifactsError('invalid_argument', 'sync: snapshot or live.');
    const asked = raw === 'snapshot' || raw === 'live' ? raw : null;
    if (entry.id === LOCAL_SITE) {
      if (asked === 'snapshot') throw new OpenArtifactsError('unsupported', 'This network shares the artifact live from this computer: there is no snapshot.', { status: 422 });
      return 'live';
    }
    const caps = this.sites.caps(entry);
    const offered = syncModesOf(caps);
    if (asked) {
      if (asked === 'live' && !entry.remote && !caps.live) throw new OpenArtifactsError('unsupported', `${entry.id} does not offer live artifacts.`, { status: 422 });
      if (asked === 'snapshot' && !caps.snapshot) throw new OpenArtifactsError('unsupported', `${entry.id} does not take snapshots.`, { status: 422 });
      return asked;
    }
    const shared = this.sharedAs(record, entry);
    if (shared) return shared;
    const usable = offered.filter((mode) => mode === 'snapshot' || entry.remote);
    if (usable[0]) return usable[0];
    if (caps.live) {
      throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${entry.id} for live artifacts.`, { status: 401, fix: `open-artifacts site login ${entry.id}` });
    }
    throw new OpenArtifactsError('unsupported', `${entry.id} offers nothing Open Artifacts can share to.`, { status: 422 });
  }

  /** `POST shares.start`. */
  async start(body: Partial<ShareStartRequest> & { url?: unknown }): Promise<{ view: SharesView; site: string; sync: SyncMode }> {
    const record = this.o.store.require(body.id ?? body.url);
    const entry = this.site(body.site);
    this.requireEnabled(entry);
    const sync = this.syncFor(record, entry, body.sync);
    const access = body.access === undefined || body.access === null ? undefined : body.access;
    if (access !== undefined && !ACCESS.includes(access)) throw new OpenArtifactsError('invalid_argument', 'access: restricted, link or public.');
    const role = body.role === undefined || body.role === null ? undefined : body.role;
    if (role !== undefined && !SHARE_ROLES_WIDEST_FIRST.includes(role)) throw new OpenArtifactsError('invalid_argument', 'role: viewer, commenter or editor.');
    const bool = (value: unknown, field: string): boolean | undefined => {
      if (value === undefined || value === null) return undefined;
      if (typeof value !== 'boolean') throw new OpenArtifactsError('invalid_argument', `${field}: true or false.`);
      return value;
    };
    const allowCopy = bool(body.allow_copy, 'allow_copy');
    const data = bool(body.data, 'data');
    const withType = bool(body.withType, 'withType');
    if (entry.id === LOCAL_SITE) {
      if (access && access !== 'link') {
        throw new OpenArtifactsError('unsupported', 'On this network an artifact is shared by its links: access is link.', { status: 422 });
      }
      const local = await this.o.local(record);
      await local.update({ lan: true, links: { [role ?? 'viewer']: true } as Partial<Record<ShareRole, boolean>> });
      this.o.changed(record.id);
    } else if (sync === 'snapshot') {
      const at = this.snapshotSite(record);
      if (at && at !== entry.id) {
        throw new OpenArtifactsError('conflict', `${artifactUrl(record.id)} has its snapshot on ${at} already: an artifact has one snapshot on the web.`, {
          status: 409,
          fix: `Stop it there first (open-artifacts share ${record.id} --stop --site ${at}).`,
        });
      }
      if (at === entry.id) throw new OpenArtifactsError('conflict', `${artifactUrl(record.id)} is shared on ${entry.id} already.`, { status: 409, fix: `Update it: open-artifacts share ${record.id} --update --site ${entry.id}.` });
      const caps = this.sites.caps(entry);
      const refused = standingRefusal(accessStanding(caps, 'snapshot', access ?? 'link'), `${access ?? 'link'} access`, entry.id) ?? standingRefusal(roleStanding(caps, 'snapshot', role ?? 'viewer'), `the ${role ?? 'viewer'} role`, entry.id);
      if (refused) throw refused;
      this.starting.set(record.id, entry.id);
      try {
        await this.o.webShare.share(record.id, { endpoint: entry.url!, ...(allowCopy !== undefined ? { allow_copy: allowCopy } : {}), ...(typeof body.title === 'string' ? { title: body.title } : {}) });
      } finally {
        if (this.o.store.get(record.id)?.share) this.starting.delete(record.id);
      }
    } else {
      if (!entry.remote) throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${entry.id} for live artifacts.`, { status: 401, fix: `open-artifacts site login ${entry.id}` });
      if (record.remote && record.remote.name !== entry.remote) {
        throw new OpenArtifactsError('conflict', `${artifactUrl(record.id)} is shared live on ${record.remote.name} already: an artifact is live on one site.`, {
          status: 409,
          fix: `Stop it there first (open-artifacts share ${record.id} --stop --site ${record.remote.name}).`,
        });
      }
      // General access and roles on a live site are changed on the site for now.
      if (access !== undefined || role !== undefined) {
        throw new OpenArtifactsError('unsupported', `Who may open it on ${entry.id} is set on the site, after it is shared there.`, { status: 422, fix: 'Share it without --access and --role, then open it on the site.' });
      }
      const next = await this.o.link.publish(record, entry.remote, { withType: withType === true });
      if (next.type === DATA_TYPE && data === true && next.dataPublish !== true) await this.o.confirmData(next.id, true).catch(() => undefined);
    }
    return { view: await this.view(record.id), site: entry.id, sync };
  }

  /** `POST shares.update`: a new revision (`snapshot`) or a sync now (`live`). */
  async update(body: { id?: unknown; url?: unknown; site?: unknown }): Promise<{ view: SharesView; site: string; sync: SyncMode }> {
    const record = this.o.store.require(body.id ?? body.url);
    const entry = this.site(body.site ?? this.onlyWebSite(record));
    this.requireEnabled(entry);
    const sync = this.sharedAs(record, entry);
    if (!sync) throw this.notShared(record, entry);
    if (entry.id !== LOCAL_SITE) {
      if (sync === 'snapshot') await this.o.webShare.update(record.id);
      else await this.o.link.syncNow(record.id);
    }
    return { view: await this.view(record.id), site: entry.id, sync };
  }

  /** `POST shares.settings`. */
  async settings(body: Partial<ShareSettingsRequest> & { url?: unknown }): Promise<{ view: SharesView; site: string; said: string[] }> {
    const record = this.o.store.require(body.id ?? body.url);
    const entry = this.site(body.site);
    const sync = this.sharedAs(record, entry);
    const said: string[] = [];
    const bool = (value: unknown, field: string): boolean | undefined => {
      if (value === undefined || value === null) return undefined;
      if (typeof value !== 'boolean') throw new OpenArtifactsError('invalid_argument', `${field}: true or false.`);
      return value;
    };
    const auto = bool(body.auto, 'auto');
    const allowCopy = bool(body.allow_copy, 'allow_copy');
    const data = bool(body.data, 'data');
    const title = typeof body.title === 'string' ? body.title : undefined;
    const sharing = isRecord(body.sharing) ? body.sharing : undefined;
    if (entry.id === LOCAL_SITE) {
      if (auto !== undefined || allowCopy !== undefined || title !== undefined || data !== undefined) throw new OpenArtifactsError('invalid_argument', 'On this network only its links, guests and access change.');
      if (sharing) {
        const change: Omit<ShareRequest, 'id'> = {
          ...(typeof sharing.lan === 'boolean' ? { lan: sharing.lan } : {}),
          ...(isRecord(sharing.links) ? { links: sharing.links as ShareRequest['links'] } : {}),
          ...(Array.isArray(sharing.reset) ? { reset: sharing.reset as ShareRole[] } : {}),
          ...(isRecord(sharing.guests) ? { guests: sharing.guests as ShareRequest['guests'] } : {}),
        };
        await (await this.o.local(record)).update(change);
        this.o.changed(record.id);
        said.push('its sharing on this network');
      }
      return { view: await this.view(record.id), site: entry.id, said };
    }
    this.requireEnabled(entry);
    if (!sync) throw this.notShared(record, entry);
    if (sync === 'snapshot') {
      if (data !== undefined || sharing) throw new OpenArtifactsError('unsupported', `A snapshot on ${entry.id} is shared by its link: only automatic updates, copying and its title change.`, { status: 422 });
      await this.o.webShare.settings(record.id, { ...(auto !== undefined ? { auto } : {}), ...(allowCopy !== undefined ? { allow_copy: allowCopy } : {}), ...(title !== undefined ? { title } : {}) });
      if (auto !== undefined) said.push(`automatic updates ${auto ? 'on' : 'off'}`);
      if (allowCopy !== undefined) said.push(`copying ${allowCopy ? 'allowed' : 'not allowed'}`);
      if (title !== undefined) said.push('a new title');
    } else {
      if (auto !== undefined || allowCopy !== undefined || title !== undefined) throw new OpenArtifactsError('unsupported', `A live artifact on ${entry.id} follows this computer's copy: there are no automatic updates, copying or title to set.`, { status: 422 });
      if (sharing) throw new OpenArtifactsError('unsupported', `Who may open it on ${entry.id} is set on the site for now.`, { status: 422 });
      if (data !== undefined) {
        if (record.type !== DATA_TYPE) throw new OpenArtifactsError('invalid_argument', `${artifactUrl(record.id)} is not a Data dashboard.`);
        if (data !== (record.dataPublish === true)) said.push(data ? 'its data published' : 'its data no longer published');
        await this.o.confirmData(record.id, data);
      }
    }
    return { view: await this.view(record.id), site: entry.id, said };
  }

  /** `POST shares.stop` (a site that is turned off too). */
  async stop(body: { id?: unknown; url?: unknown; site?: unknown }): Promise<{ view: SharesView; site: string; sync: SyncMode }> {
    const record = this.o.store.require(body.id ?? body.url);
    const entry = this.stopSite(record, body.site);
    const sync = this.stopOne(record, entry);
    await sync.done;
    return { view: await this.view(record.id), site: entry.id, sync: sync.sync };
  }

  /** The site `shares.stop` and `shares.refresh` name: one the list has (off or not), or the address of one it no longer has. */
  private stopSite(record: ArtifactRecord, raw: unknown): SiteEntry {
    const given = raw === undefined || raw === null || raw === '' ? this.onlyWebSite(record) : raw;
    const entry = this.sites.get(given);
    if (entry) return entry;
    // A share at an address no site has any more is named by that address (`lingering`).
    const at = this.snapshotSite(record);
    if (typeof given === 'string' && at === given && record.share) {
      return { id: given, url: given, builtin: false, enabled: false, lockedOff: false, remote: null, configured: false, legacyEndpoint: false, addedAt: null, preset: false, insecure: false, agentMayPublish: false };
    }
    if (typeof given === 'string' && record.remote?.name === given) {
      return { id: given, url: record.remote.host, builtin: false, enabled: false, lockedOff: false, remote: given, configured: false, legacyEndpoint: false, addedAt: null, preset: false, insecure: false, agentMayPublish: false };
    }
    return this.sites.require(given);
  }

  /** The one site on the web the artifact is shared on, when no site is named; else nothing (the default site is used). */
  private onlyWebSite(record: ArtifactRecord): string | undefined {
    const at = [this.snapshotSite(record), this.liveSite(record)].filter((site): site is string => !!site);
    return at.length === 1 ? at[0] : undefined;
  }

  private stopOne(record: ArtifactRecord, entry: SiteEntry): { sync: SyncMode; done: Promise<unknown> } {
    if (entry.id === LOCAL_SITE) {
      if (!this.o.sharedOnLan(record)) throw this.notShared(record, entry);
      return {
        sync: 'live',
        done: (async () => {
          await (await this.o.local(record)).update({ lan: false });
          this.o.changed(record.id);
        })(),
      };
    }
    if (entry.remote && record.remote?.name === entry.remote) return { sync: 'live', done: this.o.link.unpublish(record) };
    if (record.share && this.snapshotSite(record) === entry.id) {
      this.starting.delete(record.id);
      return { sync: 'snapshot', done: this.o.webShare.stop(record.id) };
    }
    throw this.notShared(record, entry);
  }

  /** `POST shares.refresh`: reads a snapshot from its service again (a live share, a network share: as they are). */
  async refresh(body: { id?: unknown; url?: unknown; site?: unknown }): Promise<SharesView> {
    const record = this.o.store.require(body.id ?? body.url);
    const entry = this.stopSite(record, body.site);
    if (entry.id !== LOCAL_SITE && record.share && this.snapshotSite(record) === entry.id) await this.o.webShare.refresh(record.id);
    return this.view(record.id);
  }

  /**
   * Stops every share of this computer on a site (`sites.settings` with `stopShares`). Each failure is said; the rest
   * go on. Returns the artifacts stopped and those that could not be.
   */
  async stopAll(siteId: string): Promise<{ stopped: string[]; failed: { id: string; message: string }[] }> {
    const entry = this.sites.require(siteId);
    const stopped: string[] = [];
    const failed: { id: string; message: string }[] = [];
    for (const record of this.o.store.list()) {
      if (!this.sharedAs(record, entry)) continue;
      try {
        await this.stopOne(record, entry).done;
        stopped.push(record.id);
      } catch (error) {
        failed.push({ id: record.id, message: message(error) });
      }
    }
    return { stopped, failed };
  }

  /** `GET shares.list[?site=]`: every artifact of this computer shared (on the site); a snapshot site's account adds what no artifact here has. */
  async list(rawSite: unknown): Promise<{ shares: ShareListed[] }> {
    const only = rawSite === undefined || rawSite === null || rawSite === '' ? null : this.sites.require(rawSite);
    const shares: ShareListed[] = [];
    for (const record of this.o.store.list()) {
      for (const target of this.summaries(record)) {
        if (only && target.site !== only.id) continue;
        shares.push({ artifact: record.id, title: record.title, type: record.type, target });
      }
    }
    if (only?.url && this.o.webShare.signedInUser(only.url) && this.sites.caps(only).snapshot) {
      try {
        const listed = await this.o.webShare.list({ all: true, endpoint: only.url });
        for (const share of listed.shares) {
          if (share.artifact || share.status !== 'live') continue;
          shares.push({ artifact: null, title: share.title, type: share.type, target: { site: only.id, sync: 'snapshot', url: share.url, access: 'link', role: 'viewer', state: 'on' } });
        }
      } catch (error) {
        this.o.log(`shares: could not list the shares on ${only.id}: ${message(error)}`);
      }
    }
    return { shares };
  }

  /** Forgets what is kept of an artifact that is gone. */
  removed(id: string): void {
    this.starting.delete(id);
  }
}
