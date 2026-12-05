/**
 * The person's collections (`collections.ts` in the protocol): kept in `<home>/collections.json`, shown with each
 * artifact's summary, the source's new artifacts suggested, and shared to snapshot sites that offer collections.
 *
 * Sharing a collection uploads its artifacts that are not on the site yet, one after another, each as a share with no
 * page of its own (`visibility: 'collection'`), reuses those already shared there, then sends the list. An artifact's
 * one snapshot stays its record's `share`: a member of collections is that share, so updating it, its automatic
 * updates and stopping it work as for any snapshot. What the list last sent had is {@link CollectionShare.members}.
 *
 * On a site whose live artifacts take collections (`live.collections`), a collection is the site's own instead
 * (`link.collections`): its members are the artifacts live there (those that are not yet are published first, after
 * the person's word), the site keeps it under the same `col_` id, and who may open it is its sharing there, read and
 * changed through `link.collection.share` where the site lets this computer. Stopping moves it to the trash there.
 *
 * Inside an agent's session (the caller's word, `X-Open-Artifacts-Agent`) a collection that is shared nowhere can be
 * made and changed; one that is shared somewhere only takes an `add`, which waits among the suggested artifacts for the
 * person. Sharing, `follow: auto` and deleting are the person's.
 *
 * Where a collection is shared with automatic updates (`CollectionShare.auto`, the person's), a change of what its
 * shared copy shows (an artifact the person added, showed again, took out or hid; its title, sections, cover) is sent
 * by itself a while later, as a source's new artifact under `follow: auto` is. Every send records what it had
 * (`CollectionShare.sent`), so a client is told when the shared copy is behind (`CollectionSiteShare.behind`).
 *
 * Every change is told to the daemon's pages as a `collections/changed` event, and a send's progress as
 * `collections/progress` (`CollectionsLibraryEvent`).
 */

import { randomBytes } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import {
  COLLECTION_DESCRIPTION_MAX,
  COLLECTION_FOLLOWS,
  COLLECTION_ID,
  COLLECTION_MAX_ITEMS,
  COLLECTION_MAX_SECTIONS,
  COLLECTION_SECTION_MAX,
  COLLECTION_SHARED,
  COLLECTION_TITLE_MAX,
  COLLECTION_UNKNOWN,
  COLLECTIONS_UNSUPPORTED,
  OpenArtifactsError,
  WEB_SHARE_DISABLED,
  artifactIdOf,
  artifactUrl,
  type ArtifactRecord,
  type ArtifactWebShare,
  type CollectionArtifact,
  type CollectionEnded,
  type CollectionFollow,
  type CollectionItem,
  type CollectionItemView,
  type CollectionMemberState,
  type CollectionRecord,
  type CollectionShare,
  type CollectionShareFacts,
  type CollectionShareFailure,
  type CollectionShareProgress,
  type CollectionSent,
  type CollectionSiteShare,
  type CollectionSuggestion,
  type CollectionSuggestionSource,
  type CollectionsLibraryEvent,
  type CollectionShareView,
  type CollectionSource,
  type CollectionView,
  type CollectionsFile,
  type GeneralAccess,
  type LinkCollectionPut,
  type ShareRequest,
  type ShareRole,
  type ShareTargetSummary,
  type ShareView,
  type SiteCollection,
  type SyncMode,
  type WebCollection,
  type WebShareErrorDetail,
} from '@openartifactsai/protocol';
import type { LinkHub } from './link.ts';
import { files, readJson, writeJson } from './paths.ts';
import { projectMatcher } from './project.ts';
import type { SiteEntry, SiteRegistry } from './sites.ts';
import type { ArtifactStore } from './store.ts';
import type { WebShareHub } from './web-share.ts';
import type { WebShareClient } from './web-share-client.ts';

/** Options of {@link Collections}. */
export interface CollectionsOptions {
  store: ArtifactStore;
  sites: SiteRegistry;
  webShare: WebShareHub;
  /** Where an artifact is shared (`ArtifactView.shares`). */
  summaries: (record: ArtifactRecord) => ShareTargetSummary[];
  /** These artifacts' sharing changed (lists are told). */
  changed: (ids: string[]) => void;
  log: (line: string) => void;
  /** Ms after a source's new artifact is added by itself before a shared collection sends it. Default 30 s. */
  autoDelayMs?: number;
  /** The Link: a live site's own collections, and publishing their artifacts there. Without it no site takes them live. */
  link?: Pick<LinkHub, 'publish' | 'collectionsClient' | 'collectionAccess' | 'hello' | 'forgetHello' | 'remotes'>;
  /** Ms the share routes wait for a live site's answer about a collection's sharing before answering without it. Default 1.5 s. */
  liveWaitMs?: number;
  /** Tells the daemon's pages (the Library event stream) that a collection changed, or how a send of one stands. */
  emit?: (event: CollectionsLibraryEvent) => void;
}

/** What a share route works with: the site, and which way the collection is (or will be) shared there. */
interface Target {
  entry: SiteEntry;
  sync: SyncMode;
}

/** Waits up to `ms` for `work`; `undefined` when it has not answered by then. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

const ACCESS: readonly GeneralAccess[] = ['restricted', 'link', 'public'];
const ROLES: readonly ShareRole[] = ['viewer', 'commenter', 'editor'];

/** Who asks: the person (or a client of theirs), or a caller inside an agent's session. */
export interface CollectionCaller {
  agent: boolean;
}

const message = (error: unknown): string => (error as Error)?.message ?? String(error);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const now = (): string => new Date().toISOString();

/**
 * A title, a description or a section name as an artifact's title is kept: no control characters (a description keeps
 * its line breaks), trimmed, at most `max` characters.
 */
export function cleanText(raw: unknown, max: number, lines = false): string {
  return String(raw ?? '')
    .replace(lines ? /[\u0000-\u0009\u000b-\u001f\u007f]+/g : /[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/**
 * A collection's items in the order shown: those before the first section (no section, or one that is not listed),
 * then each section's in the order of `sections`; the order within each kept.
 */
export function shownOrder<T extends { section?: string }>(items: readonly T[], sections: readonly string[] | undefined): T[] {
  const rank = (section: string | undefined): number => (section === undefined ? -1 : (sections ?? []).indexOf(section));
  return items
    .map((item, at) => ({ item, at, rank: rank(item.section) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map((x) => x.item);
}

/** How long `collections/changed` events are gathered before they go (one per collection). */
const CHANGED_EVENT_MS = 100;

const sameSent = (a: CollectionSent, b: CollectionSent): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A new collection id: `col_` and 12 characters of `[a-z0-9]`. */
export function newCollectionId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = randomBytes(12);
  let out = 'col_';
  for (const byte of bytes) out += alphabet[byte % alphabet.length];
  return out;
}

const unknown = (id: unknown): OpenArtifactsError =>
  new OpenArtifactsError(COLLECTION_UNKNOWN, `No collection ${JSON.stringify(id)}.`, { status: 404, fix: 'open-artifacts collection list shows the collections.' });

const notGranted = (what: string): OpenArtifactsError =>
  new OpenArtifactsError('not_granted', `${what} is for the person to decide: they run open-artifacts collection in their own terminal, or use the Library.`, { status: 403 });

/** The person's collections. */
export class Collections {
  private readonly o: CollectionsOptions;
  /** By collection, by site: the send under way or last ended. */
  private readonly progress = new Map<string, Record<string, CollectionShareProgress>>();
  /** Sends under way, by `<collection> <site>`. */
  private readonly running = new Map<string, Promise<unknown>>();
  /** Sends waiting after a source's new artifact was added by itself, by `<collection> <site>`. */
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private closed = false;
  /** Collections to tell the pages about at the next turn, and whether each is gone ({@link told}). */
  private readonly toTell = new Map<string, boolean>();
  private telling: ReturnType<typeof setTimeout> | null = null;

  constructor(options: CollectionsOptions) {
    this.o = options;
  }

  close(): void {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  // ---- the file ------------------------------------------------------------------------------------------------------

  private read(): CollectionsFile {
    const raw = readJson<Partial<CollectionsFile> | null>(files.collections(), null);
    const collections = Array.isArray(raw?.collections) ? raw.collections.filter((c): c is CollectionRecord => isRecord(c) && typeof c.id === 'string' && Array.isArray(c.items)) : [];
    for (const c of collections) {
      c.shares = isRecord(c.shares) ? c.shares : {};
      if (!COLLECTION_FOLLOWS.includes(c.follow)) c.follow = 'suggest';
    }
    return { version: 1, collections };
  }

  private write(data: CollectionsFile): void {
    writeJson(files.collections(), data);
  }

  /** Every collection, newest first. */
  all(): CollectionRecord[] {
    return this.read().collections.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** The collection of an id; throws `collection_unknown`. */
  require(id: unknown): CollectionRecord {
    const found = typeof id === 'string' && COLLECTION_ID.test(id) ? this.read().collections.find((c) => c.id === id) : undefined;
    if (!found) throw unknown(id);
    return found;
  }

  /** Reads, changes and writes one collection (the file is read again: a send may have run meanwhile). */
  private patch(id: string, change: (record: CollectionRecord) => void): CollectionRecord {
    const data = this.read();
    const record = data.collections.find((c) => c.id === id);
    if (!record) throw unknown(id);
    change(record);
    record.items = shownOrder(record.items, record.sections);
    this.write(data);
    this.told(id);
    return record;
  }

  /**
   * Tells the daemon's pages that a collection changed (or is gone): once per collection for the writes of
   * {@link CHANGED_EVENT_MS}, and after the route that made the change has answered, so the page that asked has its
   * answer (and has acted on it) first.
   */
  private told(id: string, removed = false): void {
    if (!this.o.emit) return;
    this.toTell.set(id, removed || this.toTell.get(id) === true);
    if (this.telling) return;
    this.telling = setTimeout(() => {
      this.telling = null;
      const all = [...this.toTell];
      this.toTell.clear();
      for (const [one, gone] of all) this.o.emit?.({ type: 'collections/changed', id: one, ...(gone ? { removed: true as const } : {}) });
    }, CHANGED_EVENT_MS);
    this.telling.unref?.();
  }

  // ---- what a client sees ------------------------------------------------------------------------------------------

  private summary(record: ArtifactRecord): CollectionArtifact {
    return { id: record.id, title: record.title, type: record.type, updatedAt: record.updatedAt, shares: this.o.summaries(record) };
  }

  /** Where one item stands in the collection's shared copy on a site. */
  private memberState(share: CollectionShare, siteId: string, item: CollectionItem, artifact: ArtifactRecord | null): CollectionMemberState {
    if (item.hidden) return { state: 'left_out', reason: { code: 'hidden', message: 'Hidden: kept here and left out of shared copies.' } };
    if (!artifact) return { state: 'left_out', reason: { code: 'missing', message: 'The artifact is gone or in the trash.' } };
    if (share.sync === 'live') {
      const remote = this.o.sites.get(siteId)?.remote ?? null;
      if (artifact.remote && remote && artifact.remote.name === remote) {
        return share.members[item.artifact] ? { state: 'on', url: `${share.url}/${artifact.id}`, ownLink: true } : { state: 'waiting' };
      }
      if (artifact.remote) {
        return { state: 'left_out', reason: { code: 'conflict', message: `It is live on ${this.o.sites.siteIdOfRemote(artifact.remote.name)}: an artifact is live on one site.` } };
      }
      return { state: 'waiting' };
    }
    const shareId = share.members[item.artifact];
    const own = artifact.share;
    if (shareId && own?.id === shareId) {
      let behind = false;
      try {
        behind = this.o.webShare.status(artifact.id).behind;
      } catch {
        /* gone meanwhile */
      }
      return { state: 'on', url: `${share.url}/${shareId}`, ownLink: own.visibility !== 'collection', ...(behind ? { behind: true } : {}) };
    }
    if (own && this.o.sites.siteIdOfEndpoint(own.endpoint) !== siteId) {
      const at = this.o.sites.siteIdOfEndpoint(own.endpoint);
      return { state: 'left_out', reason: { code: 'conflict', message: `Its snapshot is on ${at}: an artifact has one snapshot on the web.` } };
    }
    return { state: 'waiting' };
  }

  /** The source's artifacts, oldest first. */
  private sourceArtifacts(source: CollectionSource): ArtifactRecord[] {
    let matches: (record: ArtifactRecord) => boolean;
    if (source.kind === 'project') {
      const same = projectMatcher(source.project);
      const inside = (root: string): boolean => {
        const rel = relative(resolve(source.project), resolve(root));
        return rel === '' || (!!rel && !rel.startsWith('..') && !isAbsolute(rel));
      };
      matches = (record) => same(record.project) || inside(record.root);
    } else {
      const is = (ref: { harness?: string; session?: string | null } | null | undefined): boolean => !!ref && ref.harness === source.harness && ref.session === source.session;
      matches = (record) => is(record.createdBy) || is(record.owner);
    }
    return this.o.store
      .list()
      .filter(matches)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** What waits to be added: an agent's asks, then (`suggest`) the source's artifacts not in it and not passed over. */
  private suggestedIds(record: CollectionRecord): Array<{ id: string; source: CollectionSuggestionSource }> {
    const inside = new Set(record.items.map((i) => i.artifact));
    const out: Array<{ id: string; source: CollectionSuggestionSource }> = [];
    for (const id of record.pending ?? []) if (!inside.has(id) && !out.some((o) => o.id === id)) out.push({ id, source: 'agent' });
    if (record.follow === 'suggest' && record.source) {
      const passed = new Set(record.dismissed ?? []);
      for (const artifact of this.sourceArtifacts(record.source)) {
        if (!inside.has(artifact.id) && !passed.has(artifact.id) && !out.some((o) => o.id === artifact.id)) out.push({ id: artifact.id, source: record.source.kind });
      }
    }
    return out;
  }

  /**
   * What a send of the collection to a site would have now, as {@link CollectionShare.sent} records it: an artifact not
   * on the site yet that would go is `+<artifact id>`; hidden ones, missing ones and ones shared on another site are
   * left out, as a send leaves them out.
   */
  private wanted(record: CollectionRecord, site: string, share: CollectionShare): CollectionSent {
    const remote = share.sync === 'live' ? (this.o.sites.get(site)?.remote ?? this.o.sites.siteOfEndpoint(share.endpoint)?.remote ?? null) : null;
    const keys = new Map<string, string>();
    const items: Array<[string, string | null]> = [];
    for (const item of shownOrder(record.items, record.sections)) {
      if (item.hidden) continue;
      const artifact = this.o.store.get(item.artifact);
      if (!artifact) continue;
      let key: string | null;
      if (share.sync === 'live') key = artifact.remote ? (remote && artifact.remote.name === remote ? artifact.id : null) : `+${artifact.id}`;
      else key = artifact.share ? (this.o.sites.siteIdOfEndpoint(artifact.share.endpoint) === site ? artifact.share.id : null) : `+${artifact.id}`;
      if (!key || [...keys.values()].includes(key)) continue;
      keys.set(artifact.id, key);
      items.push([key, item.section && record.sections?.includes(item.section) ? item.section : null]);
    }
    return { title: record.title, description: record.description ?? '', sections: record.sections ?? [], cover: (record.cover && keys.get(record.cover)) || null, items };
  }

  /** Whether what the collection's shared copy on a site shows (its list, title, sections, cover) differs from what a send would put. */
  private listBehind(record: CollectionRecord, site: string, share: CollectionShare): boolean {
    const wanted = this.wanted(record, site, share);
    if (share.sent) return !sameSent(wanted, share.sent);
    // Sent before this was recorded: only the members can be compared.
    const sent = new Set(Object.values(share.members));
    return wanted.items.length !== sent.size || wanted.items.some(([key]) => !sent.has(key));
  }

  /** A collection's share on a site as a client sees it: without {@link CollectionShare.sent}, with whether it is behind. */
  private siteShare(record: CollectionRecord, site: string, share: CollectionShare): CollectionSiteShare {
    const { sent: _sent, ...rest } = share;
    const list = this.listBehind(record, site, share);
    const members: string[] = [];
    if (share.sync !== 'live') {
      for (const [artifact, shareId] of Object.entries(share.members)) {
        if (this.o.store.get(artifact)?.share?.id !== shareId) continue;
        try {
          if (this.o.webShare.status(artifact).behind) members.push(artifact);
        } catch {
          /* gone meanwhile */
        }
      }
    }
    const behind = list || members.length > 0;
    return { ...rest, behind, ...(behind ? { behindBy: { list, members } } : {}) };
  }

  /** A collection as a client sees it. */
  view(record: CollectionRecord): CollectionView {
    const items: CollectionItemView[] = shownOrder(record.items, record.sections).map((item) => {
      const artifact = this.o.store.get(item.artifact);
      const shared: Record<string, CollectionMemberState> = {};
      for (const [site, share] of Object.entries(record.shares)) shared[site] = this.memberState(share, site, item, artifact);
      return { ...item, summary: artifact ? this.summary(artifact) : null, ...(Object.keys(shared).length ? { shared } : {}) };
    });
    const suggested: CollectionSuggestion[] = [];
    for (const { id, source } of this.suggestedIds(record)) {
      const artifact = this.o.store.get(id);
      if (artifact) suggested.push({ ...this.summary(artifact), source });
    }
    const shares: Record<string, CollectionSiteShare> = {};
    for (const [site, share] of Object.entries(record.shares)) shares[site] = this.siteShare(record, site, share);
    const { items: _items, pending: _pending, dismissed: _dismissed, ended, shares: _shares, ...rest } = record;
    return { ...rest, items, shares, suggested, ...(ended && Object.keys(ended).length ? { ended } : {}) };
  }

  /**
   * After the person's change: each site the collection is shared on with automatic updates, whose shared copy now
   * shows something else than the collection here, is sent it a while later ({@link later}).
   */
  private sendChanges(record: CollectionRecord): void {
    for (const [site, share] of Object.entries(record.shares)) {
      if (share.auto && this.listBehind(record, site, share)) this.later(record.id, site);
    }
  }

  /** `GET collections[?artifact=]`. */
  list(artifact?: unknown): CollectionView[] {
    const id = artifact === undefined || artifact === null || artifact === '' ? null : (artifactIdOf(artifact) ?? String(artifact));
    return this.all()
      .filter((c) => !id || c.items.some((i) => i.artifact === id))
      .map((c) => this.view(c));
  }

  /** The collections an artifact is in, for the Library's list (`Artifact list`). */
  ofArtifact(id: string): Array<{ id: string; title: string }> {
    return this.all()
      .filter((c) => c.items.some((i) => i.artifact === id))
      .map((c) => ({ id: c.id, title: c.title }));
  }

  /** The collections an artifact is a member of on a site, with its address inside each (`Shares`). */
  memberOf(id: string, site: string): Array<{ id: string; title: string; url: string }> {
    const record = this.o.store.get(id);
    if (!record?.share) return [];
    const out: Array<{ id: string; title: string; url: string }> = [];
    for (const c of this.all()) {
      const share = c.shares[site];
      if (share?.sync === 'live') continue;
      const shareId = share?.members[id];
      if (share && shareId && shareId === record.share.id) out.push({ id: c.id, title: c.title, url: `${share.url}/${shareId}` });
    }
    return out;
  }

  private sharedAnywhere(record: CollectionRecord): boolean {
    return Object.keys(record.shares).length > 0;
  }

  // ---- making and changing ---------------------------------------------------------------------------------------------

  private title(raw: unknown): string {
    const title = cleanText(raw, COLLECTION_TITLE_MAX);
    if (!title) throw new OpenArtifactsError('invalid_argument', 'title: a collection needs a title.');
    return title;
  }

  private follow(raw: unknown, caller: CollectionCaller): CollectionFollow | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (!COLLECTION_FOLLOWS.includes(raw as CollectionFollow)) throw new OpenArtifactsError('invalid_argument', 'follow: off, suggest or auto.');
    if (raw === 'auto' && caller.agent) throw notGranted('Adding a source’s new artifacts by themselves (follow auto)');
    return raw as CollectionFollow;
  }

  private sections(raw: unknown): string[] {
    if (!Array.isArray(raw)) throw new OpenArtifactsError('invalid_argument', 'sections: a list of section titles.');
    const out: string[] = [];
    for (const one of raw) {
      const name = cleanText(one, COLLECTION_SECTION_MAX);
      if (!name) throw new OpenArtifactsError('invalid_argument', 'sections: a section needs a title.');
      if (out.includes(name)) throw new OpenArtifactsError('invalid_argument', `sections: ${JSON.stringify(name)} twice.`);
      out.push(name);
    }
    if (out.length > COLLECTION_MAX_SECTIONS) throw new OpenArtifactsError('invalid_argument', `sections: at most ${COLLECTION_MAX_SECTIONS}.`);
    return out;
  }

  private source(raw: unknown): CollectionSource | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (!isRecord(raw)) throw new OpenArtifactsError('invalid_argument', 'source: { kind: "project", project } or { kind: "session", harness, session }.');
    if (raw.kind === 'project' && typeof raw.project === 'string' && raw.project.trim()) {
      if (!isAbsolute(raw.project)) throw new OpenArtifactsError('invalid_argument', 'source.project: an absolute folder.');
      return { kind: 'project', project: resolve(raw.project) };
    }
    if (raw.kind === 'session' && typeof raw.harness === 'string' && raw.harness && typeof raw.session === 'string' && raw.session) {
      return { kind: 'session', harness: raw.harness, session: raw.session };
    }
    throw new OpenArtifactsError('invalid_argument', 'source: { kind: "project", project } or { kind: "session", harness, session }.');
  }

  /** Artifact ids named in a request, each one that exists (a url or an id), once each. */
  private artifactIds(raw: unknown, field: string): string[] {
    if (!Array.isArray(raw)) throw new OpenArtifactsError('invalid_argument', `${field}: a list of artifact ids.`);
    const out: string[] = [];
    for (const one of raw) {
      const id = this.o.store.require(one).id;
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }

  private full(count: number): void {
    if (count > COLLECTION_MAX_ITEMS) {
      throw new OpenArtifactsError('too_large', `A collection holds at most ${COLLECTION_MAX_ITEMS} artifacts.`, { status: 413, current: { limit: 'collection_items', value: count } });
    }
  }

  /** `POST collections.create`. */
  create(body: Record<string, unknown>, caller: CollectionCaller): CollectionView {
    const title = this.title(body.title);
    const description = body.description === undefined || body.description === null ? '' : cleanText(body.description, COLLECTION_DESCRIPTION_MAX, true);
    const follow = this.follow(body.follow, caller) ?? 'suggest';
    const source = this.source(body.source);
    let ids = body.artifacts === undefined || body.artifacts === null ? [] : this.artifactIds(body.artifacts, 'artifacts');
    if (!ids.length && source && (body.artifacts === undefined || body.artifacts === null)) ids = this.sourceArtifacts(source).map((r) => r.id);
    this.full(ids.length);
    const at = now();
    let id = newCollectionId();
    const data = this.read();
    while (data.collections.some((c) => c.id === id)) id = newCollectionId();
    const record: CollectionRecord = {
      id,
      title,
      ...(description ? { description } : {}),
      items: ids.map((artifact) => ({ artifact, added_at: at })),
      ...(source ? { source } : {}),
      follow,
      shares: {},
      createdAt: at,
      updatedAt: at,
    };
    data.collections.push(record);
    this.write(data);
    this.told(record.id);
    return this.view(record);
  }

  /** `POST collections.update`. */
  update(body: Record<string, unknown>, caller: CollectionCaller): CollectionView {
    const current = this.require(body.id);
    if (
      caller.agent &&
      this.sharedAnywhere(current) &&
      (body.title !== undefined || body.description !== undefined || body.cover !== undefined || body.sections !== undefined || body.renameSection !== undefined)
    ) {
      throw notGranted('Changing a collection that is shared');
    }
    const title = body.title === undefined ? undefined : this.title(body.title);
    const description = body.description === undefined ? undefined : body.description === null ? '' : cleanText(body.description, COLLECTION_DESCRIPTION_MAX, true);
    const sections = body.sections === undefined ? undefined : this.sections(body.sections);
    const rename = body.renameSection === undefined || body.renameSection === null ? undefined : this.rename(body.renameSection, current);
    if (rename && sections !== undefined) throw new OpenArtifactsError('invalid_argument', 'renameSection: not with sections in the same call.');
    const follow = this.follow(body.follow, caller);
    let cover: string | null | undefined;
    if (body.cover === null) cover = null;
    else if (body.cover !== undefined) {
      cover = this.o.store.require(body.cover).id;
      if (!current.items.some((i) => i.artifact === cover)) throw new OpenArtifactsError('invalid_argument', `cover: ${artifactUrl(cover)} is not in the collection.`);
    }
    const record = this.patch(current.id, (c) => {
      if (title !== undefined) c.title = title;
      if (description !== undefined) {
        if (description) c.description = description;
        else delete c.description;
      }
      if (sections !== undefined) {
        if (sections.length) c.sections = sections;
        else delete c.sections;
        // An item whose section is gone moves before the first section.
        for (const item of c.items) if (item.section !== undefined && !sections.includes(item.section)) delete item.section;
      }
      if (rename && c.sections) {
        // In place: its artifacts stay in it.
        c.sections = c.sections.map((name) => (name === rename.from ? rename.to : name));
        for (const item of c.items) if (item.section === rename.from) item.section = rename.to;
      }
      if (follow !== undefined) c.follow = follow;
      if (cover === null) delete c.cover;
      else if (cover !== undefined) c.cover = cover;
      c.updatedAt = now();
    });
    if (!caller.agent) this.sendChanges(record);
    return this.view(record);
  }

  /** `renameSection` of `collections.update`: a section of the collection, and a title no other section has. */
  private rename(raw: unknown, current: CollectionRecord): { from: string; to: string } {
    if (!isRecord(raw)) throw new OpenArtifactsError('invalid_argument', 'renameSection: { from, to }.');
    const from = cleanText(raw.from, COLLECTION_SECTION_MAX);
    const to = cleanText(raw.to, COLLECTION_SECTION_MAX);
    const sections = current.sections ?? [];
    if (!sections.includes(from)) throw new OpenArtifactsError('invalid_argument', `renameSection.from: the collection has no section ${JSON.stringify(from)}.`);
    if (!to) throw new OpenArtifactsError('invalid_argument', 'renameSection.to: a section needs a title.');
    if (to !== from && sections.includes(to)) throw new OpenArtifactsError('invalid_argument', `renameSection.to: the collection has a section ${JSON.stringify(to)} already.`);
    return { from, to };
  }

  /** `POST collections.delete`: refused while it is shared anywhere. */
  delete(body: Record<string, unknown>, caller: CollectionCaller): { deleted: true } {
    const current = this.require(body.id);
    const sites = Object.keys(current.shares);
    if (sites.length) {
      throw new OpenArtifactsError(COLLECTION_SHARED, `The collection ${current.id} is shared on ${sites.join(', ')}: stop sharing it first.`, {
        status: 409,
        fix: caller.agent ? 'Stopping it is for the person to decide.' : `open-artifacts collection share ${current.id} --stop --site ${sites[0]}`,
      });
    }
    const data = this.read();
    data.collections = data.collections.filter((c) => c.id !== current.id);
    this.write(data);
    this.progress.delete(current.id);
    this.told(current.id, true);
    return { deleted: true };
  }

  /** `POST collections.items`: exactly one of `items`, `add`, `remove`, `dismiss`. */
  items(body: Record<string, unknown>, caller: CollectionCaller): { collection: CollectionView; waiting?: string[] } {
    const current = this.require(body.id);
    const given = (['items', 'add', 'remove', 'dismiss'] as const).filter((k) => body[k] !== undefined && body[k] !== null);
    if (given.length !== 1) throw new OpenArtifactsError('invalid_argument', 'Send one of items, add, remove or dismiss.');
    const kind = given[0]!;
    const shared = this.sharedAnywhere(current);
    const section = body.section === undefined || body.section === null ? undefined : cleanText(body.section, COLLECTION_SECTION_MAX);
    if (section !== undefined && !(current.sections ?? []).includes(section)) throw new OpenArtifactsError('invalid_argument', `section: the collection has no section ${JSON.stringify(section)}.`);
    if (section !== undefined && kind !== 'add') throw new OpenArtifactsError('invalid_argument', 'section goes with add.');
    if (caller.agent && shared) {
      if (kind !== 'add') throw notGranted('Changing the artifacts of a collection that is shared');
      // An agent's add to a shared collection waits for the person, among the suggested artifacts.
      const ids = this.artifactIds(body.add, 'add').filter((id) => !current.items.some((i) => i.artifact === id));
      const record = this.patch(current.id, (c) => {
        const pending = c.pending ?? [];
        for (const id of ids) if (!pending.includes(id)) pending.push(id);
        if (pending.length) c.pending = pending;
        if (c.dismissed) c.dismissed = c.dismissed.filter((id) => !ids.includes(id));
      });
      return { collection: this.view(record), waiting: ids };
    }
    const at = now();
    let record: CollectionRecord;
    if (kind === 'items') {
      if (!Array.isArray(body.items)) throw new OpenArtifactsError('invalid_argument', 'items: the complete list, in order.');
      const before = new Map(current.items.map((i) => [i.artifact, i]));
      const next: CollectionItem[] = [];
      for (const raw of body.items) {
        if (!isRecord(raw)) throw new OpenArtifactsError('invalid_argument', 'items: each one { artifact, section?, hidden? }.');
        const id = before.has(String(raw.artifact)) ? String(raw.artifact) : this.o.store.require(raw.artifact).id;
        if (next.some((i) => i.artifact === id)) throw new OpenArtifactsError('invalid_argument', `items: ${artifactUrl(id)} twice.`);
        const sec = raw.section === undefined || raw.section === null ? undefined : cleanText(raw.section, COLLECTION_SECTION_MAX);
        if (sec !== undefined && !(current.sections ?? []).includes(sec)) throw new OpenArtifactsError('invalid_argument', `items: the collection has no section ${JSON.stringify(sec)}.`);
        if (raw.hidden !== undefined && raw.hidden !== null && typeof raw.hidden !== 'boolean') throw new OpenArtifactsError('invalid_argument', 'items: hidden is true or false.');
        next.push({ artifact: id, ...(sec !== undefined ? { section: sec } : {}), ...(raw.hidden === true ? { hidden: true } : {}), added_at: before.get(id)?.added_at ?? at });
      }
      this.full(next.length);
      record = this.patch(current.id, (c) => {
        c.items = next;
        if (c.cover && !next.some((i) => i.artifact === c.cover)) delete c.cover;
        c.pending = (c.pending ?? []).filter((id) => !next.some((i) => i.artifact === id));
        if (!c.pending.length) delete c.pending;
        c.updatedAt = at;
      });
    } else if (kind === 'add') {
      const ids = this.artifactIds(body.add, 'add').filter((id) => !current.items.some((i) => i.artifact === id));
      this.full(current.items.length + ids.length);
      record = this.patch(current.id, (c) => {
        for (const id of ids) if (!c.items.some((i) => i.artifact === id)) c.items.push({ artifact: id, ...(section !== undefined ? { section } : {}), added_at: at });
        if (c.pending) c.pending = c.pending.filter((id) => !c.items.some((i) => i.artifact === id));
        if (c.pending && !c.pending.length) delete c.pending;
        if (c.dismissed) c.dismissed = c.dismissed.filter((id) => !ids.includes(id));
        if (c.dismissed && !c.dismissed.length) delete c.dismissed;
        c.updatedAt = at;
      });
    } else if (kind === 'remove') {
      if (!Array.isArray(body.remove)) throw new OpenArtifactsError('invalid_argument', 'remove: a list of artifact ids.');
      const ids = body.remove.map((one) => artifactIdOf(one) ?? String(one));
      record = this.patch(current.id, (c) => {
        c.items = c.items.filter((i) => !ids.includes(i.artifact));
        if (c.cover && ids.includes(c.cover)) delete c.cover;
        c.updatedAt = at;
      });
    } else {
      if (!Array.isArray(body.dismiss)) throw new OpenArtifactsError('invalid_argument', 'dismiss: a list of artifact ids.');
      const ids = body.dismiss.map((one) => artifactIdOf(one) ?? String(one));
      record = this.patch(current.id, (c) => {
        const dismissed = c.dismissed ?? [];
        for (const id of ids) if (!dismissed.includes(id)) dismissed.push(id);
        c.dismissed = dismissed;
        if (c.pending) c.pending = c.pending.filter((id) => !ids.includes(id));
        if (c.pending && !c.pending.length) delete c.pending;
      });
    }
    // The person's change to a collection shared with automatic updates goes there by itself.
    if (kind !== 'dismiss') this.sendChanges(record);
    return { collection: this.view(record) };
  }

  // ---- following a source -------------------------------------------------------------------------------------------------

  /**
   * A new artifact: each collection that follows its source with `auto` takes it (an `audit:` line each), and where
   * such a collection is shared with automatic updates on, it is sent there after {@link CollectionsOptions.autoDelayMs}.
   */
  created(record: ArtifactRecord): void {
    let data: CollectionsFile;
    try {
      data = this.read();
    } catch {
      return;
    }
    const added: CollectionRecord[] = [];
    for (const c of data.collections) {
      if (c.follow === 'off' || !c.source) continue;
      if (c.items.some((i) => i.artifact === record.id) || (c.dismissed ?? []).includes(record.id)) continue;
      if (!this.sourceArtifacts(c.source).some((r) => r.id === record.id)) continue;
      // `suggest`: it is suggested now (nothing is written: the suggestions are read from the source).
      if (c.follow === 'suggest') {
        this.told(c.id);
        continue;
      }
      if (c.items.length >= COLLECTION_MAX_ITEMS) continue;
      c.items.push({ artifact: record.id, added_at: now() });
      c.items = shownOrder(c.items, c.sections);
      c.updatedAt = now();
      added.push(c);
    }
    if (!added.length) return;
    this.write(data);
    for (const c of added) {
      this.told(c.id);
      const from = c.source!.kind === 'project' ? `the project ${c.source!.project}` : `the session ${c.source!.harness} ${c.source!.session}`;
      this.o.log(`audit: added ${record.id} to the collection ${c.id} by itself (it follows ${from})`);
      for (const [site, share] of Object.entries(c.shares)) if (share.auto) this.later(c.id, site);
    }
  }

  /** Sends a collection to a site a while from now (once, however many artifacts were added meanwhile). */
  private later(id: string, site: string): void {
    if (this.closed) return;
    const key = `${id} ${site}`;
    clearTimeout(this.timers.get(key));
    const timer = setTimeout(() => {
      this.timers.delete(key);
      // Never shared anew by itself: only while it is still shared there with automatic updates.
      let kept: CollectionShare | undefined;
      try {
        kept = this.require(id).shares[site];
      } catch {
        return;
      }
      if (!kept?.auto) return;
      // A send under way: this change goes with the next one.
      if (this.running.has(key)) {
        this.later(id, site);
        return;
      }
      const before = this.progress.get(id)?.[site];
      this.share({ id, site }, { automatic: true }).catch((error) => {
        const failed = error instanceof OpenArtifactsError ? error : new OpenArtifactsError('error', message(error));
        this.o.log(`collections: sending ${id} to ${site} by itself failed: ${failed.code}: ${failed.message}`);
        // Refused before anything was sent (sharing or the site turned off, the quota): said in the progress, as a failed send is.
        if (this.progress.get(id)?.[site] === before) {
          this.setProgress(id, site, { phase: 'failed', artifacts_done: 0, artifacts_total: 0, current: null, error: failed.message, code: failed.code, failures: [], at: now() });
        }
      });
    }, this.o.autoDelayMs ?? 30_000);
    timer.unref?.();
    this.timers.set(key, timer);
  }

  // ---- sharing ---------------------------------------------------------------------------------------------------------

  /** The site a share route names (unset: the default site). */
  private async site(raw: unknown, check = true): Promise<SiteEntry> {
    return (await this.target(raw, undefined, check)).entry;
  }

  /**
   * The site a share route names (unset: the default site) and the way the collection is shared there: the one asked
   * for, else the way it is shared there now, else the first the site offers collections for (`live` first). `check`:
   * the site must offer collections that way (read again once when it seems not to), and a live site needs this
   * computer signed in.
   */
  private async target(raw: unknown, rawSync: unknown, check = true, kept?: CollectionShare): Promise<Target> {
    if (rawSync !== undefined && rawSync !== null && rawSync !== '' && rawSync !== 'snapshot' && rawSync !== 'live') throw new OpenArtifactsError('invalid_argument', 'sync: snapshot or live.');
    const asked = rawSync === 'snapshot' || rawSync === 'live' ? rawSync : null;
    const id = raw === undefined || raw === null || raw === '' ? this.o.sites.defaultId() : raw;
    if (!id) throw new OpenArtifactsError('invalid_argument', 'No site to share to: name one.', { fix: 'open-artifacts site list shows the sites; pass --site <name>.' });
    const entry = this.o.sites.require(id);
    const known = kept?.sync ?? (kept ? 'snapshot' : null);
    if (!check) return { entry, sync: asked ?? known ?? 'snapshot' };
    const pick = (): SyncMode | null => {
      const caps = this.o.sites.caps(entry);
      const live = !!this.o.link && !!caps.live?.collections;
      const snapshot = !!entry.url && !!caps.snapshot?.collections;
      if (asked) return (asked === 'live' ? live : snapshot) ? asked : null;
      if (known) return known;
      // `live` first, as the site lists them; live only once this computer is signed in there, when it has snapshots too.
      if (live && (entry.remote || !snapshot)) return 'live';
      if (snapshot) return 'snapshot';
      return null;
    };
    let sync = pick();
    if (!sync) {
      // Read the site again once: it may offer them since.
      await this.o.sites.refresh(entry).catch(() => undefined);
      sync = pick();
    }
    if (!sync) {
      const caps = this.o.sites.caps(entry);
      if (asked === 'snapshot' && !caps.snapshot) throw new OpenArtifactsError(COLLECTIONS_UNSUPPORTED, `${entry.id} does not take snapshots: a collection is shared as snapshots of its artifacts.`, { status: 422 });
      if (asked === 'live' && !caps.live) throw new OpenArtifactsError(COLLECTIONS_UNSUPPORTED, `${entry.id} does not offer live artifacts.`, { status: 422 });
      if (!asked && !caps.snapshot && !caps.live?.collections) {
        throw new OpenArtifactsError(COLLECTIONS_UNSUPPORTED, `${entry.id} does not take snapshots: a collection is shared as snapshots of its artifacts.`, { status: 422 });
      }
      throw new OpenArtifactsError(COLLECTIONS_UNSUPPORTED, `${entry.id} does not offer collections${asked ? ` for ${asked === 'live' ? 'live artifacts' : 'snapshots'}` : ''}.`, {
        status: 422,
        fix: 'Share its artifacts one by one, or choose a site that offers collections.',
      });
    }
    if (sync === 'live' && (!entry.remote || !this.o.link?.remotes.get(entry.remote)?.refreshToken)) {
      throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${entry.id} for live artifacts.`, { status: 401, fix: `open-artifacts site login ${entry.id}` });
    }
    return { entry, sync };
  }

  /** The Link client of a live site; a refusal for a missing scope says how to connect again. */
  private liveClient(entry: SiteEntry): ReturnType<NonNullable<CollectionsOptions['link']>['collectionsClient']> {
    if (!this.o.link || !entry.remote) throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${entry.id} for live artifacts.`, { status: 401, fix: `open-artifacts site login ${entry.id}` });
    return this.o.link.collectionsClient(entry.remote);
  }

  /** A live site's refusal, with what to do when this computer's connection lacks the `share` scope. */
  private liveRefusal(entry: SiteEntry, error: unknown): OpenArtifactsError {
    const e = error instanceof OpenArtifactsError ? error : new OpenArtifactsError((error as OpenArtifactsError)?.code ?? 'error', message(error));
    if (e.code !== 'scope_missing') return e;
    if (entry.remote) this.o.link?.forgetHello(entry.remote);
    return new OpenArtifactsError('scope_missing', `This computer was connected to ${entry.id} before it could change collections there: connect it again to allow that.`, {
      status: 403,
      fix: `open-artifacts site login ${entry.id} (the person approves again).`,
    });
  }

  private requireEnabled(entry: SiteEntry): void {
    if (!this.o.sites.sharing().enabled) {
      throw new OpenArtifactsError(WEB_SHARE_DISABLED, 'Sharing to the web is turned off on this computer (sharing.enabled is false).', {
        status: 403,
        fix: 'The person turns it on in the settings (Sharing), or runs open-artifacts config set sharing.enabled true.',
      });
    }
    const off = this.o.sites.disabled(entry);
    if (off) throw off;
  }

  /** What a send of the collection to a site would do with each item. */
  private plan(record: CollectionRecord, entry: SiteEntry): { reused: string[]; uploads: ArtifactRecord[]; skipped: Array<{ artifact: string; code: string; message: string }> } {
    const reused: string[] = [];
    const uploads: ArtifactRecord[] = [];
    const skipped: Array<{ artifact: string; code: string; message: string }> = [];
    for (const item of shownOrder(record.items, record.sections)) {
      if (item.hidden) {
        const artifact = this.o.store.get(item.artifact);
        if (artifact) skipped.push({ artifact: artifact.id, code: 'hidden', message: 'Hidden: kept here and left out of shared copies.' });
        continue;
      }
      const artifact = this.o.store.get(item.artifact);
      if (!artifact) continue;
      if (artifact.share) {
        const at = this.o.sites.siteIdOfEndpoint(artifact.share.endpoint);
        if (at === entry.id) reused.push(artifact.id);
        else skipped.push({ artifact: artifact.id, code: 'conflict', message: `Its snapshot is on ${at}: an artifact has one snapshot on the web.` });
        continue;
      }
      uploads.push(artifact);
    }
    return { reused, uploads, skipped };
  }

  /** What a send of the collection to a live site would do with each item: in it as it is live there, published first, or left out. */
  private livePlan(record: CollectionRecord, entry: SiteEntry): { reused: string[]; publishes: ArtifactRecord[]; skipped: Array<{ artifact: string; code: string; message: string }> } {
    const reused: string[] = [];
    const publishes: ArtifactRecord[] = [];
    const skipped: Array<{ artifact: string; code: string; message: string }> = [];
    for (const item of shownOrder(record.items, record.sections)) {
      if (item.hidden) {
        const artifact = this.o.store.get(item.artifact);
        if (artifact) skipped.push({ artifact: artifact.id, code: 'hidden', message: 'Hidden: kept here and left out of shared copies.' });
        continue;
      }
      const artifact = this.o.store.get(item.artifact);
      if (!artifact) continue;
      if (artifact.remote) {
        if (artifact.remote.name === entry.remote) reused.push(artifact.id);
        else skipped.push({ artifact: artifact.id, code: 'conflict', message: `It is live on ${this.o.sites.siteIdOfRemote(artifact.remote.name)}: an artifact is live on one site.` });
        continue;
      }
      publishes.push(artifact);
    }
    return { reused, publishes, skipped };
  }

  /** Places of the account's share limit left at the site, or `null` when it cannot be read. */
  private async placesLeft(endpoint: string): Promise<number | null> {
    try {
      const account = await this.o.webShare.account(endpoint, true);
      if (!account.limits || !account.usage) return null;
      return Math.max(0, account.limits.shares - account.usage.shares);
    } catch {
      return null;
    }
  }

  /** `GET collections.share.facts?id=&site=`. */
  async shareFacts(rawId: unknown, rawSite: unknown, rawSync?: unknown): Promise<CollectionShareFacts> {
    const record = this.require(rawId);
    const entry = await this.site(rawSite, false);
    let refusal: OpenArtifactsError | null = null;
    let sync: SyncMode = 'snapshot';
    try {
      sync = (await this.target(entry.id, rawSync, true, record.shares[entry.id])).sync;
      this.requireEnabled(entry);
    } catch (error) {
      refusal = error as OpenArtifactsError;
      if (rawSync === 'live') sync = 'live';
    }
    if (sync === 'live') {
      const plan = this.livePlan(record, entry);
      return {
        id: record.id,
        site: entry.id,
        endpoint: entry.liveUrl ?? entry.url ?? '',
        signedIn: !!entry.remote && !!this.o.link?.remotes.get(entry.remote)?.refreshToken,
        reused: plan.reused,
        uploads: [],
        skipped: plan.skipped,
        places: { needed: 0, left: null },
        sync: 'live',
        publishes: plan.publishes.map((artifact) => artifact.id),
        can_share: !refusal,
        ...(refusal ? { refusal: { code: refusal.code, message: refusal.message } } : {}),
        terms_url: '',
        privacy_url: '',
      };
    }
    const endpoint = entry.url ?? '';
    const signedIn = !!endpoint && !!this.o.webShare.signedInUser(endpoint);
    const plan = this.plan(record, entry);
    const uploads: CollectionShareFacts['uploads'] = [];
    const skipped = [...plan.skipped];
    let terms = { terms_url: '', privacy_url: '' };
    if (!refusal) {
      for (const artifact of plan.uploads) {
        try {
          const facts = await this.o.webShare.facts(artifact.id, endpoint);
          terms = { terms_url: facts.terms_url, privacy_url: facts.privacy_url };
          if (facts.can_share) uploads.push({ artifact: artifact.id, files: facts.files, bytes: facts.bytes });
          else skipped.push({ artifact: artifact.id, code: facts.refusal?.code ?? 'error', message: facts.refusal?.message ?? 'It cannot be shared.' });
        } catch (error) {
          skipped.push({ artifact: artifact.id, code: (error as OpenArtifactsError).code ?? 'error', message: message(error) });
        }
      }
      if (!terms.terms_url) {
        const meta = await this.o.webShare.serviceMeta(endpoint).catch(() => null);
        if (meta) terms = { terms_url: meta.terms_url, privacy_url: meta.privacy_url };
      }
    }
    const left = signedIn && !refusal ? await this.placesLeft(endpoint) : null;
    if (!refusal && left !== null && uploads.length > left) {
      refusal = new OpenArtifactsError('quota_exceeded', `Sharing it would upload ${uploads.length} artifact(s); the account has room for ${left} more share(s).`, { status: 403, current: { limit: 'shares', value: uploads.length } });
    }
    return {
      id: record.id,
      site: entry.id,
      endpoint,
      signedIn,
      reused: plan.reused,
      uploads,
      skipped,
      places: { needed: uploads.length, left },
      can_share: !refusal,
      ...(refusal ? { refusal: { code: refusal.code, message: refusal.message, ...(isRecord(refusal.current) ? (refusal.current as WebShareErrorDetail) : {}) } } : {}),
      ...terms,
    };
  }

  private setProgress(id: string, site: string, progress: CollectionShareProgress): void {
    const all = this.progress.get(id) ?? {};
    const kept: CollectionShareProgress = { ...progress, failures: [...(progress.failures ?? [])], at: now() };
    all[site] = kept;
    this.progress.set(id, all);
    this.o.emit?.({ type: 'collections/progress', id, site, progress: kept });
  }

  /** One artifact that did not go, as the progress lists it. */
  private failureOf(artifact: string, error: OpenArtifactsError): CollectionShareFailure {
    const title = this.o.store.get(artifact)?.title;
    return { artifact, ...(title ? { title } : {}), code: error.code, message: error.message };
  }

  /** `collections.share.status` and the answer of the share routes (without what live sites say: {@link liveView}). */
  shareView(id: string): CollectionShareView {
    return { collection: this.view(this.require(id)), progress: { ...(this.progress.get(id) ?? {}) } };
  }

  /**
   * {@link shareView} with, for each live site it is shared on, where its access is changed and (`here`) that access
   * as the site says it, without waiting long for a slow site.
   */
  async liveView(id: string): Promise<CollectionShareView> {
    const view = this.shareView(id);
    const link = this.o.link;
    if (!link) return view;
    const live: NonNullable<CollectionShareView['live']> = {};
    const wait = this.o.liveWaitMs ?? 1_500;
    for (const [site, share] of Object.entries(view.collection.shares)) {
      if (share.sync !== 'live') continue;
      const entry = this.o.sites.get(site);
      const remote = entry?.remote;
      if (!entry || !remote) {
        live[site] = { manage: 'reconnect' };
        continue;
      }
      if (!link.collectionAccess(remote) && link.remotes.get(remote)?.refreshToken) {
        await within(
          Promise.resolve()
            .then(() => link.hello(remote, 5 * 60_000, Math.max(wait, 5_000)))
            .catch(() => null),
          wait,
        );
      }
      const access = link.collectionAccess(remote);
      if (!access) continue;
      const manage = !access.offered ? 'site' : access.scoped && link.remotes.get(remote)?.refreshToken ? 'here' : 'reconnect';
      let sharing: ShareView | undefined;
      if (manage === 'here') {
        const reading = Promise.resolve()
          .then(() => link.collectionsClient(remote).collectionShareView(share.id, { timeoutMs: 10_000 }))
          .catch((error) => {
            if ((error as OpenArtifactsError).code === 'scope_missing') link.forgetHello(remote);
            this.o.log(`collections: could not read the sharing of ${id} on ${site}: ${message(error)}`);
            return undefined;
          });
        sharing = await within(reading, wait);
      }
      live[site] = { manage, ...(sharing ? { sharing } : {}) };
    }
    if (Object.keys(live).length) view.live = live;
    return view;
  }

  /** `GET collections.share.status?id=[&fresh=1]`: `fresh` reads each of its shares from its site again. */
  async shareStatus(rawId: unknown, fresh: boolean): Promise<CollectionShareView> {
    const record = this.require(rawId);
    if (fresh) {
      for (const [site, share] of Object.entries(record.shares)) {
        if (share.sync === 'live') {
          const entry = this.o.sites.get(site);
          let found: SiteCollection | undefined;
          try {
            if (!entry) throw new OpenArtifactsError('not_found', `${site} is not on the list.`);
            found = (await this.liveClient(entry).collections({ timeoutMs: 10_000 })).collections.find((c) => c.id === share.id);
          } catch (error) {
            this.o.log(`collections: could not read ${record.id} on ${site}: ${message(error)}`);
            continue;
          }
          if (found) {
            this.patch(record.id, (c) => {
              if (c.shares[site]?.id === share.id) c.shares[site]!.updated_at = found!.updatedAt;
            });
          } else this.ended(record.id, site, share, 'gone');
          continue;
        }
        let remote: WebCollection | null = null;
        try {
          remote = (await this.o.webShare.collectionClient(share.endpoint).getCollection(share.id)).collection;
        } catch (error) {
          if ((error as OpenArtifactsError).code !== 'not_found') {
            this.o.log(`collections: could not read ${record.id} on ${site}: ${message(error)}`);
            continue;
          }
        }
        if (remote && remote.status === 'live') {
          this.patch(record.id, (c) => {
            if (c.shares[site]?.id === share.id) c.shares[site]!.updated_at = remote!.updated_at;
          });
          continue;
        }
        this.ended(record.id, site, share, remote?.status === 'removed' ? 'removed' : remote?.status === 'revoked' ? 'revoked' : 'gone', remote?.removed_reason);
      }
    }
    return this.liveView(record.id);
  }

  /** A collection's share on a site ended without this computer stopping it: kept as `ended` until it is shared there again. */
  private ended(id: string, site: string, share: CollectionShare, status: CollectionEnded['status'], reason?: string): void {
    this.patch(id, (c) => {
      if (c.shares[site]?.id !== share.id) return;
      delete c.shares[site];
      c.ended = { ...(c.ended ?? {}), [site]: { status, url: share.url, ...(reason ? { reason } : {}), at: now() } };
    });
    this.o.log(`collections: ${id} is no longer shared on ${site} (${status})`);
    this.o.changed(Object.keys(share.members));
  }

  /** The service ended these member shares (members with no page of their own in no live collection any more): forgotten here. */
  private forgetRevoked(endpoint: string, revoked: string[], before: Record<string, string> = {}): string[] {
    const forgotten: string[] = [];
    if (!revoked.length) return forgotten;
    const wanted = new Set(revoked);
    for (const record of this.o.store.list()) {
      if (record.share && record.share.endpoint === endpoint && wanted.has(record.share.id)) {
        if (this.o.webShare.dropShare(record.id, record.share.id)) forgotten.push(record.id);
      }
    }
    // Those in the trash: their records are not in the list. The members the list had before, and every collection's.
    const candidates: Array<[string, string]> = Object.entries(before);
    for (const c of this.all()) for (const share of Object.values(c.shares)) if (share.endpoint === endpoint) candidates.push(...Object.entries(share.members));
    for (const [artifact, shareId] of candidates) {
      if (!wanted.has(shareId) || forgotten.includes(artifact)) continue;
      const trashed = this.o.store.trashed(artifact);
      if (trashed?.share?.id === shareId) {
        this.o.store.updateTrashed(artifact, { share: null });
        forgotten.push(artifact);
        this.o.log(`share: ${artifact} (in the trash) is no longer shared at ${endpoint}: it left its last collection there`);
      }
    }
    return forgotten;
  }

  /** The list a send of the collection gives the site: its items that are shared there now, in order. */
  private listing(record: CollectionRecord, entry: SiteEntry): { items: Array<{ share: string; section?: string }>; members: Record<string, string>; cover: string | null; sent: CollectionSent } {
    const items: Array<{ share: string; section?: string }> = [];
    const members: Record<string, string> = {};
    for (const item of shownOrder(record.items, record.sections)) {
      if (item.hidden) continue;
      const artifact = this.o.store.get(item.artifact);
      if (!artifact?.share || this.o.sites.siteIdOfEndpoint(artifact.share.endpoint) !== entry.id) continue;
      if (Object.values(members).includes(artifact.share.id)) continue;
      items.push({ share: artifact.share.id, ...(item.section !== undefined ? { section: item.section } : {}) });
      members[artifact.id] = artifact.share.id;
    }
    const coverArtifact = record.cover ?? null;
    const cover = coverArtifact && members[coverArtifact] ? members[coverArtifact] : null;
    const sections = record.sections ?? [];
    const sent: CollectionSent = {
      title: record.title,
      description: record.description ?? '',
      sections,
      cover,
      items: items.map((i) => [i.share, i.section && sections.includes(i.section) ? i.section : null]),
    };
    return { items, members, cover, sent };
  }

  /**
   * `POST collections.share`: uploads what is not on the site yet (one after another), sends new revisions of members
   * that changed (`update`), then the list. An artifact that could not be uploaded is left out and said in the
   * progress (`failed`); the list goes all the same. `automatic`: a send after a source's new artifact was added.
   */
  async share(body: Record<string, unknown>, how: { automatic?: boolean } = {}): Promise<CollectionShareView> {
    const record = this.require(body.id);
    const siteId = body.site === undefined || body.site === null || body.site === '' ? this.o.sites.defaultId() : body.site;
    const kept = typeof siteId === 'string' ? record.shares[this.o.sites.get(siteId)?.id ?? siteId] : undefined;
    const { entry, sync } = await this.target(body.site, body.sync, true, kept);
    if (kept && (kept.sync ?? 'snapshot') !== sync) {
      throw new OpenArtifactsError('conflict', `The collection ${record.id} is shared on ${entry.id} as ${kept.sync === 'live' ? 'live artifacts' : 'snapshots'} already.`, {
        status: 409,
        fix: `Stop it there first (open-artifacts collection share ${record.id} --stop --site ${entry.id}).`,
      });
    }
    this.requireEnabled(entry);
    const bool = (value: unknown, field: string): boolean | undefined => {
      if (value === undefined || value === null) return undefined;
      if (typeof value !== 'boolean') throw new OpenArtifactsError('invalid_argument', `${field}: true or false.`);
      return value;
    };
    const allowCopy = bool(body.allow_copy, 'allow_copy') ?? kept?.allow_copy ?? true;
    const auto = bool(body.auto, 'auto') ?? kept?.auto ?? false;
    const update = bool(body.update, 'update') ?? false;
    const key = `${record.id} ${entry.id}`;
    if (this.running.has(key)) throw new OpenArtifactsError('conflict', `The collection ${record.id} is being sent to ${entry.id} already.`, { status: 409 });
    if (sync === 'live') {
      const access = body.access === undefined || body.access === null ? undefined : body.access;
      if (access !== undefined && !ACCESS.includes(access as GeneralAccess)) throw new OpenArtifactsError('invalid_argument', 'access: restricted, link or public.');
      const role = body.role === undefined || body.role === null ? undefined : body.role;
      if (role !== undefined && !ROLES.includes(role as ShareRole)) throw new OpenArtifactsError('invalid_argument', 'role: viewer, commenter or editor.');
      if (role !== undefined && access !== undefined && access !== 'link') throw new OpenArtifactsError('invalid_argument', 'role is the role a link gives: with access link.');
      const work = this.sendLive(record.id, entry, this.livePlan(record, entry), { allowCopy, auto, automatic: how.automatic === true, access: access as GeneralAccess | undefined, role: role as ShareRole | undefined });
      this.running.set(key, work);
      try {
        await work;
      } finally {
        this.running.delete(key);
      }
      return this.liveView(record.id);
    }
    if (body.access !== undefined || body.role !== undefined) {
      throw new OpenArtifactsError('invalid_argument', 'A collection of snapshots is shared by its link: access and role are for a live site.');
    }
    const endpoint = entry.url!;
    const client = this.o.webShare.collectionClient(endpoint);
    const plan = this.plan(record, entry);
    if (plan.uploads.length) {
      const left = await this.placesLeft(endpoint);
      if (left !== null && plan.uploads.length > left) {
        throw new OpenArtifactsError('quota_exceeded', `Sharing it would upload ${plan.uploads.length} artifact(s); the account at ${entry.id} has room for ${left} more share(s).`, {
          status: 403,
          current: { limit: 'shares', value: plan.uploads.length },
        });
      }
    }
    const work = this.send(record.id, entry, client, plan, { allowCopy, auto, update, automatic: how.automatic === true });
    this.running.set(key, work);
    try {
      await work;
    } finally {
      this.running.delete(key);
    }
    return this.liveView(record.id);
  }

  /** The list a put of the collection gives a live site: its items live there now, in order. */
  private liveListing(record: CollectionRecord, entry: SiteEntry): { put: LinkCollectionPut; members: Record<string, string>; sent: CollectionSent } {
    const items: LinkCollectionPut['items'] = [];
    const members: Record<string, string> = {};
    for (const item of shownOrder(record.items, record.sections)) {
      if (item.hidden) continue;
      const artifact = this.o.store.get(item.artifact);
      if (!artifact?.remote || artifact.remote.name !== entry.remote || members[artifact.id]) continue;
      // A section the site keeps: one of the collection's sections, else before the first.
      const section = item.section && record.sections?.includes(item.section) ? item.section : null;
      items.push({ artifact: artifact.id, ...(section ? { section } : {}) });
      members[artifact.id] = artifact.id;
    }
    const cover = record.cover && members[record.cover] ? record.cover : null;
    const sent: CollectionSent = { title: record.title, description: record.description ?? '', sections: record.sections ?? [], cover, items: items.map((i) => [i.artifact, i.section ?? null]) };
    return {
      put: { title: record.title, ...(record.description ? { description: record.description } : {}), sections: record.sections ?? [], cover, items },
      members,
      sent,
    };
  }

  /**
   * A collection to a live site: publishes its artifacts that are not live there yet (one after another; one that
   * cannot go is left out and said in the progress), then puts the collection whole under its own id (a new id when
   * someone else's is that one), then, the first time, sets its general access when asked.
   */
  private async sendLive(
    id: string,
    entry: SiteEntry,
    plan: ReturnType<Collections['livePlan']>,
    options: { allowCopy: boolean; auto: boolean; automatic: boolean; access?: GeneralAccess; role?: ShareRole },
  ): Promise<void> {
    const link = this.o.link!;
    const remote = entry.remote!;
    const total = plan.publishes.length;
    const progress: CollectionShareProgress = { phase: 'uploading', artifacts_done: 0, artifacts_total: total, current: null, error: null, code: null, failures: [], at: now() };
    this.setProgress(id, entry.id, progress);
    let failure: OpenArtifactsError | null = null;
    const touched = new Set<string>();
    for (const artifact of plan.publishes) {
      progress.current = artifact.id;
      this.setProgress(id, entry.id, progress);
      try {
        const current = this.o.store.get(artifact.id);
        if (current && !current.remote) {
          await link.publish(current, remote);
          touched.add(artifact.id);
          if (options.automatic) this.o.log(`audit: published ${artifact.id} to ${entry.id} as a member of the collection ${id} by itself`);
        }
      } catch (error) {
        const failed = error instanceof OpenArtifactsError ? error : new OpenArtifactsError('error', message(error));
        failure ??= failed;
        progress.failures!.push(this.failureOf(artifact.id, failed));
        this.o.log(`collections: ${artifact.id} was left out of ${id} on ${entry.id}: ${failed.code}: ${failed.message}`);
      }
      progress.artifacts_done++;
    }
    progress.phase = 'listing';
    progress.current = null;
    this.setProgress(id, entry.id, progress);
    try {
      const record = this.require(id);
      const kept = record.shares[entry.id];
      const list = this.liveListing(record, entry);
      const client = this.liveClient(entry);
      let collection: SiteCollection;
      try {
        collection = (await client.putCollection({ ...list.put, id: kept?.id ?? record.id })).collection;
      } catch (error) {
        // Its id is someone else's on the site: made under a new one.
        if ((error as OpenArtifactsError).code !== 'conflict') throw error;
        collection = (await client.putCollection(list.put)).collection;
      }
      if (!kept && options.access !== undefined) {
        const giving = options.access;
        await client.changeCollectionShare({ id: collection.id, access: giving, ...(giving === 'link' ? { links: { [options.role ?? 'viewer']: true } as ShareRequest['links'] } : {}) });
      }
      const share: CollectionShare = {
        id: collection.id,
        url: collection.url,
        endpoint: entry.liveUrl ?? entry.url ?? '',
        sync: 'live',
        auto: options.auto,
        allow_copy: options.allowCopy,
        updated_at: collection.updatedAt,
        members: list.members,
        sent: list.sent,
      };
      const before = kept?.members ?? {};
      this.patch(id, (c) => {
        c.shares[entry.id] = share;
        if (c.ended) {
          delete c.ended[entry.id];
          if (!Object.keys(c.ended).length) delete c.ended;
        }
      });
      for (const artifact of [...Object.keys(before), ...Object.keys(list.members)]) touched.add(artifact);
      this.o.log(`collections: sent ${id} to ${entry.id} (${list.put.items.length} live artifact(s))`);
    } catch (error) {
      const failed = this.liveRefusal(entry, error);
      this.setProgress(id, entry.id, { ...progress, phase: 'failed', error: failed.message, code: failed.code });
      if (touched.size) this.o.changed([...touched]);
      throw failed;
    }
    this.setProgress(id, entry.id, failure ? { ...progress, phase: 'failed', error: failure.message, code: failure.code } : { ...progress, phase: 'done' });
    if (touched.size) this.o.changed([...touched]);
  }

  private async send(
    id: string,
    entry: SiteEntry,
    client: WebShareClient,
    plan: ReturnType<Collections['plan']>,
    options: { allowCopy: boolean; auto: boolean; update: boolean; automatic: boolean },
  ): Promise<void> {
    const endpoint = entry.url!;
    const total = plan.uploads.length;
    const progress: CollectionShareProgress = { phase: 'uploading', artifacts_done: 0, artifacts_total: total, current: null, error: null, code: null, failures: [], at: now() };
    this.setProgress(id, entry.id, progress);
    let failure: OpenArtifactsError | null = null;
    const touched = new Set<string>();
    for (const artifact of plan.uploads) {
      progress.current = artifact.id;
      this.setProgress(id, entry.id, progress);
      try {
        // Shared since the plan was made (by hand, meanwhile): used as it is.
        if (!this.o.store.get(artifact.id)?.share) {
          await this.o.webShare.share(artifact.id, { endpoint, allow_copy: options.allowCopy, visibility: 'collection' });
          if (options.auto) await this.o.webShare.settings(artifact.id, { auto: true });
          touched.add(artifact.id);
          if (options.automatic) this.o.log(`audit: shared ${artifact.id} on ${entry.id} as a member of the collection ${id} by itself (automatic updates)`);
        }
      } catch (error) {
        const failed = error instanceof OpenArtifactsError ? error : new OpenArtifactsError('error', message(error));
        failure ??= failed;
        progress.failures!.push(this.failureOf(artifact.id, failed));
        this.o.log(`collections: ${artifact.id} was left out of ${id} on ${entry.id}: ${failed.code}: ${failed.message}`);
      }
      progress.artifacts_done++;
    }
    if (options.update) {
      for (const artifactId of plan.reused) {
        try {
          if (this.o.webShare.status(artifactId).behind) {
            progress.current = artifactId;
            this.setProgress(id, entry.id, progress);
            await this.o.webShare.update(artifactId);
            touched.add(artifactId);
          }
        } catch (error) {
          const failed = error instanceof OpenArtifactsError ? error : new OpenArtifactsError('error', message(error));
          failure ??= failed;
          progress.failures!.push(this.failureOf(artifactId, failed));
          this.o.log(`collections: the new revision of ${artifactId} did not go to ${entry.id}: ${failed.code}: ${failed.message}`);
        }
      }
    }
    progress.phase = 'listing';
    progress.current = null;
    this.setProgress(id, entry.id, progress);
    try {
      const record = this.require(id);
      const list = this.listing(record, entry);
      const kept = record.shares[entry.id];
      let remote: WebCollection;
      let revoked: string[] = [];
      const create = async (): Promise<WebCollection> =>
        (
          await client.createCollection({
            title: record.title,
            ...(record.description ? { description: record.description } : {}),
            ...(record.sections?.length ? { sections: record.sections } : {}),
            ...(list.cover ? { cover: list.cover } : {}),
            items: list.items,
          })
        ).collection;
      if (!kept) remote = await create();
      else {
        try {
          await client.patchCollection(kept.id, { title: record.title, description: record.description ?? null, sections: record.sections ?? [] });
          const changed = await client.putCollectionItems(kept.id, list.items);
          revoked = changed.revoked;
          remote = changed.collection;
          if ((remote.cover ?? null) !== list.cover) remote = (await client.patchCollection(kept.id, { cover: list.cover })).collection;
        } catch (error) {
          const code = (error as OpenArtifactsError).code;
          if (code !== 'not_found' && code !== 'conflict') throw error;
          // Gone at the site (stopped elsewhere, taken down): made anew.
          const old = await client.getCollection(kept.id).then((got) => got.collection, () => null);
          if (old && old.status === 'live') throw error;
          this.o.log(`collections: ${id} was no longer shared on ${entry.id} (${old?.status ?? 'gone'}); sharing it anew`);
          remote = await create();
        }
      }
      const share: CollectionShare = {
        id: remote.id,
        url: remote.url,
        endpoint,
        auto: options.auto,
        allow_copy: options.allowCopy,
        updated_at: remote.updated_at,
        members: list.members,
        sent: list.sent,
      };
      const before = kept?.members ?? {};
      this.patch(id, (c) => {
        c.shares[entry.id] = share;
        if (c.ended) {
          delete c.ended[entry.id];
          if (!Object.keys(c.ended).length) delete c.ended;
        }
      });
      const forgotten = this.forgetRevoked(endpoint, revoked, before);
      for (const artifact of [...Object.keys(before), ...Object.keys(list.members), ...forgotten]) touched.add(artifact);
      this.o.log(`collections: sent ${id} to ${entry.id} (${list.items.length} artifact(s)${revoked.length ? `, ${revoked.length} share(s) ended by the service` : ''})`);
    } catch (error) {
      const failed = error instanceof OpenArtifactsError ? error : new OpenArtifactsError('error', message(error));
      this.setProgress(id, entry.id, { ...progress, phase: 'failed', error: failed.message, code: failed.code });
      if (touched.size) this.o.changed([...touched]);
      throw failed;
    }
    this.setProgress(id, entry.id, failure ? { ...progress, phase: 'failed', error: failure.message, code: failure.code } : { ...progress, phase: 'done' });
    if (touched.size) this.o.changed([...touched]);
  }

  /** `POST collections.share.settings { id, site, auto?, allow_copy? }`: every member's. */
  async shareSettings(body: Record<string, unknown>): Promise<{ view: CollectionShareView; said: string[]; site: string }> {
    const record = this.require(body.id);
    const entry = await this.site(body.site, false);
    const share = record.shares[entry.id];
    if (!share) throw new OpenArtifactsError('not_found', `The collection ${record.id} is not shared on ${entry.id}.`, { status: 404 });
    this.requireEnabled(entry);
    const bool = (value: unknown, field: string): boolean | undefined => {
      if (value === undefined || value === null) return undefined;
      if (typeof value !== 'boolean') throw new OpenArtifactsError('invalid_argument', `${field}: true or false.`);
      return value;
    };
    const auto = bool(body.auto, 'auto');
    const allowCopy = bool(body.allow_copy, 'allow_copy');
    const said: string[] = [];
    if (share.sync === 'live') {
      if (auto !== undefined || allowCopy !== undefined) {
        throw new OpenArtifactsError('unsupported', `A collection on ${entry.id} holds live artifacts: there are no automatic updates or copying to set; its sharing is set with sharing.`, { status: 422 });
      }
      if (!isRecord(body.sharing)) throw new OpenArtifactsError('invalid_argument', 'sharing: the change of its sharing on the site (access, links, reset, guests, members).');
      const { id: _id, settings, lan, ...change } = body.sharing as Record<string, unknown>;
      if (settings !== undefined || lan !== undefined) throw new OpenArtifactsError('invalid_argument', 'sharing: a collection has no settings and no sharing on this network.');
      if (change.access !== undefined && !ACCESS.includes(change.access as GeneralAccess)) throw new OpenArtifactsError('invalid_argument', 'sharing.access: restricted, link or public.');
      if (!Object.keys(change).length) throw new OpenArtifactsError('invalid_argument', 'sharing: nothing to change.');
      const remote = entry.remote;
      const access = remote && this.o.link ? (await this.o.link.hello(remote, 60_000, 5_000).catch(() => null), this.o.link.collectionAccess(remote)) : null;
      if (!access?.offered) {
        throw new OpenArtifactsError('unsupported', `${entry.id} does not let this computer change who may open a collection: it is set on the site.`, { status: 422, fix: 'Open it on the site and change its sharing there.' });
      }
      if (!access.scoped || !this.o.link?.remotes.get(remote!)?.refreshToken) throw this.liveRefusal(entry, new OpenArtifactsError('scope_missing', 'scope missing'));
      try {
        await this.liveClient(entry).changeCollectionShare({ ...(change as Omit<ShareRequest, 'id'>), id: share.id });
      } catch (error) {
        throw this.liveRefusal(entry, error);
      }
      said.push(`its sharing on ${entry.id}`);
      return { view: await this.liveView(record.id), said, site: entry.id };
    }
    if (body.sharing !== undefined) throw new OpenArtifactsError('unsupported', `A collection of snapshots on ${entry.id} is shared by its link: only automatic updates and copying change.`, { status: 422 });
    const failed: string[] = [];
    for (const [artifact, shareId] of Object.entries(share.members)) {
      if (this.o.store.get(artifact)?.share?.id !== shareId) continue;
      try {
        await this.o.webShare.settings(artifact, { ...(auto !== undefined ? { auto } : {}), ...(allowCopy !== undefined ? { allow_copy: allowCopy } : {}) });
      } catch (error) {
        failed.push(artifact);
        this.o.log(`collections: the settings of ${artifact} did not change: ${message(error)}`);
      }
    }
    this.patch(record.id, (c) => {
      const kept = c.shares[entry.id];
      if (!kept) return;
      if (auto !== undefined) kept.auto = auto;
      if (allowCopy !== undefined) kept.allow_copy = allowCopy;
    });
    if (auto !== undefined) said.push(`automatic updates ${auto ? 'on' : 'off'}`);
    if (allowCopy !== undefined) said.push(`copying ${allowCopy ? 'allowed' : 'not allowed'}`);
    this.o.changed(Object.keys(share.members));
    if (failed.length) {
      throw new OpenArtifactsError('error', `The settings changed for every member but ${failed.join(', ')}; try again.`, { status: 502 });
    }
    return { view: await this.liveView(record.id), said, site: entry.id };
  }

  /** `POST collections.share.stop { id, site }`: its link answers 404 from then on; members with no page of their own end. */
  async shareStop(body: Record<string, unknown>): Promise<{ view: CollectionShareView; site: string }> {
    const record = this.require(body.id);
    const entry = await this.site(body.site ?? (Object.keys(record.shares).length === 1 ? Object.keys(record.shares)[0] : undefined), false);
    const share = record.shares[entry.id];
    if (!share) throw new OpenArtifactsError('not_found', `The collection ${record.id} is not shared on ${entry.id}.`, { status: 404 });
    clearTimeout(this.timers.get(`${record.id} ${entry.id}`));
    let revoked: string[] = [];
    if (share.sync === 'live') {
      // To the person's trash there: it gives nobody anything; its artifacts stay live.
      try {
        await this.liveClient(entry).deleteCollection(share.id);
      } catch (error) {
        if ((error as OpenArtifactsError).code !== 'not_found') throw this.liveRefusal(entry, error);
      }
    } else {
      try {
        revoked = (await this.o.webShare.collectionClient(share.endpoint).deleteCollection(share.id)).revoked;
      } catch (error) {
        if ((error as OpenArtifactsError).code !== 'not_found') throw error;
      }
    }
    this.patch(record.id, (c) => {
      delete c.shares[entry.id];
    });
    const forgotten = this.forgetRevoked(share.endpoint, revoked, share.members);
    const progress = this.progress.get(record.id);
    if (progress) delete progress[entry.id];
    this.o.log(`collections: stopped sharing ${record.id} on ${entry.id} (${share.url})`);
    this.o.changed([...new Set([...Object.keys(share.members), ...forgotten])]);
    return { view: await this.liveView(record.id), site: entry.id };
  }

  // ---- what happens to members ----------------------------------------------------------------------------------------

  /**
   * An artifact's snapshot ended here (`WebShareHub` `shareEnded`): it is no member any more, and in the collections
   * shared on that site it is marked hidden, so a later send does not upload it again.
   */
  shareEnded(artifact: string, share: ArtifactWebShare): void {
    const data = this.read();
    let changed = false;
    const told = new Set<string>();
    for (const c of data.collections) {
      for (const kept of Object.values(c.shares)) {
        if (kept.endpoint !== share.endpoint || kept.members[artifact] !== share.id) continue;
        delete kept.members[artifact];
        // The service shows the collection without it from now on.
        if (kept.sent) {
          kept.sent.items = kept.sent.items.filter(([key]) => key !== share.id);
          if (kept.sent.cover === share.id) kept.sent.cover = null;
        }
        for (const item of c.items) if (item.artifact === artifact) item.hidden = true;
        changed = true;
        told.add(c.id);
      }
    }
    if (changed) this.write(data);
    for (const id of told) this.told(id);
  }

  /**
   * An artifact went to the trash: each collection holding it as a member sends its list again without it (in the
   * background), so a member with no page of its own ends at the service; one with a link of its own keeps it.
   */
  trashed(artifact: string): void {
    for (const c of this.all()) {
      for (const [site, share] of Object.entries(c.shares)) {
        if (!share.members[artifact]) continue;
        void this.resendList(c.id, site).catch((error) => this.o.log(`collections: ${c.id} on ${site} still lists ${artifact} (in the trash): ${message(error)}`));
      }
    }
  }

  /** Sends a collection's list again, uploading nothing. */
  private async resendList(id: string, site: string): Promise<void> {
    const record = this.require(id);
    const share = record.shares[site];
    if (!share) return;
    const entry = this.o.sites.get(site) ?? this.o.sites.siteOfEndpoint(share.endpoint);
    if (!entry) return;
    if (share.sync === 'live') {
      const list = this.liveListing(record, entry);
      const put = (await this.liveClient(entry).putCollection({ ...list.put, id: share.id })).collection;
      this.patch(id, (c) => {
        const kept = c.shares[site];
        if (kept?.id === share.id) {
          kept.members = list.members;
          kept.sent = list.sent;
          kept.updated_at = put.updatedAt;
        }
      });
      this.o.changed([...new Set([...Object.keys(share.members), ...Object.keys(list.members)])]);
      return;
    }
    const list = this.listing(record, { ...entry, id: site });
    const client = this.o.webShare.collectionClient(share.endpoint);
    const changed = await client.putCollectionItems(share.id, list.items);
    if ((changed.collection.cover ?? null) !== list.cover) await client.patchCollection(share.id, { cover: list.cover }).catch(() => undefined);
    // Only the list and the cover were sent: the title, sections and the like stay as the last send had them.
    this.patch(id, (c) => {
      const kept = c.shares[site];
      if (kept?.id === share.id) {
        kept.members = list.members;
        if (share.sent) kept.sent = { ...share.sent, cover: list.cover, items: list.sent.items };
        kept.updated_at = changed.collection.updated_at;
      }
    });
    const forgotten = this.forgetRevoked(share.endpoint, changed.revoked, share.members);
    this.o.changed([...new Set([...Object.keys(share.members), ...forgotten])]);
  }

  /** Whether a send is under way. */
  busy(): boolean {
    return this.running.size > 0;
  }
}
