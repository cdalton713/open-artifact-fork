/**
 * Page artifacts in an artifact's object (`frames.ts`, `room.ts`, `room-host.ts`): the Node site's scenarios
 * (`packages/host/test/page-frames.test.ts`) on the Cloudflare pieces. Each artifact is an {@link ArtifactRoom} on the
 * SQLite file system, its people decided by {@link createProductRoomHost} over the catalog on the fake D1, the `page`
 * type from the build's table, the frame client's files from a fake assets binding.
 *
 * - the dispatch: `/page/<token>/` on the content host is the inner shell, a page host is the page, a socket answers
 *   with the inner shell's subprotocol;
 * - each role's level; one page host per principal (a share link's guest too), kept in the object's index;
 * - what a page host's holder cannot do: call the API, read another artifact, keep reading after access went or the
 *   epoch moved; the opaque part as a token opens nothing;
 * - a snapshot address (an agent's look at the page): it reads and changes nothing, nobody sees it there, and the inner
 *   shell and the page host both end with it;
 * - `embed`: another artifact of the site, of any type, as the principal of the call may open it now;
 * - the Worker's calls: actions, capabilities, writes handed to the open core, connections and refresh, stats, idle
 *   close, import by the marker, create, title, destroy (the index with it);
 * - no pages: nothing of the above (a page host is not routed here, the import refuses a page).
 *
 * `node:fs` is aliased to this package's file system as in `room-host.test.ts`.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, relative } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installedTypeCsp } from '@openartifactsai/protocol';
import { testStorage, type TestStorage } from './sqlite.ts';
import { assertRulesHold, RULED_PAGE } from '../../host/test/editor-pushes.ts';
import { fakeD1 } from './d1-fake.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = join(here, '../../..');
const fsDir = join(repo, 'packages/host-cloudflare/src/fs/');
const repoUrl = pathToFileURL(repo).href;
const fsDirUrl = pathToFileURL(fsDir).href;
const editors = join(repo, 'dist/server');
const pageType = join(repo, 'artifact-types/page');

/** Why the room's scenarios do not run here, or false. */
const POSIX_ROOM = process.platform === 'win32' ? "the room's file system is POSIX, as in workerd, while the host code it runs (files.ts, the type server, the archive) joins paths with node:path, which is win32 on Windows" : false;

registerHooks({
  resolve(specifier, context, next) {
    // Matched on URLs, whose separator is `/` on every platform.
    const parent = context.parentURL ?? '';
    const aliased = parent.startsWith(repoUrl) && !parent.startsWith(fsDirUrl) && !parent.includes('/node_modules/') && !parent.includes('/packages/wasm-sheets/') && !parent.includes('/host-cloudflare/test/');
    if (aliased && (specifier === 'node:fs' || specifier === 'fs')) return { url: pathToFileURL(join(fsDir, 'index.ts')).href, shortCircuit: true };
    if (aliased && (specifier === 'node:fs/promises' || specifier === 'fs/promises')) return { url: pathToFileURL(join(fsDir, 'promises.ts')).href, shortCircuit: true };
    return next(specifier, context);
  },
});

type Host = typeof import('@openartifactsai/host');
type Rooms = typeof import('../src/room.ts');
type RoomHosts = typeof import('../src/room-host.ts');
type Frames = typeof import('../src/frames.ts');
type D1 = typeof import('../src/d1.ts');
type Archive = typeof import('@openartifactsai/type-server');
let core: Host;
let rooms: Rooms;
let roomHosts: RoomHosts;
let frames: Frames;
let d1: D1;
let archive: Archive;

const KEYS = ['p'.repeat(40)];
const CLIENT = ['runtime.js', 'imports.js', 'shell.js', 'comments.js', 'shell.css', 'comments.css', 'shell.html'];

/** The build's frame table for the tests: the real `page` type, a synthetic client under a versioned path. */
function frameBuild(): import('../src/frames.ts').FrameBuild {
  const files: Record<string, string> = {};
  const walk = (at: string): void => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      if (statSync(path).isDirectory()) walk(path);
      else files[relative(pageType, path)] = readFileSync(path).toString('base64');
    }
  };
  const own = join(pageType, 'artifact-type');
  if (existsSync(own)) walk(own);
  return {
    types: [{ id: 'page', label: 'artifact-types/page', fingerprint: 'test0000test0000', manifest: JSON.parse(readFileSync(join(pageType, 'artifact-type.json'), 'utf8')), skill: 'Write index.html.', indexHtml: null, files, page: true }],
    client: { base: '/_open-artifacts/frame/test0000test0000/', files: CLIENT },
  };
}

const fetched: string[] = [];
const assets = {
  async fetch(request: Request): Promise<Response> {
    const path = decodeURIComponent(new URL(request.url).pathname);
    fetched.push(path);
    const client = /^\/_open-artifacts\/frame\/test0000test0000\/(.+)$/.exec(path);
    if (client) {
      const name = client[1]!;
      if (!CLIENT.includes(name)) return new Response(null, { status: 404 });
      return new Response(name === 'shell.html' ? '<!doctype html><title>inner shell</title><script src="./shell.js"></script>' : `/* ${name} */`);
    }
    const file = join(editors, path.replace(/^\/_open-artifacts\//, ''));
    if (!file.startsWith(editors) || !existsSync(file) || statSync(file).isDirectory()) return new Response(null, { status: 404 });
    return new Response(readFileSync(file));
  },
};

function sockets() {
  const made: Array<{ sent: string[]; closed: number | null; listeners: Record<string, Array<(e: unknown) => void>> }> = [];
  const pair = () => {
    const record = { sent: [] as string[], closed: null as number | null, listeners: {} as Record<string, Array<(e: unknown) => void>> };
    made.push(record);
    const server = {
      accept() {},
      send(message: string | ArrayBuffer | ArrayBufferView) {
        record.sent.push(typeof message === 'string' ? message : Buffer.from(message as ArrayBuffer).toString('utf8'));
      },
      close(code?: number) {
        record.closed = code ?? 1000;
      },
      addEventListener(type: string, listener: (e: unknown) => void) {
        (record.listeners[type] ??= []).push(listener);
      },
    };
    return [{ client: true }, server] as unknown as [unknown, import('../src/bridge/ws.ts').WorkersWebSocket];
  };
  return { made, pair };
}

/** An R2 bucket for media, with R2's conditional and range reads as far as `media.ts` uses them. */
function fakeMediaBucket(objects: Record<string, { bytes: Buffer; contentType: string }>) {
  const reads: string[] = [];
  const etagOf = (key: string): string => `"${key.length}-${objects[key]!.bytes.length}"`;
  const entry = (key: string, withBody: boolean, range?: { offset: number; length: number }) => {
    const found = objects[key]!;
    const bytes = range ? found.bytes.subarray(range.offset, range.offset + range.length) : found.bytes;
    return {
      size: found.bytes.length,
      httpEtag: etagOf(key),
      // As R2 does: every read reports its range, with each key named (undefined where it does not apply).
      ...(withBody ? { range: { offset: range?.offset ?? 0, length: range?.length ?? found.bytes.length, suffix: undefined } } : {}),
      ...(withBody ? { body: new Response(new Uint8Array(bytes)).body! } : {}),
      writeHttpMetadata: (headers: Headers) => headers.set('content-type', found.contentType),
    };
  };
  return {
    reads,
    async head(key: string) {
      reads.push(key);
      return objects[key] ? entry(key, false) : null;
    },
    async get(key: string, options: { onlyIf?: Headers; range?: Headers } = {}) {
      reads.push(key);
      if (!objects[key]) return null;
      if (options.onlyIf?.get('if-none-match') === etagOf(key)) return entry(key, false);
      const match = /^bytes=(\d+)-(\d+)$/.exec(options.range?.get('range') ?? '');
      return entry(key, true, match ? { offset: Number(match[1]), length: Number(match[2]) - Number(match[1]) + 1 } : undefined);
    },
  };
}

async function until(check: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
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

describe('page artifacts in an artifact\'s object', { skip: POSIX_ROOM }, () => {
  let config: import('@openartifactsai/host').HostConfig;
  let catalog: import('@openartifactsai/host').Catalog;
  const emitted: Array<{ name: string; payload: unknown }> = [];
  const hub = {
    async emit(name: string, payload: unknown) {
      emitted.push({ name, payload });
    },
    async online() {
      return false;
    },
  };
  type Principal = import('@openartifactsai/host').Principal;
  type ArtifactRow = import('@openartifactsai/host').ArtifactRow;
  type ArtifactRole = import('@openartifactsai/host').ArtifactRole;
  type UserRecord = import('@openartifactsai/host').UserRecord;
  let ada: UserRecord, bob: UserRecord, cam: UserRecord, eve: UserRecord;
  let page: ArtifactRow, other: ArtifactRow, board: ArtifactRow;
  let guest: Principal;

  interface Live {
    room: InstanceType<Rooms['ArtifactRoom']>;
    host: import('../src/room-host.ts').ProductRoomHost;
    ws: ReturnType<typeof sockets>;
    storage: TestStorage;
  }
  const live = new Map<string, Live>();
  let pagesOn: { types: import('../src/frames.ts').RoomFrameTypes; network: 'self' };

  const objectOf = async (artifact: ArtifactRow, files?: Record<string, string>, options: { pages?: boolean; idleCloseMs?: number; media?: import('../src/media.ts').MediaBucket } = {}): Promise<Live> => {
    const known = live.get(artifact.id);
    if (known) return known;
    const ws = sockets();
    let room: InstanceType<Rooms['ArtifactRoom']> | null = null;
    const host = roomHosts.createProductRoomHost({ config, catalog, hub, rootOf: (id) => room!.rootOf(id), ...(options.pages === false ? {} : { pages: pagesOn }) });
    const storage = testStorage();
    room = new rooms.ArtifactRoom({ storage, id: { toString: () => artifact.id, name: artifact.id } }, { ASSETS: assets, ...(options.media ? { OA_MEDIA_BUCKET: options.media } : {}) }, {
      host: host.host,
      pair: ws.pair,
      upgraded: (_client, headers) => new Response(null, { status: 204, headers: { 'x-upgraded': '1', ...(headers ?? {}) } }),
      log: () => undefined,
      ...(options.idleCloseMs !== undefined ? { idleCloseMs: options.idleCloseMs } : {}),
    });
    if (files) await room.seed(artifact.id, files);
    const made = { room, host, ws, storage };
    live.set(artifact.id, made);
    return made;
  };
  const pageFiles = (artifact: ArtifactRow, text: string): Record<string, string> => ({
    '.artifact.json': JSON.stringify({ type: 'page', id: artifact.id, capabilities: { db: true, comments: true } }),
    'index.html': `<!doctype html><title>${artifact.title}</title><script src="app.js"></script>`,
    'app.js': `/* ${text} */`,
  });

  const user = (record: UserRecord): Principal => ({ kind: 'user', id: record.id, name: record.name, siteRole: record.siteRole });
  const contentHost = (id: string): string => new URL(core.contentOriginOf(config, id)).host;
  /** A request to the artifact's object, on any host (the Worker sends it with the artifact named). */
  const at = async (artifact: ArtifactRow, host: string, path: string, headers: Record<string, string> = {}, init: { method?: string; body?: string } = {}): Promise<Answer> => {
    const { room } = await objectOf(artifact);
    const answer = await room.fetch(new Request(`http://${host}${path}`, { method: init.method ?? 'GET', headers: { [rooms.ARTIFACT_HEADER]: artifact.id, ...headers }, ...(init.body ? { body: init.body } : {}) }));
    return { status: answer.status, headers: answer.headers, body: await answer.text() };
  };
  const shellPath = async (artifact: ArtifactRow, principal: Principal, role: ArtifactRole, claims: Partial<import('@openartifactsai/host').PageTokenClaims> = {}): Promise<string> => {
    const token = await core.signPageToken({ ...core.pageTokenClaims({ artifact: artifact.id, principal, role, grantsVersion: artifact.grantsVersion, epoch: await catalog.siteEpoch(), now: new Date() }), ...claims }, KEYS);
    return `/page/${encodeURIComponent(token)}/`;
  };
  const sessionOf = async (artifact: ArtifactRow, principal: Principal, role: ArtifactRole): Promise<Record<string, any>> => {
    const answer = await at(artifact, contentHost(artifact.id), `${await shellPath(artifact, principal, role)}api/frame/session`);
    assert.equal(answer.status, 200, answer.body);
    return JSON.parse(answer.body) as Record<string, any>;
  };
  const pageHostFor = async (artifact: ArtifactRow, principal: Principal, role: ArtifactRole): Promise<{ host: string; ver: string }> => {
    const session = await sessionOf(artifact, principal, role);
    return { host: new URL(session.contentOrigin as string).host, ver: String(session.ver) };
  };

  before(async () => {
    core = await import('@openartifactsai/host');
    rooms = await import('../src/room.ts');
    roomHosts = await import('../src/room-host.ts');
    frames = await import('../src/frames.ts');
    d1 = await import('../src/d1.ts');
    archive = await import('@openartifactsai/type-server');
    config = {
      appOrigin: 'http://localhost:8787',
      contentOrigin: 'http://{id}.content.localhost:8787',
      signingKeys: KEYS,
      auth: [{ kind: 'owner-key' }],
      owners: [],
      signup: 'invite',
      linkMaxRole: 'editor',
      publicAccess: true,
    };
    pagesOn = { types: frames.bundledFrameTypes(frameBuild(), (request) => assets.fetch(request)), network: 'self' };
    const driver = d1.d1Driver(fakeD1());
    await d1.ensureMigrated(driver, {});
    catalog = new core.Catalog(driver, { signingKeys: KEYS });
    ada = await catalog.createUser({ name: 'Ada', email: 'ada@example.com', emailVerified: true });
    bob = await catalog.createUser({ name: 'Bob' });
    cam = await catalog.createUser({ name: 'Cam' });
    eve = await catalog.createUser({ name: 'Eve' });
    page = await catalog.createArtifact({ type: 'page', title: 'Poll', ownerUser: ada.id, generalAccess: 'link' });
    other = await catalog.createArtifact({ type: 'page', title: 'Other', ownerUser: ada.id });
    board = await catalog.createArtifact({ type: 'whiteboard', title: 'Board', ownerUser: ada.id });
    await catalog.upsertGrant({ artifactId: page.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id });
    await catalog.upsertGrant({ artifactId: page.id, subjectKind: 'user', subject: cam.id, role: 'commenter', createdBy: ada.id });
    await catalog.upsertGrant({ artifactId: page.id, subjectKind: 'user', subject: eve.id, role: 'editor', createdBy: ada.id });
    const { link } = await catalog.createLink(page.id, 'commenter');
    const joined = (await catalog.joinGuest(link.id, 'Gus')).guest;
    guest = { kind: 'guest', id: joined.id, name: joined.name, link: joined.linkId, artifact: page.id };
    page = (await catalog.getArtifact(page.id))!;
    await objectOf(page, pageFiles(page, 'poll'));
    await objectOf(other, pageFiles(other, 'secret'));
  });

  after(async () => {
    for (const { room } of live.values()) await room.destroy().catch(() => undefined);
  });

  it('dispatches /page/<token>/ to the inner shell, with a CSP that frames page hosts only; no slash → 302', async () => {
    const path = await shellPath(page, user(ada), 'owner');
    const shell = await at(page, contentHost(page.id), path);
    assert.equal(shell.status, 200, shell.body);
    assert.match(shell.body, /inner shell/);
    assert.match(shell.headers.get('content-security-policy') ?? '', /frame-src[^;]*http:\/\/\*\.content\.localhost:8787/);
    assert.equal(shell.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(shell.headers.get('cache-control'), 'no-store');
    const bare = await at(page, contentHost(page.id), path.slice(0, -1));
    assert.equal(bare.status, 302);
    assert.equal(bare.headers.get('location'), `${path.split('/')[2]}/`);
    // The client's files came from the versioned assets path, once per isolate.
    assert.ok(fetched.includes('/_open-artifacts/frame/test0000test0000/runtime.js'));
    const script = await at(page, contentHost(page.id), `${path}shell.js`);
    assert.equal(script.body, '/* shell.js */');
  });

  it('gives each role its level; one page host per principal, a guest\'s too, kept in the object\'s index', async () => {
    const levels: Array<[Principal, ArtifactRole, boolean, boolean, boolean]> = [
      [user(ada), 'owner', true, true, true],
      [user(eve), 'editor', false, true, true],
      [user(cam), 'commenter', false, false, true],
      [user(bob), 'viewer', false, false, false],
      [guest, 'commenter', false, false, true],
    ];
    const hosts = new Set<string>();
    for (const [who, role, owner, edits, comments] of levels) {
      const session = await sessionOf(page, who, role);
      assert.equal(session.me.isOwner, owner, role);
      assert.equal('outsideLinks' in session, false, 'the site\'s own page type: links open in a new tab');
      assert.equal(session.me.canEdit, edits, role);
      assert.equal(session.comments.available, comments, role);
      assert.deepEqual(session.outerOrigins, [config.appOrigin]);
      const host = new URL(session.contentOrigin as string).host;
      assert.equal(core.pageHostOf(config, host)?.id, page.id);
      assert.equal(host.includes('v1.'), false);
      hosts.add(host);
    }
    assert.equal(hosts.size, 5, 'one page host per principal');
    // An open page whose address ended an hour ago still asks, and learns that its event stream will not open again.
    const ended = await shellPath(page, user(ada), 'owner', { exp: Math.floor(Date.now() / 1000) - 3600 });
    const late = await at(page, contentHost(page.id), `${ended}api/frame/session`);
    assert.deepEqual([late.status, JSON.parse(late.body).ended], [200, true]);
    assert.equal((await at(page, contentHost(page.id), `${ended}api/frame/events?c=late-client-1`, { upgrade: 'websocket' })).status, 403);
    assert.equal('ended' in (await sessionOf(page, user(ada), 'owner')), false);
    const { storage } = live.get(page.id)!;
    const rows = storage.db.prepare(`SELECT kind, id FROM ${frames.PAGE_HOSTS_TABLE}`).all() as Array<{ kind: string; id: string }>;
    assert.equal(rows.length, 5);
    assert.ok(rows.some((r) => r.kind === 'guest' && r.id === (guest as { id: string }).id), 'the guest\'s page host is kept');
    // The token's role is a hint: a viewer's token with an editor role claimed is still a viewer's level.
    assert.equal((await sessionOf(page, user(bob), 'editor')).me.canEdit, false);
  });

  it('with OA_PAGE_CDN_ORIGINS the page host lets scripts, stylesheets and fonts load from them, and nothing more', async () => {
    const cdn = ['https://cdn.jsdelivr.net'];
    const kept = config;
    config = { ...config, pageCdnOrigins: cdn };
    try {
      const loading = await catalog.createArtifact({ type: 'page', title: 'Three', ownerUser: ada.id });
      await objectOf(loading, { '.artifact.json': JSON.stringify({ type: 'page', id: loading.id }), 'index.html': '<!doctype html><title>Three</title>', 'app.js': '/* three */' });
      const { host, ver } = await pageHostFor(loading, user(ada), 'owner');
      const script = await at(loading, host, `/_f/${ver}/app.js`);
      assert.equal(script.status, 200, script.body);
      assert.equal(script.headers.get('content-security-policy'), installedTypeCsp([], cdn));
    } finally {
      config = kept;
    }
  });

  it("sample: the viewer's Shell answers it (OA_SAMPLE=viewer-key, the default); with OA_SAMPLE=off it is not served", async () => {
    const files = (artifact: ArtifactRow): Record<string, string> => ({
      '.artifact.json': JSON.stringify({ type: 'page', id: artifact.id, capabilities: { sample: { webSearch: true } } }),
      'index.html': '<!doctype html><title>Ask</title>',
    });
    const asking = await catalog.createArtifact({ type: 'page', title: 'Ask', ownerUser: ada.id });
    await objectOf(asking, files(asking));
    const on = await sessionOf(asking, user(ada), 'owner');
    assert.equal(on.sampleBy, 'shell');
    assert.ok((on.grants as string[]).includes('sample'));
    assert.equal('webSearch' in on.configs.sample, false, 'nobody searches the web on a site');
    const kept = config;
    config = { ...config, sample: { mode: 'off' } };
    try {
      const quiet = await catalog.createArtifact({ type: 'page', title: 'Quiet', ownerUser: ada.id });
      await objectOf(quiet, files(quiet));
      const off = await sessionOf(quiet, user(ada), 'owner');
      assert.equal(off.sampleBy, undefined);
      assert.equal((off.grants as string[]).includes('sample'), false);
      assert.ok(off.stubs.sample, 'sample answers as not served');
    } finally {
      config = kept;
    }
  });

  it("media: the viewer's Shell makes it (OA_MEDIA=viewer-key, the default), only an editor stores it; with OA_MEDIA=off and no plugin it is not served", async () => {
    const files = (artifact: ArtifactRow): Record<string, string> => ({
      '.artifact.json': JSON.stringify({ type: 'page', id: artifact.id, capabilities: { media: {} } }),
      'index.html': '<!doctype html><title>Poster</title>',
    });
    const making = await catalog.createArtifact({ type: 'page', title: 'Poster', ownerUser: ada.id });
    await objectOf(making, files(making));
    await catalog.upsertGrant({ artifactId: making.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id });
    const owner = await sessionOf(making, user(ada), 'owner');
    assert.equal(owner.mediaBy, 'shell');
    assert.equal(owner.mediaEdits, true);
    assert.ok((owner.grants as string[]).includes('media'));
    const viewer = await sessionOf(making, user(bob), 'viewer');
    assert.equal(viewer.mediaBy, 'shell');
    assert.equal(viewer.mediaEdits, false);
    const kept = config;
    config = { ...config, media: { mode: 'off' } };
    try {
      const quiet = await catalog.createArtifact({ type: 'page', title: 'Quiet', ownerUser: ada.id });
      await objectOf(quiet, files(quiet));
      const off = await sessionOf(quiet, user(ada), 'owner');
      assert.equal(off.mediaBy, undefined);
      assert.equal((off.grants as string[]).includes('media'), false);
    } finally {
      config = kept;
    }
  });

  it('reads current Page sharing permissions and distinguishes queueing a comment from taking it', async () => {
    const test = await catalog.createArtifact({ type: 'page', title: 'Review', ownerUser: ada.id });
    const marker = JSON.stringify({ type: 'page', id: test.id, capabilities: { downloads: true, comments: true, room: true } });
    for (const [who, role] of [[bob, 'viewer'], [cam, 'commenter'], [eve, 'editor']] as const) {
      await catalog.upsertGrant({ artifactId: test.id, subjectKind: 'user', subject: who.id, role, createdBy: ada.id });
    }
    const handle = await objectOf(test, { ...pageFiles(test, 'test'), '.artifact.json': marker });
    const refresh = () => handle.host.refresh(handle.room, test.id);
    const host = contentHost(test.id);
    const editor = await shellPath(test, user(eve), 'editor');
    const viewer = await shellPath(test, user(bob), 'viewer');
    const headers = { host, origin: 'http://' + host, 'content-type': 'application/json' };
    const api = async (base: string, cap: string, method: string, args: object = {}) => {
      const path = base + 'api/frame/cap';
      const body = JSON.stringify({ cap, method, args: [args], shell: true });
      const answer = await at(test, host, path, headers, { method: 'POST', body });
      assert.equal(answer.status, 200, answer.body);
      return JSON.parse(answer.body);
    };
    const ask = { text: 'Please review', operation: 'send-once-00000001' };
    assert.equal((await sessionOf(test, user(eve), 'editor')).agent.available, false);
    assert.equal((await api(editor, 'comments', 'canSendToAgent')).result, 'off');
    assert.equal((await api(editor, 'comments', 'sendToAgent', ask)).error.code, 'forbidden');
    assert.deepEqual((await api(editor, 'comments', 'list')).result.threads, []);
    assert.equal((await api(viewer, 'downloads', 'check')).result, true);
    const events = await at(test, host, viewer + 'api/frame/events?c=viewer-00001', { upgrade: 'websocket', connection: 'Upgrade', origin: core.contentOriginOf(config, test.id) });
    assert.equal(events.headers.get('x-upgraded'), '1', events.body);
    const socket = handle.ws.made.at(-1)!;
    await catalog.setArtifactSettings(test.id, { editorsCanAskAgent: true, viewersCanExport: false });
    await refresh();
    assert.ok(socket.sent.some((s) => s.includes('"permissions"')));
    assert.equal((await sessionOf(test, user(eve), 'editor')).agent.available, true);
    assert.equal((await sessionOf(test, user(cam), 'commenter')).canExport, true);
    assert.equal((await sessionOf(test, user(bob), 'viewer')).canExport, false);
    assert.equal((await api(viewer, 'downloads', 'check')).error.code, 'not_writer');
    assert.equal((await api(editor, 'comments', 'canSendToAgent')).result, 'available');
    assert.equal((await api(editor, 'room', 'canSendToAgentSession')).result, false, 'no live session');
    const sent = (await api(editor, 'comments', 'sendToAgent', ask)).result;
    assert.equal(sent.status, 'inbox');
    assert.equal(sent.thread.agent.status, 'pending');
    const again = (await api(editor, 'comments', 'sendToAgent', ask)).result;
    assert.equal(again.commentId, sent.commentId);
    const wakes = (await catalog.listOutbox(ada.id)).filter((r) => r.artifactId === test.id && r.kind === 'wake');
    assert.equal(wakes.length, 1);
    assert.deepEqual((wakes[0]!.payload as { from: unknown }).from, { name: eve.name, role: 'editor' });
    await catalog.claimOutbox(wakes[0]!.id, ada.id, 'mcp');
    const list = (await api(editor, 'comments', 'list')).result.threads;
    assert.equal(list.length, 1);
    assert.equal(list[0].agent.status, 'delivered');
    await catalog.setArtifactSettings(test.id, { editorsCanAskAgent: false, viewersCanExport: true });
    // Use the same tokens, even before a sharing notification arrives.
    assert.equal((await api(viewer, 'downloads', 'check')).result, true);
    assert.equal((await api(editor, 'comments', 'sendToAgent', { text: 'try again' })).error.code, 'forbidden');
    assert.equal((await api(editor, 'comments', 'list')).result.threads.length, 1);
  });

  it('serves the page on its page host, read only, with the network policy\'s CSP; a guest\'s page host works after the object forgot it', async () => {
    const { host, ver } = await pageHostFor(page, user(bob), 'viewer');
    const index = await at(page, host, '/');
    assert.equal(index.status, 302);
    assert.equal(index.headers.get('location'), `/_f/${ver}/`);
    const script = await at(page, host, `/_f/${ver}/app.js`);
    assert.equal(script.status, 200, script.body);
    assert.equal(script.body, '/* poll */');
    assert.equal(script.headers.get('content-security-policy'), installedTypeCsp([]));
    const runtime = await at(page, host, '/_runtime/open-artifacts-frame.js');
    assert.equal(runtime.status, 200);
    // A new instance of the object on the same storage (an eviction, then a request): it reads the index from its
    // storage, so the guest's page host (which the catalog cannot work out again) still opens. It serves from now on.
    const guestHost = await pageHostFor(page, guest, 'commenter');
    const { storage } = live.get(page.id)!;
    const ws = sockets();
    let again: InstanceType<Rooms['ArtifactRoom']> | null = null;
    const host2 = roomHosts.createProductRoomHost({ config, catalog, hub, rootOf: (id) => again!.rootOf(id), pages: pagesOn });
    again = new rooms.ArtifactRoom({ storage, id: { toString: () => page.id, name: page.id } }, { ASSETS: assets }, {
      host: host2.host,
      pair: ws.pair,
      upgraded: (_client, headers) => new Response(null, { status: 204, headers: { 'x-upgraded': '1', ...(headers ?? {}) } }),
      log: () => undefined,
    });
    live.set(page.id, { room: again, host: host2, ws, storage });
    const answer = await at(page, guestHost.host, `/_f/${guestHost.ver}/app.js`);
    assert.equal(answer.status, 200, answer.body);
  });

  it('a page host cannot reach the API or another artifact; the opaque part and a chat card\'s token are no page token', async () => {
    const ownerPath = await shellPath(page, user(ada), 'owner');
    const { host, ver } = await pageHostFor(page, user(ada), 'owner');
    for (const path of [`${ownerPath}api/frame/session`, '/api/frame/session', ownerPath]) {
      const answer = await at(page, host, path);
      assert.ok(answer.status >= 400, `${path} → ${answer.status}`);
      assert.equal(answer.body.includes('"grants"'), false);
    }
    assert.equal((await at(page, host, `/_f/${ver}/x`, { upgrade: 'websocket' })).status, 403, 'no socket on a page host');
    // Its opaque part under the other artifact's id label: nobody's (sent to that artifact's object).
    const opaque = core.pageHostOf(config, host)!.opaque;
    const forged = new URL(core.pageOriginOf(config, other.id, opaque)).host;
    assert.equal((await at(other, forged, `/_f/${ver}/app.js`)).status, 403);
    // A page host sent to another artifact's object (a Worker mistake): refused, not served from that object.
    assert.equal((await at(other, host, `/_f/${ver}/app.js`)).status, 403);
    assert.equal((await at(page, contentHost(page.id), `/page/${opaque}/api/frame/session`)).status, 403);
    // No card frames a page, and a page keeps no versions to show.
    const claims = { artifact: page.id, principal: user(ada), grantsVersion: page.grantsVersion, epoch: await catalog.siteEpoch(), now: new Date() };
    for (const refused of [core.cardTokenClaims(claims), core.snapshotTokenClaims({ ...claims, at: 1 })]) {
      const token = await core.signPageToken(refused, KEYS);
      assert.equal((await at(page, contentHost(page.id), `/page/${encodeURIComponent(token)}/api/frame/session`)).status, 403, JSON.stringify(refused));
    }
    // Another artifact's token on this content host.
    assert.equal((await at(page, contentHost(page.id), `${await shellPath(other, user(ada), 'owner')}api/frame/session`)).status, 403);
    // Someone with no access.
    const stranger = await catalog.createUser({ name: 'Zed' });
    assert.equal((await at(page, contentHost(page.id), `${await shellPath(page, user(stranger), 'viewer')}api/frame/session`)).status, 403);
  });

  // Every address of a page answered 403, from its first request on (#219).
  it('a snapshot address shows the page to an agent: it reads and writes nothing, nobody sees it, and both its hosts end with it', async () => {
    let shown = await catalog.createArtifact({ type: 'page', title: 'Shown', ownerUser: ada.id });
    await catalog.upsertGrant({ artifactId: shown.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id });
    shown = (await catalog.getArtifact(shown.id))!;
    const { room, ws, storage } = await objectOf(shown, {
      ...pageFiles(shown, 'shown'),
      '.artifact.json': JSON.stringify({ type: 'page', id: shown.id, capabilities: { db: true, comments: true, user: { scopes: ['profile', 'email'] } } }),
      'db/votes/first.json': JSON.stringify({ meal: 'noodles' }),
    });
    const { token } = await catalog.issueAgentToken({ userId: ada.id, label: 'Look agent', scopes: ['artifacts.read'], accessTtlMs: 3600_000 });
    const agent: Principal = { kind: 'agent', id: token.id, label: token.label, scopes: token.scopes, user: user(ada) as Extract<Principal, { kind: 'user' }> };
    const addressFor = async (ttlSeconds: number): Promise<string> =>
      `/page/${encodeURIComponent(await core.signPageToken(core.snapshotTokenClaims({ artifact: shown.id, principal: agent, grantsVersion: shown.grantsVersion, epoch: await catalog.siteEpoch(), now: new Date(), ttlSeconds }), KEYS))}/`;
    const lookAt = async (path: string): Promise<Record<string, any>> => {
      const answer = await at(shown, contentHost(shown.id), `${path}api/frame/session`);
      assert.equal(answer.status, 200, answer.body);
      return JSON.parse(answer.body) as Record<string, any>;
    };

    const path = await addressFor(3);
    const shell = await at(shown, contentHost(shown.id), path);
    assert.equal(shell.status, 200, shell.body);
    assert.match(shell.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    assert.equal(shell.headers.get('x-robots-tag'), 'noindex, nofollow');
    const session = await lookAt(path);
    assert.deepEqual([session.snapshot, session.me.isOwner, session.me.canEdit, session.me.email, session.comments.available, session.agent.available], [true, false, false, null, false, false]);
    const host = new URL(session.contentOrigin as string).host;
    assert.equal(core.pageHostOf(config, host)?.id, shown.id);
    assert.notEqual(host, (await pageHostFor(shown, user(ada), 'owner')).host);
    const file = `/_f/${session.ver}/app.js`;
    assert.equal((await at(shown, host, file)).body, '/* shown */');

    const cap = async (c: string, method: string, arg: unknown): Promise<any> =>
      JSON.parse((await at(shown, contentHost(shown.id), `${path}api/frame/cap`, { 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ cap: c, method, args: [arg], client: 'snap-client-1', brokerGen: session.brokerGen }) })).body);
    assert.deepEqual((await cap('db', 'get', { path: 'votes/first' })).result, { exists: true, data: { meal: 'noodles' } });
    assert.equal((await cap('db', 'set', { path: 'votes/first', data: { meal: 'soup' } })).error?.code, 'invalid_argument');
    assert.deepEqual((await cap('db', 'get', { path: 'votes/first' })).result.data, { meal: 'noodles' });
    const people = (await cap('user', 'profiles', { ids: [ada.id, bob.id] })).result as Record<string, { id: string; email: string | null }>;
    assert.deepEqual(Object.values(people).map((p) => [p.id, p.email]), [[ada.id, null]], 'the owner alone, as a guest is told');

    const answer = await at(shown, contentHost(shown.id), `${path}api/frame/events?c=snap-client-2`, { upgrade: 'websocket', connection: 'Upgrade', origin: core.contentOriginOf(config, shown.id) });
    assert.equal(answer.headers.get('x-upgraded'), '1', answer.body);
    const socket = ws.made.at(-1)!;
    await until(() => socket.sent.length > 0);
    assert.deepEqual(JSON.parse(socket.sent[0]!).peers, []);
    assert.deepEqual(room.connected(), [], 'the agent is not among who has it open');
    // Its page host is in no lasting index: it ends with the address.
    const rows = storage.db.prepare(`SELECT kind FROM ${frames.PAGE_HOSTS_TABLE}`).all() as Array<{ kind: string }>;
    assert.deepEqual(rows.map((row) => row.kind), ['user']);

    await until(() => socket.closed !== null, 6000);
    await until(async () => (await at(shown, contentHost(shown.id), `${path}api/frame/session`)).status === 403);
    assert.equal((await at(shown, host, file)).status, 403, 'the page host ended with the address');
    const next = await lookAt(await addressFor(300));
    assert.equal((await at(shown, new URL(next.contentOrigin as string).host, file)).status, 200);
    assert.equal((await at(shown, host, file)).status, 403, 'a new address does not bring the old one back');
    await catalog.revokeAgentToken(token.id);
    await live.get(shown.id)!.host.refresh(room, shown.id);
    assert.equal((await at(shown, new URL(next.contentOrigin as string).host, file)).status, 403, 'nor does it outlive the agent\'s access');
  });

  it('opens a socket with the inner shell\'s subprotocol; refresh ends it when the role moved, and the page host reads nothing after', async () => {
    const path = await shellPath(page, user(cam), 'commenter');
    const { host, ver } = await pageHostFor(page, user(cam), 'commenter');
    const { room, host: roomHost, ws } = live.get(page.id)!;
    const answer = await at(page, contentHost(page.id), `${path}api/frame/events?c=client-1234`, { upgrade: 'websocket', connection: 'Upgrade', origin: core.contentOriginOf(config, page.id) });
    assert.equal(answer.headers.get('x-upgraded'), '1', answer.body);
    assert.equal(answer.headers.get('sec-websocket-protocol'), 'baoyu-sse');
    const socket = ws.made.at(-1)!;
    await until(() => socket.sent.length > 0);
    assert.ok(room.connected().some((ref) => ref.id === cam.id));
    assert.ok((await room.stats()).connections >= 1);
    assert.equal((await room.stats()).open >= 1, true);
    await catalog.removeGrant(page.id, 'user', cam.id);
    const { dropped } = await roomHost.refresh(room, page.id);
    assert.equal(dropped, 1);
    assert.equal(socket.closed, 4001);
    assert.equal(room.connected().some((ref) => ref.id === cam.id), false);
    assert.equal((await at(page, host, `/_f/${ver}/app.js`)).status, 403);
  });

  it('shows named folder members to people who can open their folder, combining direct and inherited roles', async () => {
    const team = await catalog.createFolder({ name: 'Team', createdBy: ada.id });
    const sub = await catalog.createFolder({ name: 'Project', parentId: team.id, createdBy: ada.id });
    const art = await catalog.createArtifact({ type: 'page', title: 'People', ownerUser: ada.id });
    await catalog.moveArtifactToFolder(art.id, sub.id);
    await catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'user', subject: cam.id, role: 'editor', createdBy: ada.id });
    await catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'user', subject: bob.id, role: 'editor', createdBy: ada.id });
    await catalog.upsertGrant({ artifactId: art.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id });
    await catalog.upsertGrant({ artifactId: art.id, subjectKind: 'user', subject: eve.id, role: 'editor', createdBy: ada.id });
    const files = pageFiles(art, 'members');
    files['.artifact.json'] = JSON.stringify({ type: 'page', id: art.id, capabilities: { user: { scopes: ['profile'] } } });
    await objectOf(art, files);

    const access = async (who: UserRecord, method = 'access', more: object = {}) => {
      const path = `${await shellPath(art, user(who), 'editor')}api/frame/cap`;
      const body = JSON.stringify({ cap: 'user', method, args: { ids: [bob.id, cam.id, eve.id], ...more } });
      const answer = await at(art, contentHost(art.id), path, { 'content-type': 'application/json' }, { method: 'POST', body });
      assert.equal(answer.status, 200, answer.body);
      return JSON.parse(answer.body).result;
    };
    assert.deepEqual(await access(cam), { [bob.id]: 'admin', [cam.id]: 'admin', [eve.id]: 'admin' });
    assert.deepEqual(await access(eve), { [bob.id]: 'view', [cam.id]: null, [eve.id]: 'admin' });
    const roles = async (who: UserRecord) => Object.fromEntries(Object.entries<{ roles: string[] | null }>(await access(who, 'profiles', { roles: true })).map(([id, person]) => [id, person.roles]));
    const editor = ['viewer', 'contributor', 'editor', 'commenter'];
    assert.deepEqual(await roles(cam), { [bob.id]: editor, [cam.id]: null, [eve.id]: editor });
    assert.deepEqual(await roles(eve), { [bob.id]: ['viewer'], [eve.id]: null });
  });

  it('link guests and public visitors see only the page owner and themselves, even with user scopes', async () => {
    const art = await catalog.createArtifact({ type: 'page', title: 'Open', ownerUser: ada.id, generalAccess: 'public' });
    await catalog.upsertGrant({ artifactId: art.id, subjectKind: 'user', subject: bob.id, role: 'editor', createdBy: ada.id });
    const { link } = await catalog.createLink(art.id, 'commenter');
    const { guest: visitor } = await catalog.joinGuest(link.id, 'Gus');
    const files = pageFiles(art, 'public');
    files['.artifact.json'] = JSON.stringify({ type: 'page', id: art.id, capabilities: { user: { scopes: ['profile', 'email'] } } });
    await objectOf(art, files);
    const current = (await catalog.getArtifact(art.id))!;
    const byLink: Principal = { kind: 'guest', id: visitor.id, name: visitor.name, link: visitor.linkId, artifact: art.id };
    const read = async (who: Principal, role: ArtifactRole, method: string, args: object) => {
      const path = `${await shellPath(current, who, role)}api/frame/cap`;
      const body = JSON.stringify({ cap: 'user', method, args });
      const answer = await at(current, contentHost(art.id), path, { 'content-type': 'application/json' }, { method: 'POST', body });
      assert.equal(answer.status, 200, answer.body);
      return JSON.parse(answer.body).result;
    };
    for (const [who, role, id] of [[byLink, 'commenter', visitor.id], [{ kind: 'anonymous' }, 'viewer', 'anonymous']] as const) {
      const profiles = await read(who, role, 'profiles', { ids: [ada.id, bob.id, id] });
      assert.deepEqual(Object.keys(profiles), [ada.id, id]);
      assert.equal(profiles[ada.id].name, ada.name);
      assert.equal(profiles[ada.id].email, null);
      assert.equal(profiles[id].isMe, true);
    }
    assert.deepEqual(await read(byLink, 'commenter', 'search', { q: bob.name }), []);
  });

  it('embed names an artifact of the site of any type, as the principal of the call may open it now (RoomPages.embed)', async () => {
    const embedder = await catalog.createArtifact({ type: 'page', title: 'Embedder', ownerUser: ada.id, generalAccess: 'link' });
    await catalog.upsertGrant({ artifactId: embedder.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id });
    const deck = await catalog.createArtifact({ type: 'slides', title: 'Deck', ownerUser: ada.id });
    const open = await catalog.createArtifact({ type: 'whiteboard', title: 'Open board', ownerUser: eve.id, generalAccess: 'public' });
    const gone = await catalog.createArtifact({ type: 'docs', title: 'Gone', ownerUser: ada.id });
    await catalog.trashArtifact(gone.id);
    const { link } = await catalog.createLink(embedder.id, 'viewer');
    const joined = (await catalog.joinGuest(link.id, 'Gil')).guest;
    const gil: Principal = { kind: 'guest', id: joined.id, name: joined.name, link: joined.linkId, artifact: embedder.id };
    const current = (await catalog.getArtifact(embedder.id))!;
    const { host } = await objectOf(current, pageFiles(current, 'embedder'));
    const named = { id: deck.id, type: 'slides', title: 'Deck' };

    // The room host's own lookup, by principal.
    const pages = host.host.pages!;
    const adaRef = { kind: 'user' as const, id: ada.id };
    const bobRef = { kind: 'user' as const, id: bob.id };
    assert.deepEqual(await pages.embed(`open-artifacts://artifact/${deck.id}`, adaRef), named);
    assert.deepEqual(await pages.embed(`${config.appOrigin}/a/${deck.id}?toolbar=0`, adaRef), named);
    assert.equal(await pages.embed(`https://elsewhere.example/a/${deck.id}`, adaRef), null);
    assert.equal(await pages.embed(`open-artifacts://artifact/${gone.id}`, adaRef), null, 'in the trash, for its owner too');
    assert.equal(await pages.embed(`open-artifacts://artifact/${deck.id}`, bobRef), null);
    assert.deepEqual(await pages.embed(`open-artifacts://artifact/${open.id}`, { kind: 'guest', id: joined.id }), { id: open.id, type: 'whiteboard', title: 'Open board' });

    // Through the page's capability call: the principal its page token was placed as.
    const resolve = async (who: Principal, role: ArtifactRole, address: string): Promise<Record<string, any>> => {
      const path = `${await shellPath(current, who, role)}api/frame/cap`;
      const body = JSON.stringify({ cap: 'embed', method: 'resolve', args: [{ link: address }] });
      const answer = await at(current, contentHost(current.id), path, { 'content-type': 'application/json' }, { method: 'POST', body });
      assert.equal(answer.status, 200, answer.body);
      return JSON.parse(answer.body) as Record<string, any>;
    };
    assert.ok((await sessionOf(current, user(ada), 'owner')).grants.includes('embed'), 'every page on the site, undeclared');
    assert.deepEqual((await resolve(user(ada), 'owner', `${deck.id}#slide-2`)).result, { ...named, part: '#slide-2' });
    assert.equal((await resolve(user(ada), 'owner', current.id)).error.code, 'self');
    assert.equal((await resolve(user(ada), 'owner', gone.id)).error.code, 'not_found');
    assert.equal((await resolve(user(bob), 'viewer', deck.id)).error.code, 'not_found');
    await catalog.upsertGrant({ artifactId: deck.id, subjectKind: 'user', subject: bob.id, role: 'viewer', createdBy: ada.id });
    assert.deepEqual((await resolve(user(bob), 'viewer', deck.id)).result, { ...named, part: '' }, 'at once, with no refresh');
    assert.equal((await resolve(gil, 'viewer', deck.id)).error.code, 'not_found');
    assert.deepEqual((await resolve(gil, 'viewer', open.id)).result, { id: open.id, type: 'whiteboard', title: 'Open board', part: '' });
  });

  it('recovers an unindexed page host for a named folder member only while access lasts', async () => {
    const team = await catalog.createFolder({ name: 'Team', createdBy: ada.id });
    const sub = await catalog.createFolder({ name: 'Project', parentId: team.id, createdBy: ada.id });
    const member = await catalog.createUser({ name: 'Dana' });
    await catalog.moveArtifactToFolder(page.id, sub.id);
    try {
      await catalog.upsertFolderGrant({ folderId: team.id, subjectKind: 'user', subject: member.id, role: 'editor', createdBy: ada.id });
      // Simulate a lost index: this principal's shell has never placed the address here.
      const opaque = await core.pageHostOpaque(KEYS, page.id, { kind: 'user', id: member.id }, await catalog.siteEpoch());
      const host = new URL(core.pageOriginOf(config, page.id, opaque)).host;
      const { ver } = await pageHostFor(page, user(ada), 'owner');
      const read = () => at(page, host, `/_f/${ver}/app.js`);
      assert.equal((await read()).status, 200);
      await catalog.removeFolderGrant(team.id, 'user', member.id);
      live.get(page.id)!.host.invalidate(page.id);
      assert.equal((await read()).status, 403);
    } finally {
      await catalog.moveArtifactToFolder(page.id, null);
      live.get(page.id)!.host.invalidate(page.id);
    }
  });

  it('a new site epoch retires every page host', async () => {
    const { host, ver } = await pageHostFor(page, user(eve), 'editor');
    assert.equal((await at(page, host, `/_f/${ver}/app.js`)).status, 200);
    await catalog.bumpSiteEpoch();
    live.get(page.id)!.host.invalidate(page.id);
    assert.equal((await at(page, host, `/_f/${ver}/app.js`)).status, 403);
    const fresh = await pageHostFor(page, user(eve), 'editor');
    assert.notEqual(fresh.host, host);
    assert.equal((await at(page, fresh.host, `/_f/${fresh.ver}/app.js`)).status, 200);
  });

  it('runs the frame actions for the Worker; an unknown one is unknown_action', async () => {
    const { room } = live.get(page.id)!;
    const info = (await room.action('info', {})) as Record<string, unknown>;
    assert.ok(info && typeof info === 'object');
    await assert.rejects(room.action('nope', {}), (error: { code?: string; status?: number }) => error.code === 'unknown_action' && error.status === 404);
  });

  it('capabilities: read, set (the marker and the open core), unchanged is no change, too large and a non-page refused', async () => {
    const { room } = live.get(page.id)!;
    assert.deepEqual(await room.capabilities(), { db: true, comments: true });
    assert.equal(await room.setCapabilities({ db: true, identity: true }), true);
    assert.equal(await room.setCapabilities({ db: true, identity: true }), false);
    const read = await room.readFile('.artifact.json');
    const saved = JSON.parse(Buffer.from(read!.bytes).toString('utf8')) as { type: string; capabilities: unknown };
    assert.equal(saved.type, 'page');
    assert.deepEqual(saved.capabilities, { db: true, identity: true });
    const after = await sessionOf(page, user(ada), 'owner');
    assert.equal(after.grants.includes('comments'), false, 'the open core read the new declaration');
    assert.equal(after.comments.available, true, "the shell's comment mode does not depend on the declaration");
    await assert.rejects(room.setCapabilities({ big: 'x'.repeat(70 * 1024) }), (error: { code?: string }) => error.code === 'too_large');
    const boardRoom = (await objectOf(board, { '.artifact.json': JSON.stringify({ type: 'whiteboard', id: board.id }) })).room;
    assert.equal(await boardRoom.capabilities(), null);
    await assert.rejects(boardRoom.setCapabilities({ db: true }), (error: { code?: string }) => error.code === 'invalid_argument');
    await room.setCapabilities({ db: true, comments: true });
  });

  it('hands a write the Worker made to the open core (no watcher); the page hears the new version', async () => {
    const { room } = live.get(page.id)!;
    const before = String((await sessionOf(page, user(ada), 'owner')).ver);
    const [result] = await room.writeFiles([{ path: 'app.js', content: Buffer.from('/* poll 2 */').toString('base64') } as never], 'agent');
    assert.ok(result);
    const after = String((await sessionOf(page, user(ada), 'owner')).ver);
    assert.notEqual(after, before, 'the open core saw the write');
    const { host } = await pageHostFor(page, user(ada), 'owner');
    assert.equal((await at(page, host, `/_f/${after}/app.js`)).body, '/* poll 2 */');
  });

  it('an editor\'s computer writes the page\'s files and the documents its rules let an editor write, and no other', async () => {
    const row = await catalog.createArtifact({ type: 'page', title: 'Poll', ownerUser: ada.id });
    const { room } = await objectOf(row, { ...RULED_PAGE, '.artifact.json': RULED_PAGE['.artifact.json'](row.id) });
    await assertRulesHold({
      write: (writes) => room.writeFiles(writes as never, eve.name, { atomic: true, editor: { id: eve.id, name: eve.name, type: 'page' } }) as Promise<never>,
      manifest: () => room.manifest(),
      ids: { bob: eve.id, ada: ada.id },
    });
  });

  it('takes the title from <title>, scaffolds a new page, and imports a page archive by its marker only when pages run', async () => {
    const { room } = live.get(page.id)!;
    assert.equal(await room.contentTitle('page'), 'Poll');
    const fresh = await catalog.createArtifact({ type: 'page', title: 'New', ownerUser: ada.id });
    const made = await objectOf(fresh);
    await made.room.create({ id: fresh.id, type: 'page', title: 'New' });
    const marker = JSON.parse(Buffer.from((await made.room.readFile('.artifact.json'))!.bytes).toString('utf8')) as Record<string, unknown>;
    assert.deepEqual(marker, { type: 'page', id: fresh.id, title: 'New', release: null, capabilities: {} });
    // An export of the page, imported into a new artifact's object.
    const zip = new Uint8Array(await new Response(await room.archive({ folder: 'Poll' })).arrayBuffer());
    const copy = await catalog.createArtifact({ type: 'page', title: 'Copy', ownerUser: ada.id });
    const into = await objectOf(copy);
    assert.deepEqual(await into.room.importArtifact(zip, { id: copy.id }), { type: 'page', title: 'Poll' });
    const nopages = await catalog.createArtifact({ type: 'page', title: 'No', ownerUser: ada.id });
    const plain = await objectOf(nopages, undefined, { pages: false });
    await assert.rejects(plain.room.importArtifact(zip, { id: nopages.id }), /not an artifact/);
    await assert.rejects(plain.room.create({ id: nopages.id, type: 'page', title: 'No' }), /Unknown type/);
    assert.ok(archive.importArchive);
  });

  it('the picture the page names for its card, as the Worker asks its object for it: the version, the light one and the dark one', async () => {
    const { RoomClient, handleRoomCall } = await import('../src/room-calls.ts');
    const named = await catalog.createArtifact({ type: 'page', title: 'Brief', ownerUser: ada.id });
    const link = (href: string, media = ''): string => `<link rel="artifact-thumbnail"${media} href="${href}">`;
    const { room, host } = await objectOf(named, { ...pageFiles(named, 'brief'), 'index.html': `<!doctype html><title>Brief</title>${link('img/day.png')}${link('night.jpg', ' media="(prefers-color-scheme: dark)"')}`, 'img/day.png': 'day', 'night.jpg': 'night' });
    const client = new RoomClient({ fetch: (request) => handleRoomCall(room, host, request) }, named.id);
    const version = await client.pictureVersion();
    assert.match(version ?? '', /^[0-9a-f]{16}-[0-9a-f]{16}$/);
    const read = async (dark: boolean) => {
      const picture = (await client.picture(dark))!;
      return [Buffer.from(picture.bytes).toString(), picture.type, picture.version];
    };
    assert.deepEqual([await read(false), await read(true)], [['day', 'image/png', version], ['night', 'image/jpeg', version]]);
    await room.writeFiles([{ path: 'img/day.png', content: Buffer.from('next day').toString('base64') }], 'Ada');
    assert.notEqual(await client.pictureVersion(), version);
    await room.writeFiles([{ path: 'index.html', content: Buffer.from('<!doctype html><title>Brief</title>').toString('base64') }], 'Ada');
    assert.deepEqual([await client.pictureVersion(), await client.picture(false)], [null, null]);
  });

  it('without pages, a page path and a page host are not the frame core\'s', async () => {
    const nopages = await catalog.createArtifact({ type: 'page', title: 'Off', ownerUser: ada.id });
    await objectOf(nopages, pageFiles(nopages, 'off'), { pages: false });
    const answer = await at(nopages, contentHost(nopages.id), `${await shellPath(nopages, user(ada), 'owner')}api/frame/session`);
    assert.notEqual(answer.status, 200);
    assert.equal(answer.body.includes('"contentOrigin"'), false);
  });

  it('closes the core when nothing is open for idleCloseMs, and opens it again with nothing lost', async () => {
    const quiet = await catalog.createArtifact({ type: 'page', title: 'Quiet', ownerUser: ada.id });
    const { room } = await objectOf(quiet, pageFiles(quiet, 'quiet'), { idleCloseMs: 100 });
    assert.equal((await at(quiet, contentHost(quiet.id), `${await shellPath(quiet, user(ada), 'owner')}api/frame/session`)).status, 200);
    assert.equal((await room.stats()).open, 1);
    await until(async () => (await room.stats()).open === 0);
    assert.equal((await at(quiet, contentHost(quiet.id), `${await shellPath(quiet, user(ada), 'owner')}api/frame/session`)).status, 200);
  });

  it('serves media from the OA_MEDIA_BUCKET bucket on the page host only, under its own artifact id', async () => {
    const album = await catalog.createArtifact({ type: 'page', title: 'Album', ownerUser: ada.id });
    const photo = Buffer.from('0123456789');
    const bucket = fakeMediaBucket({ [`${album.id}/journals/IMG_0001.jpg`]: { bytes: photo, contentType: 'image/jpeg' }, [`${other.id}/secret.jpg`]: { bytes: photo, contentType: 'image/jpeg' } });
    await objectOf(album, pageFiles(album, 'album'), { media: bucket });
    const { host } = await pageHostFor(album, user(ada), 'owner');

    const full = await at(album, host, '/_media/journals/IMG_0001.jpg');
    assert.equal(full.status, 200, full.body);
    assert.equal(full.body, '0123456789');
    assert.equal(full.headers.get('content-type'), 'image/jpeg');
    assert.equal(full.headers.get('content-length'), '10');
    assert.equal(full.headers.get('content-range'), null);
    assert.equal(full.headers.get('cache-control'), 'private, max-age=86400');
    assert.equal(full.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(full.headers.get('content-security-policy'), installedTypeCsp([]));
    const etag = full.headers.get('etag')!;
    assert.ok(etag);
    assert.equal((await at(album, host, '/_media/journals/IMG_0001.jpg', { 'if-none-match': etag })).status, 304);
    const part = await at(album, host, '/_media/journals/IMG_0001.jpg', { range: 'bytes=2-4' });
    assert.equal(part.status, 206);
    assert.equal(part.body, '234');
    assert.equal(part.headers.get('content-range'), 'bytes 2-4/10');
    const head = await at(album, host, '/_media/journals/IMG_0001.jpg', {}, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal(head.headers.get('content-length'), '10');
    assert.equal((await at(album, host, '/_media/journals/IMG_0001.jpg', {}, { method: 'POST', body: 'x' })).status, 405);

    // Only this artifact's prefix: another artifact's object, an escape by `..` or an encoded slash, a missing file.
    assert.equal((await at(album, host, '/_media/secret.jpg')).status, 404);
    for (const path of [`/_media/%2e%2e/${other.id}/secret.jpg`, `/_media/x%2F..%2F..%2F${other.id}%2Fsecret.jpg`, '/_media/journals/.hidden', '/_media/', '/_media/journals/none.jpg']) {
      const answer = await at(album, host, path);
      assert.equal(answer.status, 404, path);
      assert.equal(answer.body.includes('0123'), false, path);
    }
    // No page host, no media: the content host, a forged page host, a page host sent to another object.
    const opaque = core.pageHostOf(config, host)!.opaque;
    const forged = new URL(core.pageOriginOf(config, album.id, opaque.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')))).host;
    for (const [where, artifact] of [[contentHost(album.id), album], [forged, album], [host, other]] as const) {
      const answer = await at(artifact, where, '/_media/journals/IMG_0001.jpg');
      assert.notEqual(answer.status, 200, where);
      assert.equal(answer.body.includes('0123'), false, where);
    }
    assert.ok(bucket.reads.every((key) => key.startsWith(`${album.id}/`)), 'the bucket was read only under the artifact id');

    // A site without the binding: 404.
    const bare = await catalog.createArtifact({ type: 'page', title: 'Bare', ownerUser: ada.id });
    await objectOf(bare, pageFiles(bare, 'bare'));
    assert.equal((await at(bare, (await pageHostFor(bare, user(ada), 'owner')).host, '/_media/journals/IMG_0001.jpg')).status, 404);
  });

  it('destroy drops the page hosts\' index with the rest; the page host reads nothing after', async () => {
    const { host, ver } = await pageHostFor(other, user(ada), 'owner');
    const { room, storage } = live.get(other.id)!;
    assert.equal((storage.db.prepare(`SELECT COUNT(*) AS n FROM ${frames.PAGE_HOSTS_TABLE}`).get() as { n: number }).n, 1);
    await room.destroy();
    assert.equal(storage.db.prepare(`SELECT name FROM sqlite_master WHERE name = ?`).get(frames.PAGE_HOSTS_TABLE), undefined);
    assert.equal((await at(other, host, `/_f/${ver}/app.js`)).status, 403);
  });
});
