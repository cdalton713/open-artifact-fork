/**
 * A page's `embed`: `embed.resolve({link})` names the artifact a link on the page points at (its id, type and title,
 * and the place in it after `#`), or says why not (`invalid_argument`, `not_found`, `self`, `unsupported`), the lookup
 * being handed the call's request (a site looks the link up for its viewer); the grant reaches every page whose
 * environment looks artifacts up, declared or not, and a type's page whose type declares it; a request with `card=read` (an inner shell shown
 * view-only) is a viewer at `view` who may not comment, on every route. Then the same on this computer: frame-host asks
 * the daemon's `artifact.info`, and a snapshot's visit is answered `snapshot`.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { FrameCore, mountFrameCore, replyBytes } from '../src/frame/core.ts';
import type { FrameEmbeds, FrameEmbedTarget, FrameEnv, FrameReply, FrameRequest, FrameViewer } from '../src/frame/env.ts';
import { PLAIN_GUARD } from '../src/frame/files.ts';
import { FrameSite, frameActions, localFrameEnv, localTypeSource, mountFrameSite } from '../src/frame/index.ts';
import type { FrameEvent, FrameSession } from '../src/frame/wire.ts';
import { TypeApi, TypeServer, type SiteContext } from '../src/index.ts';

const SHELL = 'https://inner.embed.example.test';
const PAGE = 'https://page.embed.example.test';
const SELF = 'art_embedself01';
const DECK: FrameEmbedTarget = { id: 'art_embeddeck01', type: 'slides', title: 'Spring deck' };
const PAGE_ART: FrameEmbedTarget = { id: 'art_embedpage01', type: 'page', title: 'Shop' };
const OWNER: FrameViewer = { id: 'local', name: 'Owner', email: null, avatarUrl: null, color: '#785ee8', level: 'owner', guest: false, canComment: true };

const roots: string[] = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** The links an environment's lookups know, as the daemon would answer them. */
function lookups(): FrameEmbeds & { asked: string[] } {
  const known: Record<string, FrameEmbedTarget> = {
    [`open-artifacts://artifact/${DECK.id}`]: DECK,
    [`http://localhost:4319/a/${DECK.id}`]: DECK,
    [`open-artifacts://artifact/${PAGE_ART.id}`]: PAGE_ART,
    [`open-artifacts://artifact/${SELF}`]: { id: SELF, type: 'page', title: 'Embedder' },
  };
  const asked: string[] = [];
  return {
    asked,
    resolve: async (link) => {
      asked.push(link);
      return known[link] ?? null;
    },
  };
}

/** A page artifact's folder, with the capabilities its `.artifact.json` declares. */
function pageRoot(capabilities: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'open-artifacts-frame-embed-'));
  roots.push(root);
  writeFileSync(join(root, '.artifact.json'), JSON.stringify({ id: SELF, type: 'page', capabilities }));
  writeFileSync(join(root, 'index.html'), '<!doctype html><html><head><title>Embedder</title></head><body>page</body></html>');
  return root;
}

function envFor(over: Partial<FrameEnv> = {}): FrameEnv {
  return {
    id: SELF,
    title: 'Embedder',
    log: () => {},
    origins: { shell: SHELL, shellOrigins: [SHELL], content: PAGE, connectSrc: [], frameSrc: PAGE },
    viewer: () => OWNER,
    reader: () => OWNER,
    pageOrigin: () => PAGE,
    people: () => [],
    withholdIdentity: false,
    admit: () => true,
    type: {
      label: 'embed type',
      fingerprint: () => 'fp',
      declaration: () => ({ key: 'charts', capabilities: { db: {} }, monitoring: {} }),
      manifest: () => ({}),
      indexHtml: () => '<!doctype html><title>charts</title>',
      file: () => null,
    },
    client: { file: () => null },
    watch: null,
    restricted: true,
    contentSecurityPolicy: null,
    page: true,
    guard: PLAIN_GUARD,
    debug: () => false,
    daemon: null,
    agentHook: { thread: async () => ({ status: 'delivered' }) as never, request: async () => ({ status: 'delivered' }) as never },
    ...over,
  };
}

const ask = (url: string, method = 'GET', body?: unknown, type = 'application/json'): FrameRequest => ({
  method,
  url,
  headers: { origin: SHELL, ...(body !== undefined ? { 'content-type': type } : {}) },
  body: async () => (body instanceof Uint8Array ? body : Buffer.from(body === undefined ? '' : JSON.stringify(body))),
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function answer(core: FrameCore, req: FrameRequest): Promise<any> {
  const r = (await core.request(req)) as FrameReply;
  return JSON.parse(Buffer.from(replyBytes(r.body)!).toString('utf8'));
}

const session = (core: FrameCore, query = ''): Promise<FrameSession> => answer(core, ask(`/api/frame/session${query}`));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cap = (core: FrameCore, c: string, method: string, arg: unknown, query = ''): Promise<any> =>
  answer(core, ask(`/api/frame/cap${query}`, 'POST', { cap: c, method, args: [arg], client: 'embedclient01', brokerGen: core.brokerGen }));

describe('embed.resolve', () => {
  const embeds = lookups();
  const core = mountFrameCore(pageRoot({}), envFor({ embeds }));
  after(() => core.close());

  it('names the artifact a link points at, with the place after # as given', async () => {
    embeds.asked.length = 0;
    assert.deepEqual((await cap(core, 'embed', 'resolve', { link: `open-artifacts://artifact/${DECK.id}` })).result, { ...DECK, part: '' });
    assert.deepEqual((await cap(core, 'embed', 'resolve', { link: `open-artifacts://artifact/${DECK.id}#slide-3` })).result, { ...DECK, part: '#slide-3' });
    assert.deepEqual((await cap(core, 'embed', 'resolve', { link: `http://localhost:4319/a/${DECK.id}#totals` })).result, { ...DECK, part: '#totals' });
    // A bare id is its address.
    assert.deepEqual((await cap(core, 'embed', 'resolve', { link: `${DECK.id}#totals`, editable: false })).result, { ...DECK, part: '#totals' });
    // A page artifact's link may name one of its pages, with a route in it.
    const app = `open-artifacts://artifact/${PAGE_ART.id}`;
    assert.deepEqual((await cap(core, 'embed', 'resolve', { link: `${PAGE_ART.id}?path=/shop/index.html#/orders/7` })).result, { ...PAGE_ART, part: '#/orders/7', path: 'shop/index.html' });
    assert.deepEqual((await cap(core, 'embed', 'resolve', { link: `${DECK.id}?path=a.html` })).result, { ...DECK, part: '' }, 'a page artifact has pages, a deck does not');
    for (const path of ['../a.html', 'https://evil.example/', 'a%20b']) {
      assert.equal((await cap(core, 'embed', 'resolve', { link: `${PAGE_ART.id}?path=${path}` })).error.code, 'invalid_argument', path);
    }
    assert.deepEqual(embeds.asked.splice(4), [app, `open-artifacts://artifact/${DECK.id}`]);
    // The lookup never sees the part.
    assert.deepEqual(embeds.asked, [
      `open-artifacts://artifact/${DECK.id}`,
      `open-artifacts://artifact/${DECK.id}`,
      `http://localhost:4319/a/${DECK.id}`,
      `open-artifacts://artifact/${DECK.id}`,
    ]);
  });

  it('answers not_found for a link that names nothing, and self for this artifact', async () => {
    assert.equal((await cap(core, 'embed', 'resolve', { link: 'art_nowhere0001' })).error.code, 'not_found');
    assert.equal((await cap(core, 'embed', 'resolve', { link: 'https://example.com/a/art_nowhere0001' })).error.code, 'not_found');
    assert.equal((await cap(core, 'embed', 'resolve', { link: SELF })).error.code, 'self');
    assert.equal((await cap(core, 'embed', 'resolve', { link: `open-artifacts://artifact/${SELF}#top` })).error.code, 'self');
  });

  it('refuses a link that is not one, before looking it up', async () => {
    embeds.asked.length = 0;
    for (const link of [undefined, 42, '', ' ', 'x'.repeat(4097), `${DECK.id}#`, `${DECK.id}#a b`, `${DECK.id}#a#b`, `${DECK.id}#${'p'.repeat(513)}`, '#totals']) {
      const r = await cap(core, 'embed', 'resolve', { link });
      assert.equal(r.error?.code, 'invalid_argument', `${JSON.stringify(link)?.slice(0, 40)}: ${JSON.stringify(r).slice(0, 200)}`);
    }
    assert.deepEqual(embeds.asked, []);
    assert.equal((await cap(core, 'embed', 'resolve', { link: `${DECK.id}#${'p'.repeat(512)}` })).result.part.length, 513);
  });

  it('is no method but resolve', async () => {
    assert.equal((await cap(core, 'embed', 'render', { link: DECK.id })).error.code, 'invalid_request');
  });
});

describe('a page opened by its path', () => {
  const root = pageRoot({});
  mkdirSync(join(root, 'guide'));
  writeFileSync(join(root, 'guide', 'setup.html'), '<!doctype html><html><head><title>Setup</title></head><body>steps</body></html>');
  writeFileSync(join(root, 'notes.txt'), 'plain');
  const core = mountFrameCore(root, envFor());
  after(() => core.close());
  /** The page origin's answer to a request, as the inner shell's frame (or, without a Referer, a link on the page) makes it. */
  const get = async (path: string, headers: Record<string, string>): Promise<{ status: number; body: string; location: unknown; policy: unknown }> => {
    const reply = (await core.contentRequest({ method: 'GET', url: `/_f/v1/${path}`, headers, body: async () => Buffer.alloc(0) })) as FrameReply;
    return { status: reply.status, body: Buffer.from(replyBytes(reply.body) ?? '').toString('utf8'), location: reply.headers.Location, policy: reply.headers['Referrer-Policy'] };
  };
  const framed = { referer: `${SHELL}/`, 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'cross-site' };
  const linked = { 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-origin' };

  it('runs as the first page does when the Shell opens it, and is a plain file to a link', async () => {
    const opened = await get('guide/setup.html', framed);
    assert.equal(opened.status, 200);
    assert.match(opened.body, /<head><script>window\.__FRAME_PREAMBLE[^]*<title>Setup<\/title>/);
    const followed = await get('guide/setup.html', linked);
    assert.equal(followed.status, 200);
    assert.doesNotMatch(followed.body, /__FRAME_PREAMBLE/);
    assert.equal((await get('notes.txt', framed)).body, 'plain');
  });

  it('that is not there opens the artifact at its start; a broken link on the page stays a broken link', async () => {
    assert.deepEqual(await get('gone.html', framed), { status: 302, body: '', location: '/_f/v1/', policy: 'origin' });
    assert.equal((await get('gone.html', linked)).status, 404);
    assert.equal((await get('gone.html', { ...framed, referer: 'https://elsewhere.example/' })).status, 404);
  });
});

describe("embed.resolve with the call's request (a site looks the link up for the viewer who asks)", () => {
  const PEER = { placed: 'the viewer of this call' };
  const seen: Array<{ link: string; req: FrameRequest | undefined }> = [];
  // A site's lookups: nothing for a request it did not place.
  const embeds: FrameEmbeds = {
    resolve: async (link, req) => {
      seen.push({ link, req });
      if (req?.peer !== PEER) return null;
      if (link === `open-artifacts://artifact/${DECK.id}`) return DECK;
      return link === `open-artifacts://artifact/${SELF}` ? { id: SELF, type: 'page', title: 'Embedder' } : null;
    },
  };
  const env = envFor({ embeds });
  const core = mountFrameCore(pageRoot({}), env);
  after(() => core.close());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const placed = (link: string): Promise<any> =>
    answer(core, { ...ask('/api/frame/cap', 'POST', { cap: 'embed', method: 'resolve', args: [{ link }], client: 'embedclient01', brokerGen: core.brokerGen }), peer: PEER });

  it('hands the lookup the request of the call, never the part', async () => {
    seen.length = 0;
    assert.deepEqual((await placed(`${DECK.id}#totals`)).result, { ...DECK, part: '#totals' });
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.link, `open-artifacts://artifact/${DECK.id}`);
    assert.equal(seen[0]!.req?.peer, PEER);
    assert.equal(new URL(seen[0]!.req!.url, 'http://local').pathname, '/api/frame/cap');
  });

  it('still answers self, not_found and invalid_argument', async () => {
    assert.equal((await placed(SELF)).error.code, 'self');
    assert.equal((await placed('art_nowhere0001')).error.code, 'not_found');
    assert.equal((await placed(`${DECK.id}#a b`)).error.code, 'invalid_argument');
    // A request the site did not place as this viewer (here: none on it) names nothing.
    assert.equal((await cap(core, 'embed', 'resolve', { link: DECK.id })).error.code, 'not_found');
  });

  it("a call the host makes itself has no request: the lookup is told so, and a site's names nothing", async () => {
    seen.length = 0;
    const reply = (await core.call({ cap: 'embed', method: 'resolve', args: [{ link: DECK.id }], client: 'embedclient01' }, OWNER)) as { error?: { code: string } };
    assert.equal(reply.error?.code, 'not_found');
    assert.deepEqual(seen, [{ link: `open-artifacts://artifact/${DECK.id}`, req: undefined }]);
  });

  it('answers unsupported once the environment no longer looks artifacts up', async () => {
    const gone = envFor({ embeds });
    const without = mountFrameCore(pageRoot({}), gone);
    try {
      assert.ok((await session(without)).grants.includes('embed'));
      delete gone.embeds;
      assert.equal((await cap(without, 'embed', 'resolve', { link: DECK.id })).error.code, 'unsupported');
    } finally {
      without.close();
    }
  });
});

describe('the embed grant', () => {
  it('reaches a page with lookups: its session, its boot and a rewire, declared or not', async () => {
    const root = pageRoot({ db: true });
    const core = mountFrameCore(root, envFor({ embeds: lookups() }));
    try {
      const s = await session(core);
      assert.ok(s.grants.includes('embed'), JSON.stringify(s.grants));
      assert.deepEqual(s.configs.embed, {});
      assert.equal((await cap(core, 'permissions', 'state', { name: 'embed' })).result, 'granted');
      const index = (await core.contentRequest({ method: 'GET', url: `/_f/${core.ver}/`, headers: {}, body: async () => new Uint8Array(0) })) as FrameReply;
      assert.equal(index.status, 200);
      const boot = JSON.parse(/window\.__OPEN_ARTIFACTS_FRAME=(\{.*?\});<\/script>/.exec(Buffer.from(replyBytes(index.body)!).toString('utf8'))![1]!);
      assert.ok(boot.grants.includes('embed'), JSON.stringify(boot.grants));
      const events: FrameEvent[] = [];
      const closed = core.connect(ask('/api/frame/events?c=embedclient01'), 'embedclient01', { send: (e) => events.push(e), end: () => {} });
      writeFileSync(join(root, '.artifact.json'), JSON.stringify({ id: SELF, type: 'page', capabilities: { db: true, room: {} } }));
      assert.equal(core.capabilitiesChanged(), true);
      const rewired = events.find((e) => e.t === 'rewired') as { caps: string[] } | undefined;
      assert.ok(rewired?.caps.includes('embed') && rewired.caps.includes('room'), JSON.stringify(events));
      closed();
    } finally {
      core.close();
    }
  });

  it('a page that declares embed gets it as any page does, and no stub', async () => {
    const declared = mountFrameCore(pageRoot({ embed: true }), envFor({ embeds: lookups() }));
    const without = mountFrameCore(pageRoot({ embed: true }), envFor());
    try {
      assert.ok((await session(declared)).grants.includes('embed'));
      const s = await session(without);
      assert.equal(s.grants.includes('embed'), false);
      assert.equal('embed' in s.stubs, false);
      assert.equal((await cap(without, 'embed', 'resolve', { link: DECK.id })).error.code, 'not_granted');
    } finally {
      declared.close();
      without.close();
    }
  });

  it('is not granted where nothing looks artifacts up, nor to a type\'s page that does not declare it', async () => {
    const bare = mountFrameCore(pageRoot({}), envFor());
    const typed = mountFrameCore(pageRoot({}), envFor({ page: false, embeds: lookups() }));
    try {
      for (const core of [bare, typed]) {
        assert.equal((await session(core)).grants.includes('embed'), false);
        assert.equal((await cap(core, 'embed', 'resolve', { link: DECK.id })).error.code, 'not_granted');
      }
    } finally {
      bare.close();
      typed.close();
    }
  });

  it('reaches the page of a type that declares it, with the refusals a page gets', async () => {
    const declaring = (capabilities: Record<string, Record<string, never>>): FrameEnv['type'] => ({ ...envFor().type, declaration: () => ({ key: 'story', capabilities, monitoring: {} }) });
    const embeds = lookups();
    const typed = mountFrameCore(pageRoot({}), envFor({ page: false, embeds, type: declaring({ db: {}, embed: {} }) }));
    const nowhere = mountFrameCore(pageRoot({}), envFor({ page: false, type: declaring({ embed: {} }) }));
    try {
      const s = await session(typed);
      assert.ok(s.grants.includes('embed') && s.grants.includes('db'), JSON.stringify(s.grants));
      assert.equal('embed' in s.stubs, false);
      assert.deepEqual((await cap(typed, 'embed', 'resolve', { link: `${DECK.id}#slide-2` })).result, { ...DECK, part: '#slide-2' });
      assert.equal((await cap(typed, 'embed', 'resolve', { link: SELF })).error.code, 'self');
      assert.equal((await cap(typed, 'embed', 'resolve', { link: 'art_nothing00001' })).error.code, 'not_found');
      // Nothing here looks artifacts up: the declaration alone grants nothing, and is no stub either.
      const none = await session(nowhere);
      assert.equal(none.grants.includes('embed'), false);
      assert.equal('embed' in none.stubs, false);
    } finally {
      typed.close();
      nowhere.close();
    }
  });

  it('is the owner\'s alone on a type\'s page too: a guest of the network gets none', async () => {
    const guest: FrameViewer = { ...OWNER, id: 'guest', level: 'admin', network: 'editor' };
    const typed = mountFrameCore(pageRoot({}), envFor({
      page: false,
      embeds: lookups(),
      viewer: () => guest,
      type: { ...envFor().type, declaration: () => ({ key: 'story', capabilities: { embed: {} }, monitoring: {} }) },
    }));
    try {
      assert.equal((await session(typed)).grants.includes('embed'), false);
      assert.equal((await cap(typed, 'embed', 'resolve', { link: DECK.id })).error.code, 'not_granted');
    } finally {
      typed.close();
    }
  });
});

describe('card=read: an inner shell shown view-only', () => {
  const root = pageRoot({ db: true, assets: {}, comments: true });
  const core = mountFrameCore(root, envFor({ embeds: lookups() }));
  after(() => core.close());
  const READ = '?card=read';

  it("its session's viewer is at view, cannot edit and cannot comment", async () => {
    const own = await session(core);
    assert.equal(own.me.isOwner, true);
    assert.equal(own.me.canEdit, true);
    assert.equal(own.comments.available, true);
    const read = await session(core, READ);
    assert.equal(read.me.isOwner, false);
    assert.equal(read.me.canEdit, false);
    assert.equal(read.me.id, own.me.id, 'the same person');
    assert.equal(read.comments.available, false);
    assert.equal(read.agent.available, false);
    for (const c of ['comments', 'assets']) assert.equal(read.grants.includes(c), false, c);
    assert.ok(read.grants.includes('db') && read.grants.includes('embed'), JSON.stringify(read.grants));
  });

  it('writes nothing: a db write, a publish, an upload and a comment are refused, and go in without it', async () => {
    assert.equal((await cap(core, 'db', 'set', { path: 'notes/a', data: { n: 1 } }, READ)).error?.code, 'invalid_argument');
    assert.equal((await cap(core, 'artifact', 'publish', { files: { 'notes.txt': { text: 'n' } } }, READ)).error?.code, 'not_writer');
    const upload = (query: string) => answer(core, ask(`/api/frame/upload?type=image/png${query}`, 'POST', Buffer.from('png'), 'image/png'));
    assert.equal((await upload('&card=read')).error?.code, 'not_granted');
    assert.equal((await cap(core, 'comments', 'create', { anchor: {}, text: 'from the page' }, READ)).error?.code, 'not_granted');
    const shellComment = await answer(
      core,
      ask(`/api/frame/cap${READ}`, 'POST', { cap: 'comments', method: 'create', args: [{ anchor: { selector: 'body' }, text: 'from comment mode' }], client: 'embedclient01', brokerGen: core.brokerGen, shell: true }),
    );
    assert.equal(shellComment.error?.code, 'not_granted');
    assert.deepEqual((await answer(core, ask(`/api/frame/title${READ}`, 'POST', { title: 'Renamed' }))).applied, false);
    // Reads still answer.
    assert.ok(!(await cap(core, 'db', 'get', { path: 'notes/a' }, READ)).error);
    assert.deepEqual((await cap(core, 'embed', 'resolve', { link: DECK.id }, READ)).result, { ...DECK, part: '' });

    assert.ok(!(await cap(core, 'db', 'set', { path: 'notes/a', data: { n: 1 } })).error);
    assert.ok(!(await cap(core, 'artifact', 'publish', { files: { 'notes.txt': { text: 'n' } } })).error);
    assert.ok((await upload('')).result?.id);
    assert.ok((await cap(core, 'comments', 'create', { anchor: {}, text: 'from the page' })).result?.threadId);
  });

  it('its event stream is a viewer who is told no comment count', async () => {
    assert.ok(core.comments.openCount() > 0);
    const hello = (query: string): FrameEvent => {
      const events: FrameEvent[] = [];
      const closed = core.connect(ask(`/api/frame/events?c=embedclient02${query}`), 'embedclient02', { send: (e) => events.push(e), end: () => {} });
      closed();
      return events[0]!;
    };
    assert.equal((hello('&card=read') as { count: number }).count, 0);
    assert.equal((hello('') as { count: number }).count, core.comments.openCount());
  });

  it('only card=read does it', async () => {
    for (const query of ['?card=edit', '?card=', '?cards=read']) assert.equal((await session(core, query)).me.canEdit, true, query);
  });
});

// ---- on this computer ----------------------------------------------------------------------------------------------

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function http(port: number, opts: { method?: string; path: string; headers?: Record<string, string | number>; body?: unknown }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const data = opts.body === undefined ? undefined : Buffer.from(JSON.stringify(opts.body));
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'GET',
        path: opts.path,
        headers: { Host: `127.0.0.1:${port}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}), ...opts.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown;
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

describe('embed on this computer', () => {
  const SECRET = 'test-secret-0123456789';
  const OLD = 'art_embedolder1';
  let tmp: string;
  let daemon: Server;
  let server: TypeServer;
  let port: number;
  let site: FrameSite;
  let prefix: string;
  const infoAsked: unknown[] = [];

  before(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'open-artifacts-frame-embed-local-'));
    const typeDir = join(tmp, 'page');
    mkdirSync(typeDir, { recursive: true });
    writeFileSync(join(typeDir, 'artifact-type.json'), JSON.stringify({ name: 'Page', openArtifacts: { style: 'page' } }));
    writeFileSync(join(typeDir, 'SKILL.md'), '---\nname: page\ndescription: test\n---\n');
    const root = join(tmp, 'embedder');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, '.artifact.json'), JSON.stringify({ id: SELF, type: 'page', capabilities: { db: true } }));

    // The daemon's `artifact.info`: the deck, this page, and an artifact a daemon from before embeds names without an id.
    daemon = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
        const url = new URL(req.url ?? '/', 'http://x');
        res.setHeader('Content-Type', 'application/json');
        if (req.headers.authorization !== 'Bearer type-token') return res.writeHead(401).end('{}');
        if (url.pathname === '/api/open-artifacts.type.artifact.info') {
          infoAsked.push(body);
          const artifacts: Record<string, unknown> = {};
          for (const link of body.links as string[]) {
            if (link === `open-artifacts://artifact/${DECK.id}`) artifacts[link] = DECK;
            if (link === `open-artifacts://artifact/${SELF}`) artifacts[link] = { id: SELF, type: 'page', title: 'Embedder' };
            if (link === `open-artifacts://artifact/${OLD}`) artifacts[link] = { type: 'docs', title: 'Older' };
          }
          return res.end(JSON.stringify({ artifacts }));
        }
        if (url.pathname === '/api/open-artifacts.type.artifact') return res.end(JSON.stringify({ id: url.searchParams.get('id'), agentName: 'Agent' }));
        if (url.pathname === '/api/open-artifacts.type.presence') return res.end(JSON.stringify({ presence: 'online', canSend: true, canSendSession: true, busy: false, agentName: 'Agent' }));
        res.end('{}');
      });
    });
    await new Promise<void>((r) => daemon.listen(0, '127.0.0.1', r));

    server = new TypeServer({
      mountSite: async (r, ctx) => (site = await mountFrameSite(r, { ...ctx, typeDir, page: true })),
      actions: frameActions,
      type: 'page',
      port: 0,
      secret: SECRET,
      idleMs: 0,
      contentHosts: true,
      daemon: new TypeApi({ url: `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`, token: 'type-token' }),
      log: () => undefined,
    });
    await server.listen();
    port = server.port;
    const opened = await http(port, { method: 'POST', path: '/__open-artifacts/open', headers: { Authorization: `Bearer ${SECRET}` }, body: { id: SELF, root, title: 'Embedder' } });
    assert.equal(opened.status, 200, opened.text);
    prefix = new URL(opened.json.url).pathname;
  });

  after(async () => {
    server.close();
    await new Promise((r) => daemon.close(r));
    rmSync(tmp, { recursive: true, force: true });
  });

  const api = (at: string, name: string, body?: unknown): Promise<Reply> =>
    http(port, { method: body ? 'POST' : 'GET', path: `${at}api/frame/${name}`, headers: { Origin: `http://127.0.0.1:${port}` }, body });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const resolve = async (at: string, link: string): Promise<any> => {
    const gen = (await api(at, 'session')).json.brokerGen;
    const r = await api(at, 'cap', { cap: 'embed', method: 'resolve', args: [{ link, editable: true }], client: 'embedclient01', brokerGen: gen });
    assert.equal(r.status, 200, r.text);
    return r.json;
  };

  it('grants embed to the page and asks the daemon, as this artifact, for the link without its part', async () => {
    assert.ok((await api(prefix, 'session')).json.grants.includes('embed'));
    infoAsked.length = 0;
    assert.deepEqual((await resolve(prefix, `${DECK.id}#slide-2`)).result, { ...DECK, part: '#slide-2' });
    assert.deepEqual(infoAsked, [{ id: SELF, links: [`open-artifacts://artifact/${DECK.id}`] }]);
    assert.equal((await resolve(prefix, SELF)).error.code, 'self');
    assert.equal((await resolve(prefix, 'art_nowhere0001')).error.code, 'not_found');
    // A daemon from before embeds names the artifact without its id: nothing to show it by.
    assert.equal((await resolve(prefix, OLD)).error.code, 'not_found');
  });

  it("a snapshot's visit is answered snapshot, and stays a snapshot's visit when asked view-only", async () => {
    const visit = site.beginSnapshot();
    const at = new URL(visit.url).pathname;
    try {
      infoAsked.length = 0;
      assert.equal((await resolve(at, `${DECK.id}`)).error.code, 'snapshot');
      assert.deepEqual(infoAsked, [], 'the daemon was not asked');
      const read = await api(at, 'session?card=read');
      assert.equal(read.status, 200, read.text);
      assert.equal(read.json.snapshot, true);
      assert.equal(read.json.me.canEdit, false);
    } finally {
      visit.end();
    }
  });

  it('frame-host looks artifacts up only with a daemon to ask', () => {
    const ctx = (daemon: TypeApi): SiteContext =>
      ({ id: SELF, title: 'Embedder', daemon, log: () => {}, local: () => true, contentOrigin: `http://${SELF}.frame.localhost:4319`, agentHook: {} }) as unknown as SiteContext;
    const options = { typeDir: tmp, page: true, contentSecurityPolicy: null, restricted: false };
    const type = localTypeSource(join(tmp, 'page'));
    assert.ok(localFrameEnv(tmp, ctx(new TypeApi({ url: 'http://127.0.0.1:1', token: 't' })), options, type).embeds);
    assert.equal(localFrameEnv(tmp, ctx(new TypeApi({ url: '', token: '' })), options, type).embeds, undefined);
  });
});
