/**
 * The product room host (`room-host.ts`): the Node host's rooms scenarios (`packages/host/test/rooms.test.ts`) on the
 * Cloudflare pieces. Each artifact is an {@link ArtifactRoom} (as its Durable Object would hold it) on the SQLite file
 * system, its identity decided by {@link createProductRoomHost} over the catalog on D1 (the fake that keeps D1's
 * rules), with a fake hub that records what it is told and says who is online.
 *
 * The room uses this package's file system and POSIX paths, as it does in workerd.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, relative, sep } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { PluginEvent, WakeInput } from '@openartifactsai/host-plugin';
import type { AgentAnnotation } from '@openartifactsai/protocol';
import type { Viewer } from '@openartifactsai/runtime/capabilities';
import { testStorage } from './sqlite.ts';
import { fakeD1 } from './d1-fake.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = join(here, '../../..');
const fsDir = join(repo, 'packages/host-cloudflare/src/fs/');
const repoUrl = pathToFileURL(repo).href;
const fsDirUrl = pathToFileURL(fsDir).href;
const editors = join(repo, 'dist/server');

registerHooks({
  resolve(specifier, context, next) {
    // Matched on URLs, whose separator is `/` on every platform.
    const parent = context.parentURL ?? '';
    const aliased = parent.startsWith(repoUrl) && !parent.startsWith(fsDirUrl) && !parent.includes('/node_modules/') && !parent.includes('/packages/wasm-sheets/') && !parent.includes('/host-cloudflare/test/');
    if (aliased && (specifier === 'node:fs' || specifier === 'fs')) return { url: pathToFileURL(join(fsDir, 'index.ts')).href, shortCircuit: true };
    if (aliased && (specifier === 'node:fs/promises' || specifier === 'fs/promises')) return { url: pathToFileURL(join(fsDir, 'promises.ts')).href, shortCircuit: true };
    if (aliased && (specifier === 'node:path' || specifier === 'path')) return next('node:path/posix', context);
    return next(specifier, context);
  },
});

// Loaded after the hook (the host core and the room import `node:fs`).
type Host = typeof import('@openartifactsai/host');
type Rooms = typeof import('../src/room.ts');
type RoomHosts = typeof import('../src/room-host.ts');
type D1 = typeof import('../src/d1.ts');
let core: Host;
let rooms: Rooms;
let roomHosts: RoomHosts;
let d1: D1;

const KEYS = ['s'.repeat(40)];

const assets = {
  async fetch(request: Request): Promise<Response> {
    const path = decodeURIComponent(new URL(request.url).pathname.replace(/^\/_open-artifacts\//, ''));
    const file = join(editors, path);
    if (!file.startsWith(editors) || !existsSync(file) || statSync(file).isDirectory()) return new Response(null, { status: 404 });
    return new Response(readFileSync(file));
  },
};

function folderFiles(dir: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const walk = (at: string): void => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name !== '.gitignore') out[relative(dir, path).split(sep).join('/')] = readFileSync(path);
    }
  };
  walk(dir);
  return out;
}

/** Fake sockets: every pair the room makes, with what was sent and whether it closed. */
function sockets() {
  const made: Array<{ sent: string[]; closed: boolean }> = [];
  const pair = () => {
    const record = { sent: [] as string[], closed: false };
    made.push(record);
    const server = {
      accept() {},
      send(message: string | ArrayBuffer | ArrayBufferView) {
        record.sent.push(typeof message === 'string' ? message : Buffer.from(message as ArrayBuffer).toString('utf8'));
      },
      close() {
        record.closed = true;
      },
      addEventListener() {},
    };
    return [{ client: true }, server] as [unknown, typeof server];
  };
  return { made, pair };
}

async function until(check: () => boolean | Promise<boolean>, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((done) => setTimeout(done, 20));
  }
}

interface Answer {
  status: number;
  headers: Headers;
  body: string;
}

describe('the product room host', () => {
  let config: import('@openartifactsai/host').HostConfig;
  let catalog: import('@openartifactsai/host').Catalog;
  const emitted: Array<{ name: string; payload: unknown }> = [];
  const online = new Set<string>();
  const hub = {
    async emit(name: string, payload: unknown) {
      emitted.push({ name, payload });
    },
    async online(userId: string) {
      return online.has(userId);
    },
    /** Which design systems each room said it syncs automatically, each time. */
    followed: [] as Array<[string, string[]]>,
    async follow(room: string, systems: string[]) {
      hub.followed.push([room, systems]);
    },
  };
  type Principal = import('@openartifactsai/host').Principal;
  type ArtifactRow = import('@openartifactsai/host').ArtifactRow;
  type ArtifactRole = import('@openartifactsai/host').ArtifactRole;
  type UserRecord = import('@openartifactsai/host').UserRecord;
  let ada: UserRecord, bob: UserRecord, eve: UserRecord, cam: UserRecord, adm: UserRecord;
  let board: ArtifactRow, design: ArtifactRow, open: ArtifactRow;
  let guest: Principal;

  interface Live {
    room: InstanceType<Rooms['ArtifactRoom']>;
    host: import('../src/room-host.ts').ProductRoomHost;
    ws: ReturnType<typeof sockets>;
  }
  const live = new Map<string, Live>();

  /** The artifact's object (made once, as `idFromName(id)` would find it). */
  const objectOf = async (artifact: ArtifactRow, files: Record<string, Uint8Array | string> = {}): Promise<Live> => {
    const known = live.get(artifact.id);
    if (known) return known;
    const ws = sockets();
    let room: InstanceType<Rooms['ArtifactRoom']> | null = null;
    const host = roomHosts.createProductRoomHost({
      config,
      catalog,
      hub,
      rootOf: (id) => room!.rootOf(id),
      // Another artifact's object, as `RoomClient` calls it.
      roomOf: (id) => ({ manifest: async () => live.get(id)!.room.manifest(), readFile: async (path) => live.get(id)!.room.readFile(path) }),
    });
    room = new rooms.ArtifactRoom({ storage: testStorage(), id: { toString: () => artifact.id, name: artifact.id } }, { ASSETS: assets }, {
      host: host.host,
      pair: ws.pair,
      upgraded: () => new Response(null, { status: 204, headers: { 'x-upgraded': '1' } }),
      log: () => undefined,
      systemSettleMs: 50,
    });
    await room.seed(artifact.id, files);
    const made = { room, host, ws };
    live.set(artifact.id, made);
    return made;
  };

  const userOf = (record: UserRecord): Principal => ({
    kind: 'user',
    id: record.id,
    name: record.name,
    ...(record.email ? { email: record.email, emailVerified: record.emailVerified } : {}),
    siteRole: record.siteRole,
  });
  /** A page path for this principal (as `pageFor` mints it in the Worker). */
  const pathFor = async (artifact: ArtifactRow, principal: Principal, role: ArtifactRole, now = new Date()): Promise<string> => {
    const epoch = await catalog.siteEpoch();
    const token = await core.signPageToken(core.pageTokenClaims({ artifact: artifact.id, principal, role, grantsVersion: artifact.grantsVersion, epoch, now }), KEYS);
    return `/${artifact.type}/${token}/`;
  };
  /** A content-origin request to the artifact's object (`onto` another artifact's object, for the wrong-host case). */
  const at = async (artifact: ArtifactRow, method: string, path: string, headers: Record<string, string> = {}, body?: unknown, onto?: ArtifactRow): Promise<Answer> => {
    const target = onto ?? artifact;
    const { room } = await objectOf(target);
    const request = new Request(`${core.contentOriginOf(config, target.id)}${path}`, {
      method,
      headers: { [rooms.ARTIFACT_HEADER]: target.id, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const answer = await room.fetch(request);
    assert.equal(answer.headers.get('set-cookie'), null, `${method} ${path} set a cookie`);
    return { status: answer.status, headers: answer.headers, body: await answer.text() };
  };
  const json = (answer: Answer): Record<string, unknown> => JSON.parse(answer.body) as Record<string, unknown>;
  const note = { type: 'note', x: 0, y: 0, text: 'Hi', color: 'yellow' };
  const comment = { input: { anchor: '{"element":"n1"}', label: 'Note', text: 'Looks good' } };
  let serial = 0;

  const abilities = async (artifact: ArtifactRow, path: string): Promise<{ read: boolean; comment: boolean; edit: boolean; agent: boolean; role: string | null }> => {
    const session = await at(artifact, 'GET', `${path}_api/session`);
    const write = { client: 'p', writes: [{ op: 'set', path: `elements/e${++serial}`, data: note }] };
    return {
      read: session.status === 200,
      role: session.status === 200 ? (json(session) as { viewer: Viewer }).viewer.role : null,
      comment: (await at(artifact, 'POST', `${path}_api/comments/create`, {}, comment)).status === 200,
      edit: (await at(artifact, 'POST', `${path}_api/db/write`, {}, write)).status === 200,
      agent: (await at(artifact, 'POST', `${path}_api/agent/send`, {}, { request: { text: 'hi' } })).status === 200,
    };
  };
  /** Opens a page's WebSocket; answers the record of its socket. */
  const socket = async (artifact: ArtifactRow, path: string): Promise<{ sent: string[]; closed: boolean }> => {
    const { ws } = await objectOf(artifact);
    const answer = await at(artifact, 'GET', `${path}_api/events?client=c${++serial}`, { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13' });
    assert.equal(answer.headers.get('x-upgraded'), '1', answer.body);
    return ws.made.at(-1)!;
  };
  /** Refresh as the Worker asks it after a sharing change. */
  const refresh = async (artifact: ArtifactRow): Promise<number> => {
    const { room, host } = await objectOf(artifact);
    return (await host.refresh(room, artifact.id)).dropped;
  };

  before(async () => {
    core = await import('@openartifactsai/host');
    rooms = await import('../src/room.ts');
    roomHosts = await import('../src/room-host.ts');
    d1 = await import('../src/d1.ts');
    config = {
      appOrigin: 'http://localhost:8787',
      contentOrigin: 'http://{id}.content.localhost:8787',
      frameAncestors: ['https://portal.example'],
      signingKeys: KEYS,
      auth: [{ kind: 'owner-key' }],
      owners: [],
      signup: 'invite',
      linkMaxRole: 'editor',
      publicAccess: true,
    };
    const driver = d1.d1Driver(fakeD1());
    await d1.ensureMigrated(driver, {});
    catalog = new core.Catalog(driver, { signingKeys: KEYS });
    ada = await catalog.createUser({ name: 'Ada Lovelace', email: 'ada@example.com', emailVerified: true });
    bob = await catalog.createUser({ name: 'Bob', email: 'bob@example.com', emailVerified: true });
    eve = await catalog.createUser({ name: 'Eve' });
    cam = await catalog.createUser({ name: 'Cam', email: 'cam@example.com', emailVerified: true });
    adm = await catalog.createUser({ name: 'Admin', siteRole: 'admin' });
    await catalog.issueAgentToken({ userId: ada.id, label: "Ada's Claude", scopes: [], accessTtlMs: 60_000 });
    online.add(ada.id);
    board = await catalog.createArtifact({ type: 'whiteboard', title: 'Retro', ownerUser: ada.id, generalAccess: 'link' });
    design = await catalog.createArtifact({ type: 'design', title: 'Poster', ownerUser: bob.id });
    open = await catalog.createArtifact({ type: 'whiteboard', title: 'Open', ownerUser: ada.id, generalAccess: 'public' });
    await catalog.upsertGrant({ artifactId: board.id, subjectKind: 'user', subject: eve.id, role: 'editor', createdBy: ada.id });
    await catalog.upsertGrant({ artifactId: board.id, subjectKind: 'email', subject: 'cam@example.com', role: 'commenter', createdBy: ada.id });
    const { link } = await catalog.createLink(board.id, 'commenter');
    const joined = (await catalog.joinGuest(link.id, 'Gus')).guest;
    guest = { kind: 'guest', id: joined.id, name: joined.name, link: joined.linkId, artifact: board.id };
    board = (await catalog.getArtifact(board.id))!;
  });

  after(async () => {
    for (const { room } of live.values()) await room.destroy().catch(() => undefined);
  });

  it('gives each role exactly its abilities; the token role is a hint; the owner is `owner`', async () => {
    assert.deepEqual(await abilities(board, await pathFor(board, userOf(ada), 'owner')), { read: true, role: 'owner', comment: true, edit: true, agent: true });
    assert.deepEqual(await abilities(board, await pathFor(board, userOf(eve), 'editor')), { read: true, role: 'editor', comment: true, edit: true, agent: false });
    assert.deepEqual(await abilities(board, await pathFor(board, userOf(cam), 'commenter')), { read: true, role: 'commenter', comment: true, edit: false, agent: false });
    assert.deepEqual(await abilities(board, await pathFor(board, guest, 'commenter')), { read: true, role: 'commenter', comment: true, edit: false, agent: false });
    assert.deepEqual(await abilities(open, await pathFor(open, { kind: 'anonymous' }, 'viewer')), { read: true, role: 'viewer', comment: false, edit: false, agent: false });
    assert.deepEqual(await abilities(board, await pathFor(board, userOf(cam), 'editor')), { read: true, role: 'commenter', comment: true, edit: false, agent: false });
    assert.equal((await at(board, 'GET', `${await pathFor(board, userOf(bob), 'viewer')}_api/session`)).status, 403);
    const eveSession = json(await at(board, 'GET', `${await pathFor(board, userOf(eve), 'editor')}_api/session`)) as { viewer: Viewer };
    assert.deepEqual(eveSession.viewer, { id: eve.id, name: 'Eve', role: 'editor', kind: 'user' });
    const camSession = json(await at(board, 'GET', `${await pathFor(board, userOf(cam), 'commenter')}_api/session`)) as { viewer: Viewer };
    assert.equal(camSession.viewer.email, 'cam@example.com');
    // A site admin is the page's owner too.
    assert.equal((json(await at(board, 'GET', `${await pathFor(board, userOf(adm), 'owner')}_api/session`)) as { viewer: Viewer }).viewer.id, 'owner');
  });

  it("refuses a token on another artifact's object, a tampered one, another key's, an expired one by use, an old epoch", async () => {
    const path = await pathFor(board, userOf(ada), 'owner');
    assert.equal((await at(board, 'GET', `${path}_api/session`, {}, undefined, open)).status, 403, "another artifact's object");
    const [, type, token] = path.split('/') as [string, string, string];
    const tampered = `${token.slice(0, -2)}${token.endsWith('AA') ? 'BB' : 'AA'}`;
    assert.equal((await at(board, 'GET', `/${type}/${tampered}/_api/session`)).status, 403);
    const forged = await core.signPageToken(core.pageTokenClaims({ artifact: board.id, principal: userOf(ada), role: 'owner', grantsVersion: board.grantsVersion, epoch: 1, now: new Date() }), ['x'.repeat(40)]);
    assert.equal((await at(board, 'GET', `/whiteboard/${forged}/_api/session`)).status, 403);

    const hours = core.PAGE_TOKEN_TTL_SECONDS / 3600;
    const stale = await pathFor(board, userOf(eve), 'editor', new Date(Date.now() - (hours + 1) * 3600_000));
    assert.equal((await at(board, 'GET', stale)).status, 403, 'the page document refuses a token past exp');
    assert.equal((await at(board, 'GET', `${stale}_api/events`, { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13' })).status, 403);
    const session = await at(board, 'GET', `${stale}_api/session`);
    assert.equal(session.status, 200, 'api calls have a grace period');
    assert.equal((json(session) as { ended?: boolean }).ended, true, 'the open page learns that its stream will not open again');
    assert.equal('ended' in (json(await at(board, 'GET', `${path}_api/session`)) as object), false);
    const dead = await pathFor(board, userOf(eve), 'editor', new Date(Date.now() - (hours + 25) * 3600_000));
    assert.equal((await at(board, 'GET', `${dead}_api/session`)).status, 403);

    const before = await pathFor(board, userOf(eve), 'editor');
    await catalog.bumpSiteEpoch();
    // A new site epoch reaches no object directly (nothing lists them): the old token goes when the kept answer does,
    // within ACCESS_MAX_AGE_MS (the Node host re-reads the epoch on every call).
    await until(async () => (await at(board, 'GET', `${before}_api/session`)).status === 403, roomHosts.ACCESS_MAX_AGE_MS + 1500);
    assert.equal((await at(board, 'GET', `${await pathFor(board, userOf(eve), 'editor')}_api/session`)).status, 200);
  });

  it('allows the same portal around the hosted editor as around the artifact page', async () => {
    const path = await pathFor(board, userOf(ada), 'owner');
    const page = await at(board, 'GET', path + 'index.html', { 'sec-fetch-dest': 'iframe' });
    assert.equal(page.status, 200);
    const csp = page.headers.get('content-security-policy') ?? '';
    assert.equal(/frame-ancestors ([^;]+)/.exec(csp)?.[1], `'self' ${config.appOrigin} https://portal.example`);
  });

  it('holds roles live: a change applies after a refresh, or within 2 s without one', async () => {
    const dan = await catalog.createUser({ name: 'Dan' });
    await catalog.upsertGrant({ artifactId: board.id, subjectKind: 'user', subject: dan.id, role: 'editor', createdBy: ada.id });
    board = (await catalog.getArtifact(board.id))!;
    const path = await pathFor(board, userOf(dan), 'editor');
    assert.equal((await abilities(board, path)).edit, true);
    await catalog.upsertGrant({ artifactId: board.id, subjectKind: 'user', subject: dan.id, role: 'viewer', createdBy: ada.id });
    await refresh(board);
    assert.deepEqual(await abilities(board, path), { read: true, role: 'viewer', comment: false, edit: false, agent: false });
    // No refresh (a change nobody announced): the kept answer lasts at most ACCESS_MAX_AGE_MS.
    await catalog.removeGrant(board.id, 'user', dan.id);
    await until(async () => (await at(board, 'GET', `${path}_api/session`)).status === 403, roomHosts.ACCESS_MAX_AGE_MS + 1500);
  });

  it('turns links off when general access is restricted', async () => {
    const path = await pathFor(board, guest, 'commenter');
    assert.equal((await at(board, 'GET', `${path}_api/session`)).status, 200);
    await catalog.setGeneralAccess(board.id, 'restricted');
    await refresh(board);
    assert.equal((await at(board, 'GET', `${path}_api/session`)).status, 403);
    assert.equal((await at(board, 'GET', `${await pathFor(board, userOf(eve), 'editor')}_api/session`)).status, 200);
    await catalog.setGeneralAccess(board.id, 'link');
    await refresh(board);
    assert.equal((await at(board, 'GET', `${path}_api/session`)).status, 200);
  });

  it('refuses a trashed artifact, its owner too, and a refresh then ends every page', async () => {
    const path = await pathFor(design, userOf(bob), 'owner');
    assert.equal((await at(design, 'GET', `${path}_api/session`)).status, 200);
    const page = await socket(design, path);
    await catalog.trashArtifact(design.id);
    assert.equal(await refresh(design), 1);
    await until(() => page.closed);
    assert.equal((await at(design, 'GET', `${path}_api/session`)).status, 403);
    assert.equal(await (await objectOf(design)).host.host.locate!(design.id), null);
    await catalog.restoreArtifact(design.id);
    await refresh(design);
    assert.equal((await at(design, 'GET', `${path}_api/session`)).status, 200);
  });

  it('refresh drops only the connections whose role moved', async () => {
    const fred = await catalog.createUser({ name: 'Fred' });
    await catalog.upsertGrant({ artifactId: board.id, subjectKind: 'user', subject: fred.id, role: 'editor', createdBy: ada.id });
    board = (await catalog.getArtifact(board.id))!;
    const fredWs = await socket(board, await pathFor(board, userOf(fred), 'editor'));
    const camWs = await socket(board, await pathFor(board, userOf(cam), 'commenter'));
    const adaWs = await socket(board, await pathFor(board, userOf(ada), 'owner'));
    const admWs = await socket(board, await pathFor(board, userOf(adm), 'owner'));
    assert.equal(await refresh(board), 0, 'nothing changed: nobody drops');
    await catalog.upsertGrant({ artifactId: board.id, subjectKind: 'user', subject: fred.id, role: 'viewer', createdBy: ada.id });
    assert.equal(await refresh(board), 1);
    await until(() => fredWs.closed);
    assert.equal(camWs.closed || adaWs.closed || admWs.closed, false);
    await catalog.setSiteRole(adm.id, 'member');
    assert.equal(await refresh(board), 1);
    await until(() => admWs.closed);
    assert.equal(camWs.closed || adaWs.closed, false);
    const { room } = await objectOf(board);
    room.disconnect([]);
  });

  it("keeps two owners apart: each artifact's owner name and agent, online from the hub", async () => {
    const a = json(await at(board, 'GET', `${await pathFor(board, userOf(ada), 'owner')}_api/session`)) as { viewer: Viewer; agent: { name: string; wakesIdle?: boolean } };
    assert.deepEqual(a.viewer, { id: 'owner', name: 'Ada Lovelace', role: 'owner', kind: 'user' });
    assert.equal(a.agent.name, "Ada's Claude");
    assert.equal(a.agent.wakesIdle, undefined, 'online: woken');
    const b = json(await at(design, 'GET', `${await pathFor(design, userOf(bob), 'owner')}_api/session`)) as { viewer: Viewer; agent: { name: string; wakesIdle?: boolean } };
    assert.deepEqual(b.viewer, { id: 'owner', name: 'Bob', role: 'owner', kind: 'user' });
    assert.equal(b.agent.name, 'Agent');
    assert.equal(b.agent.wakesIdle, false, 'not linked: waits');
    const api = (await objectOf(design)).host.host.typeApi;
    assert.deepEqual(await api.presence(design.id), { requests: [], waiting: 0, presence: 'offline', canSend: true, canSendSession: false, busy: false, agentName: 'Agent', wakesIdle: false });
    assert.equal((await (await objectOf(board)).host.host.typeApi.presence(board.id)).presence, 'online');
  });

  it("tells the open pages at once when the hub says the owner's agent came, and asks the hub naming the room", async () => {
    const asked: Array<string | undefined> = [];
    const realOnline = hub.online;
    hub.online = async (userId: string, room?: string) => {
      asked.push(room);
      return online.has(userId);
    };
    try {
      const page = await socket(design, await pathFor(design, userOf(bob), 'owner'));
      await until(() => page.sent.some((m) => m.includes('"agent"')));
      const offline = page.sent.filter((m) => m.includes('"agent"')).at(-1)!;
      // Offline, a wake waits (`wakesIdle: false`); online it does not say so.
      assert.match(offline, /"wakesIdle":false/);
      online.add(bob.id);
      (await objectOf(design)).room.agentChanged();
      await until(() => !page.sent.filter((m) => m.includes('"agent"')).at(-1)!.includes('"wakesIdle":false'));
      assert.ok(asked.includes(design.id), 'the room names itself, so the hub can tell it');
      online.delete(bob.id);
      (await objectOf(design)).room.agentChanged();
      await until(() => page.sent.filter((m) => m.includes('"agent"')).at(-1)!.includes('"wakesIdle":false'));
      (await objectOf(design)).room.disconnect([]);
    } finally {
      hub.online = realOnline;
    }
  });

  // #206. The system is in its own object: the hub tells the canvas's when it changed.
  it('syncs an open canvas\u2019s design system copy automatically once the hub says the system changed', async () => {
    const brand = await catalog.createArtifact({ type: 'design-system', title: 'Brand', ownerUser: bob.id });
    const canvas = await catalog.createArtifact({ type: 'design', title: 'Flyer', ownerUser: bob.id });
    const system = await objectOf(brand, { 'project/design-system.json': '{"v":1,"title":"Brand"}', 'project/tokens.json': '{"color":"new"}' });
    const { TYPES } = await import('@openartifactsai/type-server');
    const files: Record<string, string> = {};
    for (const [path, text] of Object.entries(TYPES.design.scaffold('Flyer', '/project'))) files[`project/${path}`] = text;
    files['project/canvas.json'] = JSON.stringify({ ...JSON.parse(files['project/canvas.json']!), designSystems: [{ title: 'Brand', namespace: 'brand', artifact: `open-artifacts://artifact/${brand.id}`, version: null, copiedAt: '2026-01-01T00:00:00Z' }] });
    files['project/ds/brand/tokens.json'] = '{"color":"old"}';
    const { room } = await objectOf(canvas, files);
    const path = await pathFor(canvas, userOf(bob), 'owner');
    const ask = async (action: string): Promise<Record<string, unknown>> => {
      const answer = await at(canvas, 'POST', `${path}_api/design/system-copy`, {}, { namespace: 'brand', action });
      assert.equal(answer.status, 200, answer.body);
      return json(answer);
    };
    const copy = async (): Promise<string> => new TextDecoder().decode((await room.readFile('project/ds/brand/tokens.json'))!.bytes);

    const page = await socket(canvas, path);
    assert.deepEqual((await ask('status')).auto, { on: false, may: true });
    assert.deepEqual(hub.followed, [], 'a canvas that syncs nothing says nothing');
    const on = await ask('auto-on');
    assert.deepEqual([on.state, on.auto], ['current', { on: true, may: true, by: 'Bob' }]);
    assert.equal(await copy(), '{"color":"new"}');
    assert.deepEqual(hub.followed, [[canvas.id, [brand.id]]]);

    await system.room.writeFiles([{ path: 'project/tokens.json', content: Buffer.from('{"color":"newer"}').toString('base64') }], 'agent');
    room.systemChanged('art_unrelated0001');
    await new Promise((done) => setTimeout(done, 200));
    assert.equal(await copy(), '{"color":"new"}');
    room.systemChanged(brand.id);
    for (const end = Date.now() + 5000; Date.now() < end && (await copy()) !== '{"color":"newer"}'; ) await new Promise((done) => setTimeout(done, 20));
    assert.equal(await copy(), '{"color":"newer"}');
    assert.ok(page.sent.some((m) => m.includes('"files"') && m.includes('project/ds/brand/tokens.json')), 'the open page hears of it');
    assert.ok(emitted.some((e) => e.name === 'artifact-touched' && (e.payload as { id: string }).id === canvas.id), 'the site hears of it');

    await ask('auto-off');
    assert.deepEqual(hub.followed.at(-1), [canvas.id, []]);
    room.disconnect([]);
  });

  it("puts a wake in the owner's outbox (D1) and tells the hub", async () => {
    emitted.length = 0;
    const before = (await catalog.listOutbox(ada.id)).length;
    const sent = await at(board, 'POST', `${await pathFor(board, userOf(ada), 'owner')}_api/agent/send`, {}, { request: { text: 'make it blue' } });
    assert.equal(sent.status, 200, sent.body);
    const box = await catalog.listOutbox(ada.id);
    assert.equal(box.length, before + 1);
    const last = box.at(-1)!;
    assert.equal(last.kind, 'wake');
    assert.equal(last.artifactId, board.id);
    assert.equal((last.payload as { requests: { text: string }[] }).requests[0]!.text, 'make it blue');
    assert.deepEqual(emitted.filter((e) => e.name === 'outbox'), [{ name: 'outbox', payload: { userId: ada.id } }]);
    assert.equal((await catalog.listOutbox(bob.id)).length, 0);
  });

  it("notifies plugins of comments only after the room accepts them into the owner's D1 outbox", async () => {
    const { startCloudflarePlugins } = await import('../src/plugins.ts');
    const owner = await catalog.createUser({ name: 'Sam' });
    const page = await catalog.createArtifact({ type: 'page', title: 'Poll', ownerUser: owner.id });
    const plan = await catalog.createArtifact({ type: 'whiteboard', title: 'Plan', ownerUser: owner.id });
    const outbox = () => catalog.listOutbox(owner.id);
    type Notice = PluginEvent<'agent.comments_queued'>;
    const heard: Notice[] = [];
    const queued: number[] = [];
    const recorder = {
      id: 'recorder',
      apiVersion: 1,
      wake: { deliver: ({ payload }: WakeInput) => (payload.requests[0]?.id === 'sent' ? undefined : { delivered: true }) },
      on: {
        async 'agent.comments_queued'(event: Notice) {
          heard.push(event);
          queued.push((await outbox()).length);
        },
      },
    };
    const { active: plugins } = startCloudflarePlugins({
      vars: { OA_PLUGINS: '[{"use":"recorder"}]' },
      modules: { recorder },
      catalog,
      config,
      version: '1.0.0',
      log: () => undefined,
    });
    assert.ok(plugins);
    const api = roomHosts.createProductRoomHost({ config, catalog, hub, plugins, rootOf: (id) => `/artifacts/${id}` }).host.typeApi;
    const from = { name: eve.name, role: 'editor' as const };
    const thread = {
      id: 'th_poll', n: 4, where: 'Question', from,
      messages: [{ from: 'user', text: 'Edit' }, { from: 'user', text: 'Make it shorter' }, { from: 'agent', text: 'Checking' }],
    };
    await assert.rejects(api.wake(page.id, { threads: [thread] }), /does not let editors ask/);
    await plugins.idle();
    assert.equal(heard.length, 0);
    assert.deepEqual(await outbox(), []);

    await catalog.setArtifactSettings(page.id, { editorsCanAskAgent: true });
    emitted.length = 0;
    assert.deepEqual(await api.wake(page.id, { threads: [thread] }), { status: 'inbox', via: 'link' });
    await plugins.idle();
    assert.deepEqual(queued, [1]);
    assert.deepEqual(emitted.filter((e) => e.name === 'outbox'), [{ name: 'outbox', payload: { userId: owner.id } }]);
    assert.deepEqual((await outbox())[0]!.payload, { threads: [thread], from });
    const event = heard[0]!;
    assert.deepEqual(event.from, from);
    assert.equal(event.owner, owner.id);
    assert.deepEqual(event.artifact, core.artifactRef(page));
    assert.ok(event.eventId);
    assert.deepEqual(event.threads, [{ id: thread.id, n: 4, where: 'Question', text: 'Make it shorter' }]);

    const space = { kind: 'board', unit: 'px' };
    const target = { id: 'n1', kind: 'note' };
    const annotation: AgentAnnotation = {
      version: 1, space, frame: { x: 0, y: 0, w: 200, h: 80 },
      marks: [{ kind: 'rect', color: '#e03131', x1: 1, y1: 4, x2: 100, y2: 60, width: 2 }],
      capturedAt: '2026-12-15T00:00:00.000Z',
    };
    const marked = { id: 'th_plan', where: 'Note', target, space, messages: [{ from: 'user', text: 'Move this', annotation }] };
    const request = { text: 'Comment: Note', comment: marked };
    await api.wake(plan.id, { requests: [{ id: 'draft', ...request }], stage: true });
    assert.deepEqual(await api.wake(plan.id, { requests: [{ id: 'taken', ...request }] }), { status: 'delivered', via: 'live' });
    await plugins.idle();
    assert.equal(heard.length, 1, 'staging and direct delivery stay silent');
    assert.deepEqual((await outbox())[1]!.payload, { requests: [{ id: 'draft', ...request }], stage: true });

    await api.wake(plan.id, { requests: [{ id: 'sent', ...request }] });
    await plugins.idle();
    assert.deepEqual(queued, [1, 3]);
    const sent = heard[1]!;
    assert.deepEqual(sent.from, { role: 'owner', name: owner.name });
    assert.notEqual(sent.eventId, event.eventId);
    assert.deepEqual(sent.threads, [{ id: marked.id, where: 'Note', text: 'Move this', target, space, annotation }]);
  });

  it('lets an editor ask the agent only while the owner allows it, naming them on the outbox row', async () => {
    const evePath = await pathFor(board, userOf(eve), 'editor');
    const camPath = await pathFor(board, userOf(cam), 'commenter');
    const send = (path: string, text: string) => at(board, 'POST', `${path}_api/agent/send`, {}, { request: { text } });
    const agentOf = async (path: string) => (json(await at(board, 'GET', `${path}_api/session`)) as { agent: { available: boolean } }).agent.available;
    assert.equal((await send(evePath, 'off')).status, 403);
    assert.equal(await agentOf(evePath), false);
    await catalog.setArtifactSettings(board.id, { editorsCanAskAgent: true });
    await refresh(board);
    assert.equal(await agentOf(evePath), true);
    assert.equal((await send(evePath, 'Eve asks')).status, 200);
    const payload = (await catalog.listOutbox(ada.id)).at(-1)!.payload as { from?: unknown; requests: Array<{ text: string }> };
    assert.equal(payload.requests[0]!.text, 'Eve asks');
    assert.deepEqual(payload.from, { name: 'Eve', role: 'editor' });
    assert.equal((await send(camPath, 'Cam asks')).status, 403);
    // Off again; a page that holds an editor's connection is dropped by the refresh (its ability moved).
    const eveWs = await socket(board, evePath);
    await catalog.setArtifactSettings(board.id, { editorsCanAskAgent: false });
    await refresh(board);
    await until(() => eveWs.closed);
    assert.equal((await send(evePath, 'off again')).status, 403);
    const api = (await objectOf(board)).host.host.typeApi;
    await assert.rejects(api.wake(board.id, { requests: [{ text: 'sneaked', from: { name: 'Eve', role: 'editor' } }] }), /does not let editors ask/);
  });

  it("counts an owner's MCP client used in the last two hours as there", async () => {
    const api = (await objectOf(design)).host.host.typeApi;
    const { token } = await catalog.issueAgentToken({ userId: bob.id, label: 'ChatGPT', harness: 'mcp', scopes: ['artifacts.read'], accessTtlMs: 60_000 });
    assert.equal((await api.presence(design.id)).canSendSession, false);
    await catalog.markAgentTokenUsed(token.id);
    assert.deepEqual(await api.presence(design.id), { presence: 'offline', canSend: true, canSendSession: true, busy: false, agentName: 'ChatGPT', wakesIdle: false, requests: [], waiting: 0 });
    await catalog.revokeAgentToken(token.id);
    assert.equal((await api.presence(design.id)).canSendSession, false);
  });

  it('touch updates the catalog and tells the hub', async () => {
    emitted.length = 0;
    const api = (await objectOf(board)).host.host.typeApi;
    await api.touch(board.id, { author: 'owner', paths: ['db/x'], title: 'Retro 2' });
    assert.equal((await catalog.getArtifact(board.id))?.title, 'Retro 2');
    assert.deepEqual(emitted.at(-1), { name: 'artifact-touched', payload: { id: board.id, author: 'owner', paths: ['db/x'], title: 'Retro 2' } });
    // A page's write touches too.
    emitted.length = 0;
    const write = { client: 'p', writes: [{ op: 'set', path: 'elements/touch1', data: note }] };
    assert.equal((await at(board, 'POST', `${await pathFor(board, userOf(eve), 'editor')}_api/db/write`, {}, write)).status, 200);
    await until(() => emitted.some((e) => e.name === 'artifact-touched'), 5000);
  });

  it('the Worker renames a cold board through its room and keeps the new name on the next edit', async () => {
    const row = await catalog.createArtifact({ type: 'whiteboard', title: 'Initial', ownerUser: ada.id });
    const { room, host } = await objectOf(row, { 'db/board/meta.json': JSON.stringify({ v: 1, title: 'Initial', order: [] }) });
    const { RoomClient, handleRoomCall } = await import('../src/room-calls.ts');
    const client = new RoomClient({ fetch: (request) => handleRoomCall(room, host, request) }, row.id);
    const viewer: Viewer = { id: 'owner', name: ada.name, role: 'owner' };
    const renamed = await catalog.renameArtifact(row, 'New title', () => client.rename(row.type, 'New title', viewer), () => client.contentTitle(row.type));
    assert.deepEqual(renamed, { title: 'New title', path: 'db/board/meta.json' });
    assert.equal(await client.contentTitle(row.type), 'New title');
    emitted.length = 0;
    const write = { client: 'p', writes: [{ op: 'set', path: 'elements/e1', data: note }] };
    assert.equal((await at(row, 'POST', (await pathFor(row, userOf(ada), 'owner')) + '_api/db/write', {}, write)).status, 200);
    await until(() => emitted.some((event) => event.name === 'artifact-touched'));
    assert.equal((await catalog.getArtifact(row.id))?.title, 'New title');
  });

  it("follows a doc's own title when a touch reports none (a folder published under its folder name)", async () => {
    const doc = await catalog.createArtifact({ type: 'docs', title: 'docs-browser-qa', ownerUser: ada.id });
    const api = (await objectOf(doc, folderFiles(join(repo, 'test-artifacts/docs/browser-qa')))).host.host.typeApi;
    emitted.length = 0;
    await api.touch(doc.id, { author: 'agent', paths: ['doc/doc.json'] });
    assert.equal((await catalog.getArtifact(doc.id))?.title, 'Docs Browser QA');
    assert.deepEqual(emitted.at(-1), { name: 'artifact-touched', payload: { id: doc.id, author: 'agent', paths: ['doc/doc.json'], title: 'Docs Browser QA' } });
  });

  it('lets only the app origin call the page API cross-origin', async () => {
    const path = await pathFor(board, userOf(eve), 'editor');
    const preflight = await at(board, 'OPTIONS', `${path}_api/db/write`, { origin: config.appOrigin, 'access-control-request-method': 'POST' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), config.appOrigin);
    const evil = await at(board, 'GET', `${path}_api/session`, { origin: 'http://evil.test' });
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
    const write = { client: 'p', writes: [{ op: 'set', path: 'elements/x9', data: note }] };
    assert.equal((await at(board, 'POST', `${path}_api/db/write`, { origin: 'http://evil.test' }, write)).status, 403);
  });

  it('lets the owner, editors and commenters export a doc, and a viewer only while the owner allows it', async () => {
    const vic = await catalog.createUser({ name: 'Vic' });
    let plan = await catalog.createArtifact({ type: 'docs', title: 'Plan', ownerUser: ada.id });
    for (const [subject, role] of [[eve.id, 'editor'], [cam.id, 'commenter'], [vic.id, 'viewer']] as const)
      await catalog.upsertGrant({ artifactId: plan.id, subjectKind: 'user', subject, role, createdBy: ada.id });
    await catalog.setArtifactSettings(plan.id, { viewersCanExport: false });
    plan = (await catalog.getArtifact(plan.id))!;
    await objectOf(plan, folderFiles(join(repo, 'test-artifacts/docs/browser-qa')));
    const exportAs = async (record: UserRecord, role: ArtifactRole): Promise<Answer> => at(plan, 'GET', `${await pathFor(plan, userOf(record), role)}_api/doc/export?format=markdown`);
    for (const [record, role] of [[ada, 'owner'], [eve, 'editor'], [cam, 'commenter']] as const) {
      const res = await exportAs(record, role);
      assert.equal(res.status, 200, `${role}: ${res.body}`);
    }
    const refused = await exportAs(vic, 'viewer');
    assert.equal(refused.status, 403);
    assert.equal(json(refused).code, 'not_writer');
    await catalog.setArtifactSettings(plan.id, { viewersCanExport: true });
    await refresh(plan);
    assert.equal((await exportAs(vic, 'viewer')).status, 200);
  });

  it("serves a snapshot token as a read-only page nobody sees among the artifact's people", async () => {
    const issued = await catalog.issueAgentToken({ userId: ada.id, label: 'Snapper', scopes: ['artifacts.read'], accessTtlMs: 60_000 });
    const agent: Principal = { kind: 'agent', id: issued.token.id, user: userOf(ada) as Extract<Principal, { kind: 'user' }>, label: 'Snapper', scopes: ['artifacts.read'] };
    board = (await catalog.getArtifact(board.id))!;
    const epoch = await catalog.siteEpoch();
    const token = await core.signPageToken(core.snapshotTokenClaims({ artifact: board.id, principal: agent, grantsVersion: board.grantsVersion, epoch, now: new Date() }), KEYS);
    const page = `/whiteboard/${token}/`;
    const session = await at(board, 'GET', `${page}_api/session`);
    assert.equal(session.status, 200, session.body);
    assert.equal((json(session) as { viewer: Viewer }).viewer.role, 'viewer');
    const write = await at(board, 'POST', `${page}_api/db/write`, {}, { client: 'snap-1', writes: [{ op: 'set', path: 'elements/snap1', data: note }] });
    assert.equal(write.status, 200, write.body);
    const owner = await pathFor(board, userOf(ada), 'owner');
    assert.equal(json(await at(board, 'GET', `${owner}_api/db/get?path=elements%2Fsnap1`)).data ?? null, null);
    const { room } = await objectOf(board);
    const before = room.connected();
    const ws = await socket(board, page);
    assert.deepEqual(room.connected(), before);
    await refresh(board);
    await until(() => ws.closed);
    const stale = await core.signPageToken(core.snapshotTokenClaims({ artifact: board.id, principal: agent, grantsVersion: board.grantsVersion, epoch, now: new Date(Date.now() - 301_000) }), KEYS);
    assert.equal((await at(board, 'GET', `/whiteboard/${stale}/_api/session`)).status, 403);
  });

  it('finds artifacts by title for a deck\u2019s picker: only what the person asking can open', async () => {
    const talk = await catalog.createArtifact({ type: 'slides', title: 'Quarterly talk', ownerUser: ada.id });
    await catalog.upsertGrant({ artifactId: talk.id, subjectKind: 'user', subject: eve.id, role: 'editor', createdBy: ada.id });
    await catalog.upsertGrant({ artifactId: talk.id, subjectKind: 'user', subject: cam.id, role: 'commenter', createdBy: ada.id });
    await catalog.createArtifact({ type: 'docs', title: 'Eve\u2019s poster notes', ownerUser: eve.id });
    const search = async (artifact: ArtifactRow, path: string, query: string): Promise<{ status: number; titles: string[] }> => {
      const answer = await at(artifact, 'POST', `${path}_api/artifact-search`, {}, { query });
      return { status: answer.status, titles: answer.status === 200 ? (json(answer).results as { title: string }[]).map((found) => found.title).sort() : [] };
    };
    const offered = async (artifact: ArtifactRow, path: string): Promise<unknown> => (json(await at(artifact, 'GET', `${path}_api/session`)).stores as Record<string, unknown>).artifactSearch;

    const eves = await pathFor(talk, userOf(eve), 'editor');
    assert.equal(await offered(talk, eves), true);
    // Bob's private poster is not hers to find.
    assert.deepEqual(await search(talk, eves, 'poster'), { status: 200, titles: ['Eve\u2019s poster notes'] });
    assert.deepEqual(await search(talk, eves, 'quarterly'), { status: 200, titles: [] });
    const cams = await pathFor(talk, userOf(cam), 'commenter');
    assert.equal(await offered(talk, cams), undefined);
    assert.equal((await search(talk, cams, '')).status, 403);
    // A canvas runs its authors' code at its own address, so its page never gets the list.
    const canvas = await pathFor(design, userOf(bob), 'owner');
    assert.equal(await offered(design, canvas), undefined);
    assert.equal((await search(design, canvas, '')).status, 403);
  });

  it('keeps an access answer: repeated page calls read D1 once per 2 s', async () => {
    const driver = d1.d1Driver(fakeD1());
    await d1.ensureMigrated(driver, {});
    const local = new core.Catalog(driver, { signingKeys: KEYS });
    const owner = await local.createUser({ name: 'Olga' });
    const artifact = await local.createArtifact({ type: 'whiteboard', title: 'Counted', ownerUser: owner.id });
    let clock = Date.now();
    const host = roomHosts.createProductRoomHost({ config, catalog: local, hub, rootOf: () => '/nowhere', now: () => new Date(clock) });
    const token = await core.signPageToken(core.pageTokenClaims({ artifact: artifact.id, principal: userOf(owner), role: 'owner', grantsVersion: artifact.grantsVersion, epoch: 1, now: new Date(clock) }), KEYS);
    const first = driver.counters().queries;
    assert.equal((await host.host.resolve(artifact.id, token, 'api', new Request('http://x/')))?.viewer.role, 'owner');
    const cost = driver.counters().queries - first;
    for (let i = 0; i < 10; i++) await host.host.resolve(artifact.id, token, 'api', new Request('http://x/'));
    assert.equal(driver.counters().queries - first, cost, 'kept: no more queries');
    clock += roomHosts.ACCESS_MAX_AGE_MS + 1;
    await host.host.resolve(artifact.id, token, 'api', new Request('http://x/'));
    assert.ok(driver.counters().queries - first > cost, 'read again after 2 s');
    host.invalidate(artifact.id);
    const now = driver.counters().queries;
    await host.host.resolve(artifact.id, token, 'api', new Request('http://x/'));
    assert.ok(driver.counters().queries > now, 'read again after invalidate');
  });
});
