/**
 * A fake cloud host for the daemon's Link tests: the Link API (`/api/open-artifacts.link.*`) over `node:http`, kept in
 * memory. It does what the contract in the protocol's `link.ts` says and lets a test steer it: approve or refuse a
 * device sign-in, answer `slow_down`, let access tokens run out, revoke refresh tokens, edit files as a person, send
 * events, drop the event stream, refuse acknowledgements and go offline.
 *
 * It answers as the real host does where the daemon can tell (checked against `packages/host` by
 * `remote-host.test.ts`, which runs the real one): `import` answers 201; a `files` push is checked as a whole, so one
 * refused path (`doc/`, `sheet/`, `.artifact.json`, `history/`, `_agent/`) fails it with nothing written; a push that
 * changes the file the type reads its title from answers the new `title`; and an action run with `call` sends no
 * `files` event (the host does not echo the Link's own changes). What it leaves out: event ids are `ev_…` rather than
 * the real host's numbers (both are opaque to the daemon), and it keeps no version history.
 *
 * With {@link FakeHost.share} on it offers `link.share` as the real host does (`features.share`, the `share` scope a
 * device approval grants and a refresh keeps, `scope_missing` without it): an artifact's general access, one link per
 * role (made on first look), members and guests, with the real host's checks and refusals (`lan`, a bad access, a bad
 * member id, the owner as a member, an unknown guest, a guest's link off, a link above {@link FakeHost.linkMaxRole},
 * `public` while {@link FakeHost.publicAccess} is off). People it knows are in {@link FakeHost.people}.
 *
 * What it says for the account is steered with {@link FakeHost.capabilities} (`hello.capabilities`: a plan without
 * live artifacts refuses `import` with 403 `upgrade_required`), {@link FakeHost.guests} (`false`: links only for people
 * signed in) and {@link FakeHost.siteName} (`hello.site.name`). With {@link FakeHost.collections} (and `share`) on it
 * offers the site's collections (`link.collections`, `link.collections.delete`, `link.collection.share`) with the real
 * host's checks: the `share` scope for every write and the sharing read, only the person's own artifacts (404), at
 * most 500 of them (413 `too_large`), an id in use by someone else (409).
 */

import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { CloudMember, GeneralAccess, LinkArtifact, LinkEvent, LinkFile, LinkWrite, LinkWriteResult, ShareGuest, ShareRole, ShareView } from '@openartifactsai/protocol';
import { parseTitleFrom, TITLE_FROM, valueAtPointer } from '../../type-server/src/title.ts';
import { readZip } from '../../type-server/src/unzip.ts';
import type { TypeName } from '../../type-server/src/types.ts';

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Paths a `files` push may not write (as `linkWriteRefusal` on the real host). */
const REFUSED = /^(doc|sheet|history|_agent)(\/|$)|^\.artifact\.json$/;

/** The title an artifact's files hold (the file its type's `titleFrom` names), when the type has one. */
function titleOf(artifact: FakeArtifact): string | undefined {
  const spec = (TITLE_FROM as Record<string, string | undefined>)[artifact.type as TypeName];
  const from = spec ? parseTitleFrom(spec) : null;
  const bytes = from ? artifact.files.get(from.file) : undefined;
  if (!from || !bytes) return undefined;
  try {
    const value = valueAtPointer(JSON.parse(bytes.toString('utf8')), from.pointer);
    return typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : undefined;
  } catch {
    return undefined;
  }
}

/** A device sign-in on the fake host. */
export interface FakeDevice {
  deviceCode: string;
  userCode: string;
  state: 'pending' | 'approved' | 'denied';
  /** How many more polls are answered `slow_down`. */
  slowDowns: number;
  /** When each poll came (ms since the epoch). */
  polls: number[];
}

/** An artifact on the fake host. */
export interface FakeArtifact {
  id: string;
  type: string;
  title: string;
  files: Map<string, Buffer>;
}

/** A collection on the fake host (`link.collections`). */
export interface FakeCollection {
  id: string;
  title: string;
  description: string;
  sections: string[];
  cover: string | null;
  items: Array<{ artifact: string; section: string | null }>;
  /** Owned by someone else (an id in use on the site). */
  foreign?: boolean;
  trashed: boolean;
  createdAt: string;
  updatedAt: string;
}

/** The most artifacts one collection lists on a site. */
const COLLECTION_ITEMS_MAX = 500;
const COLLECTION_ID = /^col_[a-z0-9]{12}$/;

/** An artifact's sharing on the fake host. */
export interface FakeSharing {
  access: GeneralAccess;
  /** One link per role, made on first look. */
  links: Partial<Record<ShareRole, { on: boolean; token: string }>>;
  members: CloudMember[];
  guests: Array<ShareGuest & { link: ShareRole }>;
  settings: { viewersCanExport: boolean; editorsCanAskAgent: boolean };
}

const ROLES: readonly ShareRole[] = ['viewer', 'commenter', 'editor'];
const ROLE_RANK: Record<ShareRole, number> = { viewer: 0, commenter: 1, editor: 2 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What a `link.call` handler gets; what it returns is the answer, what it throws becomes `{code, message}`. */
export type CallHandler = (id: string, action: string, args: Record<string, unknown>) => unknown;

/** An event to send, its id given by the host when left out. */
export type NewLinkEvent = LinkEvent extends infer E ? (E extends LinkEvent ? Omit<E, 'id'> & { id?: string } : never) : never;

/** A failure a call handler throws, answered with its status. */
export class HostFailure extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** The fake host. Start it with {@link FakeHost.start}. */
export class FakeHost {
  url = '';
  private server: Server | null = null;
  private readonly sockets = new Set<Socket>();
  private readonly streams = new Set<ServerResponse>();
  readonly user = { id: 'u_kim', name: 'Kim' };
  readonly devices = new Map<string, FakeDevice>();
  /** Access token -> when it runs out (ms). */
  readonly accessTokens = new Map<string, number>();
  readonly refreshTokens = new Set<string>();
  readonly artifacts = new Map<string, FakeArtifact>();
  readonly events: LinkEvent[] = [];
  readonly acked = new Set<string>();
  /** Every `link.ack` body's ids, in order. */
  readonly ackLog: string[][] = [];
  /** The `after` of every `link.events` connection (`null`: none given). */
  readonly connects: Array<string | null> = [];
  /** Every write a `link.files` POST was sent. */
  readonly writes: LinkWrite[] = [];
  /** Every `link.call`. */
  readonly calls: Array<{ id: string; action: string; args: Record<string, unknown> }> = [];
  /** Refresh-token trades. */
  refreshes = 0;
  /** Seconds an access token lasts. */
  accessTtl = 3600;
  /** How long a refresh-token trade takes, ms (so concurrent callers overlap). */
  refreshDelayMs = 0;
  /** Seconds between device polls, as the host asks. */
  interval = 0.05;
  /** Unreachable: every connection is dropped at once. */
  offline = false;
  /** `link.ack` answers 500. */
  failAck = false;
  /** Acknowledgements refused while {@link failAck} was set. */
  failedAcks = 0;
  onCall: CallHandler = (_id, action) => ({ ok: true, action });
  /** Runs page artifacts: `hello` says `features.pages`, and `link.capabilities` answers. */
  pages = false;
  /** Keeps where requests stand: `hello` says `features.requests`, and `link.requests` answers. */
  follows = true;
  /** Every state a `link.requests` body carried, in order. */
  readonly requestStates: Array<{ artifact: string; id: string; kind: string; state: string }> = [];
  /** `link.requests` answers 500 this many more times. */
  failRequests = 0;
  /** The ids of the events acknowledged as followed (`follows: true`). */
  readonly followed = new Set<string>();
  /** Every `link.capabilities` body, in order. */
  readonly capabilityLog: Array<{ id: string; capabilities: Record<string, unknown> }> = [];
  /** Offers `link.share`: `hello` says `features.share`, and a device approval grants the `share` scope. */
  share = false;
  /** The scopes a device approval grants; unset: `link`, and `share` while {@link share} is on. */
  deviceScopes: string[] | null = null;
  /** The scopes of each token (access and refresh); a refresh keeps them. */
  readonly scopes = new Map<string, string[]>();
  /** Each artifact's sharing (`link.share`). */
  readonly sharing = new Map<string, FakeSharing>();
  /** Every `link.share` change, in order. */
  readonly shareChanges: Array<Record<string, unknown>> = [];
  /** `OA_PUBLIC_ACCESS`: `public` may be set. */
  publicAccess = true;
  /** `OA_LINK_MAX_ROLE`: the widest role a link may give. */
  linkMaxRole: ShareRole = 'editor';
  /** People the host knows (`user:<id>` members). */
  readonly people = new Map<string, { id: string; name: string; email?: string }>([['u_ann', { id: 'u_ann', name: 'Ann', email: 'ann@example.com' }]]);
  /** `link.share` waits this long before it answers (a slow site). */
  shareDelayMs = 0;
  /**
   * `hello.capabilities` (a `SiteAccountCaps`): what the site says for this account. `{ live: null, upgrade: {…} }`: a
   * plan without live artifacts, whose `import` is then refused with 403 `upgrade_required`. `null`: none said.
   */
  capabilities: Record<string, unknown> | null = null;
  /** `false`: a link works only for people signed in (`OA_GUESTS=false`); said in `hello.capabilities.live.guests`. */
  guests = true;
  /** `hello.site.name`: the name the site gives itself. */
  siteName: string | null = null;
  /** Offers the site's collections (`features.collections`, with {@link share}). */
  collections = false;
  /** The site's collections, by id. */
  readonly siteCollections = new Map<string, FakeCollection>();
  /** Every `link.collections` put body, in order. */
  readonly collectionPuts: Array<Record<string, unknown>> = [];
  /** `link.unpublish` answers 500 this many more times. */
  failUnpublish = 0;
  private serial = 0;

  /** Listens on a free port of 127.0.0.1. */
  async start(): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res));
    this.server.on('connection', (socket: Socket) => {
      if (this.offline) {
        socket.destroy();
        return;
      }
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    await new Promise<void>((done) => this.server!.listen(0, '127.0.0.1', done));
    this.url = `http://127.0.0.1:${(this.server!.address() as { port: number }).port}`;
    return this;
  }

  close(): void {
    for (const socket of this.sockets) socket.destroy();
    this.server?.close();
  }

  /** Goes offline (dropping every connection, the event streams too) or comes back. */
  setOffline(offline: boolean): void {
    this.offline = offline;
    if (offline) {
      for (const socket of this.sockets) socket.destroy();
      this.streams.clear();
    }
  }

  /** Closes the open event streams (the daemon should connect again). */
  dropStreams(): void {
    for (const res of this.streams) res.destroy();
    this.streams.clear();
  }

  /** Open event streams. */
  get streamCount(): number {
    return this.streams.size;
  }

  /** The newest device sign-in. */
  lastDevice(): FakeDevice | undefined {
    return [...this.devices.values()].at(-1);
  }

  /** Makes every access token run out now. */
  expireAccessTokens(): void {
    for (const token of this.accessTokens.keys()) this.accessTokens.set(token, 0);
  }

  /** Makes every refresh token worthless (the person signed this computer out). */
  revokeRefreshTokens(): void {
    this.refreshTokens.clear();
    this.accessTokens.clear();
  }

  /** Sends an event (now on the open streams, and to the next connections until acknowledged). */
  emit(event: NewLinkEvent): LinkEvent {
    const full = { ...event, id: event.id ?? `ev_${String(++this.serial).padStart(4, '0')}` } as LinkEvent;
    this.events.push(full);
    for (const res of this.streams) this.send(res, full);
    return full;
  }

  /** A person changes (or, with `null`, deletes) a file on the host; a `files` event says so. */
  edit(id: string, path: string, content: string | null, author = 'user:u_kim'): LinkEvent {
    const artifact = this.artifacts.get(id);
    if (!artifact) throw new Error(`no artifact ${id}`);
    if (content === null) artifact.files.delete(path);
    else artifact.files.set(path, Buffer.from(content));
    return this.emit({ type: 'files', artifact: id, author, paths: [path] });
  }

  /** A file's text on the host, `null` when there is none. */
  text(id: string, path: string): string | null {
    return this.artifacts.get(id)?.files.get(path)?.toString('utf8') ?? null;
  }

  private manifestFiles(artifact: FakeArtifact): Record<string, LinkFile> {
    const out: Record<string, LinkFile> = {};
    for (const [path, bytes] of artifact.files) out[path] = { etag: sha256(bytes), size: bytes.length };
    return out;
  }

  /** A guest who joined an artifact through its `role` link (as a person opening it would). */
  addGuest(id: string, role: ShareRole, name = 'Guest'): string {
    const sharing = this.sharingOf(id);
    const guest = { id: `g_${randomBytes(4).toString('hex')}`, name, role, joined: new Date().toISOString(), online: false, active: !!sharing.links[role]?.on && sharing.access !== 'restricted', link: role };
    sharing.guests.push(guest);
    return guest.id;
  }

  private sharingOf(id: string): FakeSharing {
    let sharing = this.sharing.get(id);
    if (!sharing) {
      // A newly published artifact starts restricted, its links made and off.
      sharing = { access: 'restricted', links: {}, members: [], guests: [], settings: { viewersCanExport: true, editorsCanAskAgent: true } };
      this.sharing.set(id, sharing);
    }
    for (const role of ROLES) sharing.links[role] ??= { on: false, token: randomBytes(8).toString('hex') };
    return sharing;
  }

  private shareView(id: string): ShareView {
    const sharing = this.sharingOf(id);
    const links: ShareView['links'] = {};
    for (const role of ROLES) {
      if (ROLE_RANK[role] > ROLE_RANK[this.linkMaxRole]) continue;
      const link = sharing.links[role]!;
      links[role] = { on: link.on, url: `${this.url}/s/${link.token}` };
    }
    const linksOn = sharing.access !== 'restricted';
    return {
      lan: false,
      links,
      guests: sharing.guests.map(({ link, ...guest }) => ({ ...guest, active: !!sharing.links[link]?.on && linksOn })),
      cloud: { url: `${this.url}/${id.startsWith('col_') ? 'c' : 'a'}/${id}`, access: sharing.access, owner: { id: this.user.id, name: this.user.name }, members: sharing.members.map((m) => ({ ...m })), canManage: true, settings: { ...sharing.settings } },
    };
  }

  /** Checks and applies a `link.share` change as the real host does; a refusal is thrown as a {@link HostFailure}. */
  private changeSharing(id: string, body: Record<string, unknown>): void {
    const invalid = (message: string): HostFailure => new HostFailure(400, 'invalid_argument', message);
    const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
    const isRole = (value: unknown): value is ShareRole => ROLES.includes(value as ShareRole);
    const sharing = this.sharingOf(id);
    const steps: Array<() => void> = [];
    if (body.lan !== undefined) {
      if (body.lan === true) throw new HostFailure(400, 'unsupported', 'A cloud host has no local network sharing.');
      if (body.lan !== false) throw invalid('lan is true or false.');
    }
    if (body.access !== undefined) {
      const access = body.access;
      if (access !== 'restricted' && access !== 'link' && access !== 'public') throw invalid('access is restricted, link or public.');
      if (access === 'public' && !this.publicAccess) throw new HostFailure(403, 'not_granted', 'This host does not allow public artifacts.');
      steps.push(() => (sharing.access = access));
    }
    if (body.members !== undefined) {
      if (!isRecord(body.members)) throw invalid('members is {<member id>: role or null}.');
      for (const [member, role] of Object.entries(body.members)) {
        if (role !== null && !isRole(role)) throw invalid('A member role is editor, commenter or viewer (null removes them).');
        const at = member.indexOf(':');
        const kind = at > 0 ? member.slice(0, at) : '';
        const value = at > 0 ? member.slice(at + 1) : '';
        let entry: CloudMember;
        if (kind === 'user') {
          const person = this.people.get(value);
          if (value === this.user.id) throw invalid('The owner is not a member: they always have access.');
          if (!person) throw invalid(`No person ${member}.`);
          entry = { id: `user:${person.id}`, kind: 'user', label: person.name, ...(person.email ? { email: person.email } : {}), role: role ?? 'viewer' };
        } else if (kind === 'email') {
          if (!EMAIL.test(value.trim())) throw invalid(`Not an email address: ${value}.`);
          entry = { id: `email:${value.trim().toLowerCase()}`, kind: 'email', label: value.trim().toLowerCase(), email: value.trim().toLowerCase(), role: role ?? 'viewer' };
        } else if (kind === 'domain') {
          if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(value.replace(/^@/, ''))) throw invalid(`Not a domain: ${value}.`);
          entry = { id: `domain:${value.replace(/^@/, '').toLowerCase()}`, kind: 'domain', label: value.replace(/^@/, '').toLowerCase(), role: role ?? 'viewer' };
        } else throw invalid(`Not a member id: ${member} (user:, email:, domain: or group:).`);
        steps.push(() => {
          sharing.members = sharing.members.filter((m) => m.id !== entry.id);
          if (role !== null) sharing.members.push(entry);
        });
      }
    }
    if (body.settings !== undefined) {
      if (!isRecord(body.settings)) throw invalid('settings is {viewersCanExport?, editorsCanAskAgent?}.');
      for (const [name, on] of Object.entries(body.settings)) {
        if ((name !== 'viewersCanExport' && name !== 'editorsCanAskAgent') || typeof on !== 'boolean') throw invalid('settings is {viewersCanExport?, editorsCanAskAgent?} with true or false.');
        steps.push(() => (sharing.settings[name as 'viewersCanExport'] = on));
      }
    }
    const turnedOn = new Set<ShareRole>();
    if (body.links !== undefined) {
      if (!isRecord(body.links)) throw invalid('links is {editor|commenter|viewer: boolean}.');
      for (const [role, on] of Object.entries(body.links)) {
        if (!isRole(role) || typeof on !== 'boolean') throw invalid('links is {editor|commenter|viewer: boolean}.');
        if (on && ROLE_RANK[role] > ROLE_RANK[this.linkMaxRole]) throw new HostFailure(403, 'not_granted', `Links on this host give at most ${this.linkMaxRole}.`);
        if (on) turnedOn.add(role);
        steps.push(() => (sharing.links[role]!.on = on));
      }
    }
    if (body.reset !== undefined) {
      const roles: unknown[] = Array.isArray(body.reset) ? body.reset : [body.reset];
      for (const role of roles) {
        if (!isRole(role)) throw invalid('reset lists editor, commenter or viewer.');
        steps.push(() => {
          sharing.links[role]!.token = randomBytes(8).toString('hex');
          sharing.guests = sharing.guests.filter((g) => g.link !== role);
        });
      }
    }
    if (body.guests !== undefined) {
      if (!isRecord(body.guests)) throw invalid('guests is {<guest id>: role or null}.');
      for (const [guestId, role] of Object.entries(body.guests)) {
        const guest = sharing.guests.find((g) => g.id === guestId);
        if (!guest) throw new HostFailure(404, 'not_found', `No guest ${guestId}.`);
        if (role === null) {
          steps.push(() => (sharing.guests = sharing.guests.filter((g) => g.id !== guestId)));
          continue;
        }
        if (!isRole(role)) throw invalid('A guest role is editor, commenter or viewer (null removes them).');
        if (!turnedOn.has(role) && !sharing.links[role]?.on) throw new HostFailure(409, 'conflict', `The ${role} link is off.`);
        steps.push(() => {
          guest.link = role;
          guest.role = role;
        });
      }
    }
    for (const step of steps) step();
  }

  /** `hello.capabilities`: {@link capabilities}, else the live caps with `guests: false` while {@link guests} is off. */
  private helloCapabilities(): Record<string, unknown> | null {
    if (this.capabilities) return this.capabilities;
    if (this.guests) return null;
    return { live: { access: ['restricted', 'link', 'public'], roles: ['viewer', 'commenter', 'editor'], people: ['user', 'email'], ...(this.collections ? { collections: true } : {}), guests: false } };
  }

  /** A collection as the site answers it (`SiteCollection`). */
  private collectionView(c: FakeCollection): Record<string, unknown> {
    return {
      id: c.id,
      url: `${this.url}/c/${c.id}`,
      title: c.title,
      description: c.description,
      sections: c.sections,
      cover: c.cover,
      owner: { id: this.user.id, name: this.user.name },
      role: 'owner',
      items: c.items
        .filter((item) => this.artifacts.has(item.artifact))
        .map((item) => ({ artifact: item.artifact, title: this.artifacts.get(item.artifact)!.title, type: this.artifacts.get(item.artifact)!.type, section: item.section, url: `${this.url}/c/${c.id}/${item.artifact}`, updatedAt: c.updatedAt, role: 'owner' })),
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  /** `link.collections`, `link.collections.delete` and `link.collection.share`, with the real host's checks. */
  private collectionRoute(
    route: string,
    req: IncomingMessage,
    url: URL,
    bearer: string,
    body: () => Record<string, unknown>,
    json: (status: number, body: unknown) => void,
    fail: (status: number, code: string, message: string) => void,
  ): void {
    if (!this.share || !this.collections) return fail(404, 'not_found', `${route}: no such route`);
    const scoped = (this.scopes.get(bearer) ?? []).includes('share');
    const needScope = (): boolean => {
      if (scoped) return true;
      json(403, { code: 'scope_missing', message: 'This computer was connected to the site before it could change sharing from here, so it may not.' });
      return false;
    };
    const own = (id: unknown): FakeCollection | null => {
      const c = typeof id === 'string' ? this.siteCollections.get(id) : undefined;
      return c && !c.foreign && !c.trashed ? c : null;
    };
    if (route === 'collections' && req.method === 'GET') {
      return json(200, { collections: [...this.siteCollections.values()].filter((c) => !c.foreign && !c.trashed).map((c) => this.collectionView(c)) });
    }
    if (route === 'collections') {
      if (!needScope()) return;
      const ask = body();
      this.collectionPuts.push(ask);
      if (!Array.isArray(ask.items)) return fail(400, 'invalid_argument', 'items is the complete list: an array of {artifact, section?}.');
      if (ask.id !== undefined && (typeof ask.id !== 'string' || !COLLECTION_ID.test(ask.id))) return fail(400, 'invalid_argument', 'id is a collection id (col_ and 12 characters).');
      if (ask.items.length > COLLECTION_ITEMS_MAX) return fail(413, 'too_large', `A collection lists at most ${COLLECTION_ITEMS_MAX} artifacts.`);
      const items: FakeCollection['items'] = [];
      for (const raw of ask.items as Array<Record<string, unknown>>) {
        const artifact = typeof raw?.artifact === 'string' ? raw.artifact : '';
        if (!this.artifacts.has(artifact)) return fail(404, 'not_found', `No artifact ${artifact} of yours on this site.`);
        items.push({ artifact, section: typeof raw.section === 'string' ? raw.section : null });
      }
      const existing = typeof ask.id === 'string' ? this.siteCollections.get(ask.id) : undefined;
      if (existing?.foreign) return fail(409, 'conflict', `The id ${existing.id} is in use on this site.`);
      const now = new Date().toISOString();
      const fields = {
        title: typeof ask.title === 'string' && ask.title.trim() ? ask.title.trim().slice(0, 200) : (existing?.title ?? 'Untitled collection'),
        description: typeof ask.description === 'string' ? ask.description : (existing?.description ?? ''),
        sections: Array.isArray(ask.sections) ? (ask.sections as string[]) : (existing?.sections ?? []),
        cover: ask.cover === undefined ? (existing?.cover ?? null) : (ask.cover as string | null),
      };
      if (existing) {
        Object.assign(existing, fields, { items, trashed: false, updatedAt: now });
        return json(200, { collection: this.collectionView(existing), created: false });
      }
      const id = typeof ask.id === 'string' ? ask.id : `col_${randomBytes(6).toString('hex')}`;
      const made: FakeCollection = { id, ...fields, items, trashed: false, createdAt: now, updatedAt: now };
      this.siteCollections.set(id, made);
      return json(201, { collection: this.collectionView(made), created: true });
    }
    if (route === 'collections.delete') {
      if (!needScope()) return;
      const c = own(body().id);
      if (!c) return fail(404, 'not_found', 'No such collection of yours on this site.');
      c.trashed = true;
      this.sharing.delete(c.id);
      return json(200, {});
    }
    // collection.share
    if (!needScope()) return;
    if (req.method === 'GET') {
      const c = own(url.searchParams.get('id'));
      if (!c) return fail(404, 'not_found', 'No such collection of yours on this site.');
      return json(200, this.shareView(c.id));
    }
    const ask = body();
    const c = own(ask.id);
    if (!c) return fail(404, 'not_found', 'No such collection of yours on this site.');
    if (ask.settings !== undefined) return fail(400, 'invalid_argument', 'A collection has no settings to change.');
    try {
      this.changeSharing(c.id, ask);
    } catch (error) {
      if (error instanceof HostFailure) return fail(error.status, error.code, error.message);
      throw error;
    }
    this.shareChanges.push(ask);
    return json(200, this.shareView(c.id));
  }

  private issue(scopes: string[] = ['link']): { access_token: string; refresh_token: string; expires_in: number; user: { id: string; name: string } } {
    const access = `at_${randomBytes(8).toString('hex')}`;
    const refresh = `rt_${randomBytes(8).toString('hex')}`;
    this.accessTokens.set(access, Date.now() + this.accessTtl * 1000);
    this.refreshTokens.add(refresh);
    this.scopes.set(access, scopes);
    this.scopes.set(refresh, scopes);
    return { access_token: access, refresh_token: refresh, expires_in: this.accessTtl, user: this.user };
  }

  private send(res: ServerResponse, event: LinkEvent): void {
    res.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url ?? '/', this.url);
    const json = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const fail = (status: number, code: string, message: string): void => json(status, { code, message });
    const body = (): Record<string, unknown> => (raw.length ? (JSON.parse(raw.toString('utf8')) as Record<string, unknown>) : {});
    // What an Open Artifacts site answers at its health address: what a client reads to know it runs Link.
    if (url.pathname === '/__open-artifacts/health' && req.method === 'GET') return json(200, { openArtifacts: 1, ok: true });
    const prefix = '/api/open-artifacts.link.';
    if (!url.pathname.startsWith(prefix)) return fail(404, 'not_found', 'no such route');
    const route = url.pathname.slice(prefix.length);

    if (route === 'device') {
      const device: FakeDevice = { deviceCode: `dc_${randomBytes(6).toString('hex')}`, userCode: `ABCD-${String(this.devices.size + 1).padStart(4, '0')}`, state: 'pending', slowDowns: 0, polls: [] };
      this.devices.set(device.deviceCode, device);
      return json(200, {
        device_code: device.deviceCode,
        user_code: device.userCode,
        verification_uri: `${this.url}/link`,
        verification_uri_complete: `${this.url}/link?code=${device.userCode}`,
        expires_in: 600,
        interval: this.interval,
      });
    }
    if (route === 'token') {
      const ask = body();
      if (ask.grant_type === 'device_code') {
        const device = this.devices.get(String(ask.device_code));
        if (!device) return json(400, { error: 'expired_token' });
        device.polls.push(Date.now());
        if (device.slowDowns > 0) {
          device.slowDowns--;
          return json(400, { error: 'slow_down' });
        }
        if (device.state === 'denied') return json(400, { error: 'access_denied', error_description: 'The person refused.' });
        if (device.state === 'pending') return json(400, { error: 'authorization_pending' });
        this.devices.delete(device.deviceCode);
        return json(200, this.issue(this.deviceScopes ?? (this.share ? ['link', 'share'] : ['link'])));
      }
      if (ask.grant_type === 'refresh_token') {
        const token = String(ask.refresh_token);
        if (!this.refreshTokens.has(token)) return json(400, { error: 'expired_token', error_description: 'Sign in again.' });
        this.refreshTokens.delete(token);
        this.refreshes++;
        if (this.refreshDelayMs) await new Promise((done) => setTimeout(done, this.refreshDelayMs));
        // A refresh keeps the token's scopes: it never adds one.
        return json(200, this.issue(this.scopes.get(token) ?? ['link']));
      }
      return json(400, { error: 'access_denied' });
    }

    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const until = this.accessTokens.get(bearer);
    if (!until || until <= Date.now()) return fail(401, 'unauthorized', 'Sign in.');

    switch (route) {
      case 'hello':
        return json(200, {
          openArtifacts: 1,
          version: '0.12.3',
          user: this.user,
          limits: { maxBodyBytes: 50 << 20, maxFileBytes: 20 << 20 },
          ...(this.pages || this.follows || this.share ? { features: { ...(this.pages ? { pages: 1 } : {}), ...(this.follows ? { requests: 1 } : {}), ...(this.share ? { share: 1 } : {}), ...(this.share && this.collections ? { collections: 1 } : {}) } } : {}),
          ...(this.helloCapabilities() ? { capabilities: this.helloCapabilities() } : {}),
          ...(this.siteName ? { site: { name: this.siteName } } : {}),
          scopes: this.scopes.get(bearer) ?? ['link'],
        });
      case 'collections':
      case 'collections.delete':
      case 'collection.share':
        return this.collectionRoute(route, req, url, bearer, body, json, fail);
      case 'share': {
        if (!this.share) return fail(404, 'not_found', `${route}: no such route`);
        if (!(this.scopes.get(bearer) ?? []).includes('share')) {
          return json(403, { code: 'scope_missing', message: 'This computer was connected to the site before it could change sharing from here, so it may not.', fix: 'Connect this computer to the site again (and approve it): the approval lets it change the sharing of your artifacts.' });
        }
        if (this.shareDelayMs) await new Promise((done) => setTimeout(done, this.shareDelayMs));
        if (req.method === 'GET') {
          const id = url.searchParams.get('id') ?? '';
          if (!this.artifacts.has(id)) return fail(404, 'not_found', 'No such artifact.');
          return json(200, this.shareView(id));
        }
        const ask = body();
        if (typeof ask.id !== 'string') return fail(400, 'invalid_argument', 'The body is {id, …changes} (a ShareRequest).');
        if (!this.artifacts.has(ask.id)) return fail(404, 'not_found', 'No such artifact.');
        try {
          this.changeSharing(ask.id, ask);
        } catch (error) {
          if (error instanceof HostFailure) return fail(error.status, error.code, error.message);
          throw error;
        }
        this.shareChanges.push(ask);
        return json(200, this.shareView(ask.id));
      }
      case 'requests': {
        if (!this.follows) return fail(404, 'not_found', `${route}: no such route`);
        if (this.failRequests > 0) {
          this.failRequests--;
          return fail(500, 'server_failed', 'The report failed.');
        }
        this.requestStates.push(...((body().states as Array<{ artifact: string; id: string; kind: string; state: string }>) ?? []));
        return json(200, {});
      }
      case 'capabilities': {
        if (!this.pages) return fail(404, 'not_found', `${route}: no such route`);
        const ask = body() as { id: string; capabilities: Record<string, unknown> };
        if (!this.artifacts.has(ask.id)) return fail(404, 'not_found', 'No such artifact.');
        this.capabilityLog.push(ask);
        return json(200, {});
      }
      case 'import': {
        const id = url.searchParams.get('id') ?? '';
        if (this.capabilities && this.capabilities.live === null) {
          return json(403, { code: 'upgrade_required', message: 'Live artifacts need another plan.', current: { url: `${this.url}/upgrade` } });
        }
        if (this.artifacts.has(id)) return fail(409, 'conflict', `${id} is here already.`);
        const files = new Map<string, Buffer>();
        for (const [name, read] of readZip(raw, 100 << 20)) {
          const path = name.split('/').slice(1).join('/');
          if (path && !path.endsWith('/')) files.set(path, read());
        }
        const artifact: FakeArtifact = { id, type: url.searchParams.get('type') ?? '', title: url.searchParams.get('title') ?? '', files };
        // As the real host: the title the content declares wins over the one in the query.
        artifact.title = titleOf(artifact) ?? artifact.title;
        this.artifacts.set(id, artifact);
        return json(201, { id, url: `${this.url}/a/${id}`, type: artifact.type, title: artifact.title, files: this.manifestFiles(artifact) } satisfies LinkArtifact);
      }
      case 'manifest': {
        const artifact = this.artifacts.get(url.searchParams.get('id') ?? '');
        if (!artifact) return fail(404, 'not_found', 'No such artifact.');
        return json(200, { id: artifact.id, title: artifact.title, files: this.manifestFiles(artifact) });
      }
      case 'files': {
        if (req.method === 'GET') {
          const bytes = this.artifacts.get(url.searchParams.get('id') ?? '')?.files.get(url.searchParams.get('path') ?? '');
          if (!bytes) return fail(404, 'not_found', 'No such file.');
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', ETag: `"${sha256(bytes)}"` });
          res.end(bytes);
          return;
        }
        const ask = body() as { id?: string; writes?: LinkWrite[] };
        const artifact = this.artifacts.get(String(ask.id));
        if (!artifact) return fail(404, 'not_found', 'No such artifact.');
        const results: LinkWriteResult[] = [];
        // Checked as a whole first: one refused path fails the push, and nothing is written.
        const refused = (ask.writes ?? []).find((write) => REFUSED.test(write.path));
        if (refused) {
          this.writes.push(...(ask.writes ?? []));
          return fail(400, 'invalid_argument', `${refused.path}: a sync never writes it.`);
        }
        for (const write of ask.writes ?? []) {
          this.writes.push(write);
          const have = artifact.files.get(write.path);
          const etag = have ? sha256(have) : null;
          if (write.if_match !== undefined && write.if_match !== etag) {
            results.push({ path: write.path, conflict: true, etag });
            continue;
          }
          if (write.content === null) {
            artifact.files.delete(write.path);
            results.push({ path: write.path, etag: null });
          } else {
            const bytes = Buffer.from(write.content, 'base64');
            artifact.files.set(write.path, bytes);
            results.push({ path: write.path, etag: sha256(bytes) });
          }
        }
        const title = titleOf(artifact);
        if (title && title !== artifact.title && results.some((result) => !('conflict' in result))) {
          artifact.title = title;
          return json(200, { results, title });
        }
        return json(200, { results });
      }
      case 'events': {
        const after = url.searchParams.get('after');
        this.connects.push(after);
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        res.write(': hello\n\n');
        const from = after ? this.events.findIndex((e) => e.id === after) + 1 : 0;
        for (const event of this.events.slice(from)) if (!this.acked.has(event.id)) this.send(res, event);
        this.streams.add(res);
        res.on('close', () => this.streams.delete(res));
        return;
      }
      case 'ack': {
        if (this.failAck) {
          this.failedAcks++;
          return fail(500, 'server_failed', 'The ack failed.');
        }
        const ids = (body().ids as string[]) ?? [];
        this.ackLog.push(ids);
        for (const id of ids) this.acked.add(id);
        if (body().follows === true) for (const id of ids) this.followed.add(id);
        return json(200, {});
      }
      case 'call': {
        const ask = body() as { id: string; action: string; args: Record<string, unknown> };
        this.calls.push(ask);
        if (!this.artifacts.has(ask.id)) return fail(404, 'not_found', 'No such artifact.');
        try {
          return json(200, await this.onCall(ask.id, ask.action, ask.args ?? {}));
        } catch (error) {
          const failure = error instanceof HostFailure ? error : new HostFailure(500, 'server_failed', String((error as Error)?.message ?? error));
          return fail(failure.status, failure.code, failure.message);
        }
      }
      case 'unpublish': {
        if (this.failUnpublish > 0) {
          this.failUnpublish--;
          return fail(500, 'server_failed', 'The unpublish failed.');
        }
        const id = String(body().id);
        if (!this.artifacts.delete(id)) return fail(404, 'not_found', 'No such artifact.');
        this.sharing.delete(id);
        return json(200, {});
      }
      default:
        return fail(404, 'not_found', `${route}: no such route`);
    }
  }
}
