/**
 * The person's collections (`collections.ts` in the protocol): kept in `<home>/collections.json`, shown with each
 * artifact's summary, the source's new artifacts suggested, and shared to snapshot sites that offer collections.
 *
 * Sharing a collection uploads its artifacts that are not on the site yet, one after another, each as a share with no
 * page of its own (`visibility: 'collection'`), reuses those already shared there, then sends the list. An artifact's
 * one snapshot stays its record's `share`: a member of collections is that share, so updating it, its automatic
 * updates and stopping it work as for any snapshot. What the list last sent had is {@link CollectionShare.members}.
 *
 * Inside an agent's session (the caller's word, `X-Open-Artifacts-Agent`) a collection that is shared nowhere can be
 * made and changed; one that is shared somewhere only takes an `add`, which waits among the suggested artifacts for the
 * person. Sharing, `follow: auto` and deleting are the person's.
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
  type CollectionShareProgress,
  type CollectionShareView,
  type CollectionSource,
  type CollectionView,
  type CollectionsFile,
  type ShareTargetSummary,
  type WebCollection,
  type WebShareErrorDetail,
} from '@openartifactsai/protocol';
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
}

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
    this.write(data);
    return record;
  }

  // ---- what a client sees ------------------------------------------------------------------------------------------

  private summary(record: ArtifactRecord): CollectionArtifact {
    return { id: record.id, title: record.title, type: record.type, updatedAt: record.updatedAt, shares: this.o.summaries(record) };
  }

  /** Where one item stands in the collection's shared copy on a site. */
  private memberState(share: CollectionShare, siteId: string, item: CollectionItem, artifact: ArtifactRecord | null): CollectionMemberState {
    if (item.hidden) return { state: 'left_out', reason: { code: 'hidden', message: 'Hidden: kept here and left out of shared copies.' } };
    if (!artifact) return { state: 'left_out', reason: { code: 'missing', message: 'The artifact is gone or in the trash.' } };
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
  private suggestedIds(record: CollectionRecord): string[] {
    const inside = new Set(record.items.map((i) => i.artifact));
    const out = (record.pending ?? []).filter((id) => !inside.has(id));
    if (record.follow === 'suggest' && record.source) {
      const passed = new Set(record.dismissed ?? []);
      for (const artifact of this.sourceArtifacts(record.source)) {
        if (!inside.has(artifact.id) && !passed.has(artifact.id) && !out.includes(artifact.id)) out.push(artifact.id);
      }
    }
    return out;
  }

  /** A collection as a client sees it. */
  view(record: CollectionRecord): CollectionView {
    const items: CollectionItemView[] = record.items.map((item) => {
      const artifact = this.o.store.get(item.artifact);
      const shared: Record<string, CollectionMemberState> = {};
      for (const [site, share] of Object.entries(record.shares)) shared[site] = this.memberState(share, site, item, artifact);
      return { ...item, summary: artifact ? this.summary(artifact) : null, ...(Object.keys(shared).length ? { shared } : {}) };
    });
    const suggested = this.suggestedIds(record)
      .map((id) => this.o.store.get(id))
      .filter((r): r is ArtifactRecord => !!r)
      .map((r) => this.summary(r));
    const { items: _items, pending: _pending, dismissed: _dismissed, ended, ...rest } = record;
    return { ...rest, items, suggested, ...(ended && Object.keys(ended).length ? { ended } : {}) };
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
    return this.view(record);
  }

  /** `POST collections.update`. */
  update(body: Record<string, unknown>, caller: CollectionCaller): CollectionView {
    const current = this.require(body.id);
    if (caller.agent && this.sharedAnywhere(current) && (body.title !== undefined || body.description !== undefined || body.cover !== undefined || body.sections !== undefined)) {
      throw notGranted('Changing a collection that is shared');
    }
    const title = body.title === undefined ? undefined : this.title(body.title);
    const description = body.description === undefined ? undefined : body.description === null ? '' : cleanText(body.description, COLLECTION_DESCRIPTION_MAX, true);
    const sections = body.sections === undefined ? undefined : this.sections(body.sections);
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
      if (follow !== undefined) c.follow = follow;
      if (cover === null) delete c.cover;
      else if (cover !== undefined) c.cover = cover;
      c.updatedAt = now();
    });
    return this.view(record);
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
      if (c.follow !== 'auto' || !c.source) continue;
      if (c.items.some((i) => i.artifact === record.id) || (c.dismissed ?? []).includes(record.id)) continue;
      if (c.items.length >= COLLECTION_MAX_ITEMS) continue;
      if (!this.sourceArtifacts(c.source).some((r) => r.id === record.id)) continue;
      c.items.push({ artifact: record.id, added_at: now() });
      c.updatedAt = now();
      added.push(c);
    }
    if (!added.length) return;
    this.write(data);
    for (const c of added) {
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
      this.share({ id, site }, { automatic: true }).catch((error) => this.o.log(`collections: sending ${id} to ${site} by itself failed: ${message(error)}`));
    }, this.o.autoDelayMs ?? 30_000);
    timer.unref?.();
    this.timers.set(key, timer);
  }

  // ---- sharing ---------------------------------------------------------------------------------------------------------

  /** The site a share route names (unset: the default site): one with snapshots, on, and that offers collections. */
  private async site(raw: unknown, check = true): Promise<SiteEntry> {
    const id = raw === undefined || raw === null || raw === '' ? this.o.sites.defaultId() : raw;
    if (!id) throw new OpenArtifactsError('invalid_argument', 'No site to share to: name one.', { fix: 'open-artifacts site list shows the sites; pass --site <name>.' });
    const entry = this.o.sites.require(id);
    if (!check) return entry;
    if (!entry.url || !this.o.sites.caps(entry).snapshot) {
      throw new OpenArtifactsError(COLLECTIONS_UNSUPPORTED, `${entry.id} does not take snapshots: a collection is shared as snapshots of its artifacts.`, { status: 422 });
    }
    if (!this.o.sites.caps(entry).snapshot?.collections) {
      // Read the site again once: it may offer them since.
      await this.o.sites.refresh(entry).catch(() => undefined);
      if (!this.o.sites.caps(entry).snapshot?.collections) {
        throw new OpenArtifactsError(COLLECTIONS_UNSUPPORTED, `${entry.id} does not offer collections.`, { status: 422, fix: 'Share its artifacts one by one, or choose a site that offers collections.' });
      }
    }
    return entry;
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
    for (const item of record.items) {
      if (item.hidden) continue;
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
  async shareFacts(rawId: unknown, rawSite: unknown): Promise<CollectionShareFacts> {
    const record = this.require(rawId);
    const entry = await this.site(rawSite, false);
    const endpoint = entry.url ?? '';
    let refusal: OpenArtifactsError | null = null;
    try {
      await this.site(entry.id);
      this.requireEnabled(entry);
    } catch (error) {
      refusal = error as OpenArtifactsError;
    }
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
    all[site] = { ...progress, at: now() };
    this.progress.set(id, all);
  }

  /** `collections.share.status` and the answer of the share routes. */
  shareView(id: string): CollectionShareView {
    return { collection: this.view(this.require(id)), progress: { ...(this.progress.get(id) ?? {}) } };
  }

  /** `GET collections.share.status?id=[&fresh=1]`: `fresh` reads each of its shares from its site again. */
  async shareStatus(rawId: unknown, fresh: boolean): Promise<CollectionShareView> {
    const record = this.require(rawId);
    if (fresh) {
      for (const [site, share] of Object.entries(record.shares)) {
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
    return this.shareView(record.id);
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
  private listing(record: CollectionRecord, entry: SiteEntry): { items: Array<{ share: string; section?: string }>; members: Record<string, string>; cover: string | null } {
    const items: Array<{ share: string; section?: string }> = [];
    const members: Record<string, string> = {};
    for (const item of record.items) {
      if (item.hidden) continue;
      const artifact = this.o.store.get(item.artifact);
      if (!artifact?.share || this.o.sites.siteIdOfEndpoint(artifact.share.endpoint) !== entry.id) continue;
      if (Object.values(members).includes(artifact.share.id)) continue;
      items.push({ share: artifact.share.id, ...(item.section !== undefined ? { section: item.section } : {}) });
      members[artifact.id] = artifact.share.id;
    }
    const coverArtifact = record.cover ?? null;
    const cover = coverArtifact && members[coverArtifact] ? members[coverArtifact] : null;
    return { items, members, cover };
  }

  /**
   * `POST collections.share`: uploads what is not on the site yet (one after another), sends new revisions of members
   * that changed (`update`), then the list. An artifact that could not be uploaded is left out and said in the
   * progress (`failed`); the list goes all the same. `automatic`: a send after a source's new artifact was added.
   */
  async share(body: Record<string, unknown>, how: { automatic?: boolean } = {}): Promise<CollectionShareView> {
    const record = this.require(body.id);
    const entry = await this.site(body.site);
    this.requireEnabled(entry);
    const endpoint = entry.url!;
    const bool = (value: unknown, field: string): boolean | undefined => {
      if (value === undefined || value === null) return undefined;
      if (typeof value !== 'boolean') throw new OpenArtifactsError('invalid_argument', `${field}: true or false.`);
      return value;
    };
    const kept = record.shares[entry.id];
    const allowCopy = bool(body.allow_copy, 'allow_copy') ?? kept?.allow_copy ?? true;
    const auto = bool(body.auto, 'auto') ?? kept?.auto ?? false;
    const update = bool(body.update, 'update') ?? false;
    const client = this.o.webShare.collectionClient(endpoint);
    const key = `${record.id} ${entry.id}`;
    if (this.running.has(key)) throw new OpenArtifactsError('conflict', `The collection ${record.id} is being sent to ${entry.id} already.`, { status: 409 });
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
    return this.shareView(record.id);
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
    const progress: CollectionShareProgress = { phase: 'uploading', artifacts_done: 0, artifacts_total: total, current: null, error: null, code: null, at: now() };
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
    return { view: this.shareView(record.id), said, site: entry.id };
  }

  /** `POST collections.share.stop { id, site }`: its link answers 404 from then on; members with no page of their own end. */
  async shareStop(body: Record<string, unknown>): Promise<{ view: CollectionShareView; site: string }> {
    const record = this.require(body.id);
    const entry = await this.site(body.site ?? (Object.keys(record.shares).length === 1 ? Object.keys(record.shares)[0] : undefined), false);
    const share = record.shares[entry.id];
    if (!share) throw new OpenArtifactsError('not_found', `The collection ${record.id} is not shared on ${entry.id}.`, { status: 404 });
    clearTimeout(this.timers.get(`${record.id} ${entry.id}`));
    let revoked: string[] = [];
    try {
      revoked = (await this.o.webShare.collectionClient(share.endpoint).deleteCollection(share.id)).revoked;
    } catch (error) {
      if ((error as OpenArtifactsError).code !== 'not_found') throw error;
    }
    this.patch(record.id, (c) => {
      delete c.shares[entry.id];
    });
    const forgotten = this.forgetRevoked(share.endpoint, revoked, share.members);
    const progress = this.progress.get(record.id);
    if (progress) delete progress[entry.id];
    this.o.log(`collections: stopped sharing ${record.id} on ${entry.id} (${share.url})`);
    this.o.changed([...new Set([...Object.keys(share.members), ...forgotten])]);
    return { view: this.shareView(record.id), site: entry.id };
  }

  // ---- what happens to members ----------------------------------------------------------------------------------------

  /**
   * An artifact's snapshot ended here (`WebShareHub` `shareEnded`): it is no member any more, and in the collections
   * shared on that site it is marked hidden, so a later send does not upload it again.
   */
  shareEnded(artifact: string, share: ArtifactWebShare): void {
    const data = this.read();
    let changed = false;
    for (const c of data.collections) {
      for (const kept of Object.values(c.shares)) {
        if (kept.endpoint !== share.endpoint || kept.members[artifact] !== share.id) continue;
        delete kept.members[artifact];
        for (const item of c.items) if (item.artifact === artifact) item.hidden = true;
        changed = true;
      }
    }
    if (changed) this.write(data);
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
    const list = this.listing(record, { ...entry, id: site });
    const client = this.o.webShare.collectionClient(share.endpoint);
    const changed = await client.putCollectionItems(share.id, list.items);
    if ((changed.collection.cover ?? null) !== list.cover) await client.patchCollection(share.id, { cover: list.cover }).catch(() => undefined);
    this.patch(id, (c) => {
      const kept = c.shares[site];
      if (kept?.id === share.id) {
        kept.members = list.members;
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
