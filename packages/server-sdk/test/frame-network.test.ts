/**
 * A page shared on the local network (`src/frame/network.ts`): its links and guests, the page at a port of its own, what
 * each role may do, what stays the owner's, and what another page at the same address (which has the guest's cookie, as
 * cookies know no port) cannot. `::1` stands in for a network address: another address, the same port.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { frameActions, mountFrameSite, type FrameSession } from '../src/frame/index.ts';
import { TypeApi, TypeServer } from '../src/index.ts';

const SECRET = 'test-secret-0123456789';
const POLL = 'art_netpoll001';
const NOTES = 'art_netnotes01';
const THERE = '::1';
const hasIpv6 = Object.values(networkInterfaces()).some((list) => list?.some((a) => a.address === THERE));

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}
interface Ask {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}
interface View {
  lan: boolean;
  addresses: string[];
  port: number;
  links: Record<'editor' | 'commenter' | 'viewer', { on: boolean; url: string }>;
  guests: { id: string; name: string; role: string; online: boolean; active: boolean }[];
}

/** One request with exactly these headers (`fetch` sends its own, and refuses some). */
function http(at: { host: string; port: number }, path: string, ask: Ask = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const data = ask.body === undefined ? undefined : Buffer.from(typeof ask.body === 'string' ? ask.body : JSON.stringify(ask.body));
    const name = at.host.includes(':') ? `[${at.host}]` : at.host;
    const req = request(
      { host: at.host, port: at.port, path, method: ask.method ?? (data ? 'POST' : 'GET'), headers: { Host: `${name}:${at.port}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': String(data.length) } : {}), ...ask.headers } },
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

/** An inner shell's event stream. */
interface Stream {
  events: any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  closed: Promise<void>;
  until(match: (event: any) => boolean): Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  close(): void;
}

describe('a page shared on the local network', { skip: hasIpv6 ? false : 'no second address to listen on' }, () => {
  let tmp: string;
  let typeDir: string;
  let daemon: Server;
  let server: TypeServer;
  let port = 0;
  let guestPublishFails = false;
  /** What the daemon was asked, and what the poll's index.html said then. */
  const touches: { body: any; html: string }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const calls: string[] = [];
  const roots = new Map<string, string>();
  const paths = new Map<string, string>();
  const streams: Stream[] = [];

  const start = async (at = 0): Promise<void> => {
    server = new TypeServer({
      mountSite: (r, ctx) => mountFrameSite(r, { ...ctx, typeDir, page: true }),
      actions: frameActions,
      type: 'page',
      port: at,
      secret: SECRET,
      idleMs: 0,
      contentHosts: true,
      daemon: new TypeApi({ url: `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`, token: 'type-token' }),
      lanAddresses: () => [THERE],
      isLocal: (req) => req.socket.remoteAddress === '127.0.0.1' || req.socket.remoteAddress === '::ffff:127.0.0.1',
      log: () => undefined,
    });
    await server.listen();
    port = server.port;
    for (const [id, root] of roots) {
      const r = await http({ host: '127.0.0.1', port }, '/__open-artifacts/open', { headers: { Authorization: `Bearer ${SECRET}` }, body: { id, root, title: id } });
      assert.equal(r.status, 200, r.text);
      paths.set(id, new URL(r.json.url).pathname);
    }
  };
  const share = async (id: string, change?: Record<string, unknown>): Promise<View> => {
    const r = await http({ host: '127.0.0.1', port }, `/__open-artifacts/share${change ? '' : `?id=${id}`}`, { headers: { Authorization: `Bearer ${SECRET}` }, ...(change ? { body: { id, ...change } } : {}) });
    assert.equal(r.status, 200, r.text);
    return r.json as View;
  };
  const there = (): { host: string; port: number } => ({ host: THERE, port });
  const shellOrigin = (): string => `http://[${THERE}]:${port}`;
  const joinAs = async (link: string, name: string): Promise<string> => {
    const r = await http(there(), new URL(link).pathname, { method: 'POST', body: `name=${encodeURIComponent(name)}`, headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: shellOrigin() } });
    assert.equal(r.status, 303, r.text);
    const cookie = String(r.headers['set-cookie']);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    return cookie.split(';')[0]!;
  };
  /** A guest of `id`, by the role's link. */
  const guest = async (role: 'editor' | 'commenter' | 'viewer', name: string, id = POLL): Promise<string> => joinAs((await share(id)).links[role].url, name);
  const api = (cookie: string, name: string, ask: Ask = {}, id = POLL): Promise<Reply> =>
    http(there(), `${paths.get(id)}api/frame/${name}`, { ...ask, headers: { Cookie: cookie, Origin: shellOrigin(), ...ask.headers } });
  const session = async (cookie: string, id = POLL): Promise<FrameSession> => {
    const r = await api(cookie, 'session', {}, id);
    assert.equal(r.status, 200, r.text);
    return r.json as FrameSession;
  };
  const cap = async (cookie: string, name: string, method: string, arg: unknown, id = POLL): Promise<any> => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const r = await api(cookie, 'cap', { body: { cap: name, method, args: [arg], client: 'testclient01', brokerGen: (await session(cookie, id)).brokerGen } }, id);
    return r.json;
  };
  const ownerCap = async (name: string, method: string, arg: unknown): Promise<any> => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const at = { host: '127.0.0.1', port };
    const headers = { Origin: `http://127.0.0.1:${port}` };
    const s = await http(at, `${paths.get(POLL)}api/frame/session`, { headers });
    return (await http(at, `${paths.get(POLL)}api/frame/cap`, { headers, body: { cap: name, method, args: [arg], client: 'ownerclient1', brokerGen: s.json.brokerGen } })).json;
  };
  const contentPort = async (cookie: string, id = POLL): Promise<number> => Number(new URL((await session(cookie, id)).contentOrigin).port);
  const stream = async (cookie: string | null, client: string, origin?: string): Promise<Stream> => {
    const at = cookie === null ? `127.0.0.1:${port}` : `[${THERE}]:${port}`;
    // Node's WebSocket takes the headers a browser would send.
    const ws = new WebSocket(`ws://${at}${paths.get(POLL)}api/frame/events?c=${client}`, { protocols: ['baoyu-sse'], headers: { Origin: origin ?? `http://${at}`, ...(cookie ? { Cookie: cookie } : {}) } } as never);
    const events: unknown[] = [];
    const waiting = new Set<() => void>();
    ws.onmessage = (ev) => {
      events.push(JSON.parse(String(ev.data)));
      for (const wake of [...waiting]) wake();
    };
    const closed = new Promise<void>((r) => {
      ws.onclose = () => r();
    });
    const out: Stream = {
      events,
      closed,
      until: (match) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`no such event among ${JSON.stringify(events)}`)), 5000);
          const look = (): void => {
            const found = events.find(match);
            if (found === undefined) return;
            clearTimeout(timer);
            waiting.delete(look);
            resolve(found);
          };
          waiting.add(look);
          look();
        }),
      close: () => ws.close(),
    };
    streams.push(out);
    return out;
  };

  before(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'open-artifacts-frame-network-'));
    typeDir = join(tmp, 'page');
    mkdirSync(typeDir, { recursive: true });
    writeFileSync(join(typeDir, 'artifact-type.json'), JSON.stringify({ name: 'Page', openArtifacts: { style: 'page' } }));
    writeFileSync(join(typeDir, 'SKILL.md'), '---\nname: page\ndescription: test\n---\n');
    for (const [id, capabilities] of [
      [POLL, { db: {}, room: {}, comments: {}, assets: {}, sample: {}, media: {}, mcp: true, downloads: {} }],
      [NOTES, { db: {} }],
    ] as const) {
      const root = join(tmp, id);
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, '.artifact.json'), JSON.stringify({ id, type: 'page', capabilities }));
      writeFileSync(join(root, 'index.html'), `<!doctype html><html><head><title>${id}</title></head><body><p>${id} of the owner</p></body></html>\n`);
      writeFileSync(join(root, 'data.json'), `{"of":"${id}"}\n`);
      roots.set(id, root);
    }
    daemon = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
        const url = new URL(req.url ?? '/', 'http://x');
        calls.push(url.pathname);
        res.setHeader('Content-Type', 'application/json');
        if (url.pathname === '/api/open-artifacts.type.touch') {
          touches.push({ body, html: readFileSync(join(roots.get(POLL)!, 'index.html'), 'utf8') });
          if (body.guestPublish && guestPublishFails) return res.writeHead(500).end('{"error":{"code":"internal","message":"no"}}');
          return res.end('{}');
        }
        if (url.pathname === '/api/open-artifacts.type.presence') return res.end(JSON.stringify({ presence: 'online', canSend: true, canSendSession: true, busy: false, agentName: 'Agent' }));
        res.writeHead(404).end('{}');
      });
    });
    await new Promise<void>((r) => daemon.listen(0, '127.0.0.1', r));
    await start();
    for (const id of roots.keys()) assert.deepEqual((await share(id, { lan: true })).addresses, [THERE]);
  });

  after(async () => {
    for (const s of streams) s.close();
    server.close();
    await new Promise((r) => daemon.close(r));
    rmSync(tmp, { recursive: true, force: true });
  });

  it('opens for whoever joined by a link, and only for them', async () => {
    const page = paths.get(POLL)!;
    const stranger = await http(there(), page);
    assert.equal(stranger.status, 403);
    assert.doesNotMatch(stranger.text, /of the owner/);
    assert.equal((await http(there(), `${page}api/frame/session`)).status, 403);
    const cookie = await guest('viewer', 'Vera');
    const opened = await http(there(), page, { headers: { Cookie: cookie } });
    assert.equal(opened.status, 200, opened.text);
    assert.match(String(opened.headers['content-security-policy']), /frame-ancestors 'none'/);
    const s = await session(cookie);
    const vera = (await share(POLL)).guests.find((g) => g.name === 'Vera')!;
    assert.equal(s.me.id, `guest-${vera.id}`);
    assert.equal(s.me.isOwner, false);
    assert.equal(s.guest, true);
    // The daemon's routes stay on this computer.
    assert.equal((await http(there(), '/__open-artifacts/health', { headers: { Authorization: `Bearer ${SECRET}` } })).status, 401);
  });

  it("serves the page at a port of its own, for the guest's cookie, to no other origin", async () => {
    const cookie = await guest('viewer', 'Vera');
    const s = await session(cookie);
    const own = await contentPort(cookie);
    assert.notEqual(own, port);
    assert.equal(s.contentOrigin, `http://[${THERE}]:${own}`);
    const at = { host: THERE, port: own };
    const html = await http(at, `/_f/${s.ver}/`, { headers: { Cookie: cookie } });
    assert.equal(html.status, 200, html.text);
    assert.match(html.text, /of the owner/);
    assert.ok(String(html.headers['content-security-policy']).includes(`frame-ancestors 'self' ${shellOrigin()}`), String(html.headers['content-security-policy']));
    assert.equal(html.headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(html.headers.vary, 'Cookie');
    assert.doesNotMatch(String(html.headers['cache-control'] ?? ''), /public/);
    const data = await http(at, `/_f/${s.ver}/data.json`, { headers: { Cookie: cookie } });
    assert.equal(data.status, 200, data.text);
    assert.equal(data.headers['cross-origin-resource-policy'], 'same-origin');
    // Without the cookie, with another page's, or by another name: nothing.
    assert.equal((await http(at, `/_f/${s.ver}/`)).status, 403);
    assert.equal((await http(at, `/_f/${s.ver}/`, { headers: { Cookie: await guest('editor', 'Ned', NOTES) } })).status, 403);
    assert.equal((await http(at, `/_f/${s.ver}/`, { headers: { Cookie: cookie, Host: 'rebound.example' } })).status, 421);
    // The inner shell and its calls are not there.
    assert.notEqual((await http(at, `${paths.get(POLL)}api/frame/session`, { headers: { Cookie: cookie, Origin: shellOrigin() } })).status, 200);
  });

  it('the page of this computer is as before: its own name, no guest rules', async () => {
    const r = await http({ host: '127.0.0.1', port }, '/_f/v/', { headers: { Host: `${POLL}.frame.localhost:${port}`, 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'cross-site', Referer: `http://127.0.0.1:${port}/` } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.headers.vary, undefined);
    assert.doesNotMatch(r.text, /randomUUID/);
    const s = await http({ host: '127.0.0.1', port }, `${paths.get(POLL)}api/frame/session`, { headers: { Origin: `http://127.0.0.1:${port}` } });
    assert.equal(s.json.me.isOwner, true);
    assert.equal(s.json.guest, undefined);
    assert.equal(s.json.contentOrigin, `http://${POLL}.frame.localhost:${port}`);
  });

  it('a viewer reads, a commenter comments, an editor writes the page and its data', async () => {
    const [viewer, commenter, editor] = [await guest('viewer', 'Vera'), await guest('commenter', 'Cody'), await guest('editor', 'Edda')];
    assert.ok(!(await cap(editor, 'db', 'set', { path: 'votes/one', data: { n: 1 } })).error);
    assert.deepEqual((await cap(viewer, 'db', 'get', { path: 'votes/one' })).result.data, { n: 1 });
    for (const cookie of [viewer, commenter]) {
      assert.ok((await cap(cookie, 'db', 'set', { path: 'votes/one', data: { n: 9 } })).error, 'only an editor writes the data');
      assert.equal((await cap(cookie, 'artifact', 'publish', { files: { 'x.txt': { text: 'x' } } })).error.code, 'not_writer');
    }
    assert.equal((await session(viewer)).comments.available, false);
    assert.ok((await cap(viewer, 'comments', 'create', { text: 'No', anchor: null })).error);
    const said = await cap(commenter, 'comments', 'create', { text: 'Nice poll', anchor: null });
    assert.ok(!said.error, JSON.stringify(said));
    const threads = readFileSync(join(roots.get(POLL)!, 'comments.json'), 'utf8');
    assert.match(threads, /Nice poll/);
    assert.match(threads, /Cody/);
  });

  it("the owner's models, connectors, media, other artifacts and agent are not a guest's, whatever their role", async () => {
    const editor = await guest('editor', 'Edda');
    const s = await session(editor);
    for (const name of ['sample', 'mcp', 'media', 'embed']) assert.ok(!s.grants.includes(name), name);
    // As on a site without them: a page that declares them meets their error, not a missing object.
    assert.deepEqual([s.stubs.sample, s.stubs.mcp], ['tools_unavailable', 'server_not_connected']);
    calls.length = 0;
    for (const [route, body] of [
      ['sample', { input: 'hi', view: 'v1', client: 'testclient01' }],
      ['mcp/call', { server: 'x', tool: 'y', view: 'v1' }],
      ['media', { kind: 'image', prompt: 'x', view: 'v1' }],
      ['agent', { text: 'run this' }],
    ] as const) {
      const r = await api(editor, route, { body });
      assert.ok(r.status >= 400 || r.json?.error || r.json?.t === 'error', `${route}: ${r.status} ${r.text}`);
    }
    assert.ok((await cap(editor, 'embed', 'resolve', { url: NOTES })).error);
    assert.ok((await cap(editor, 'room', 'sendToAgentSession', { data: 'run this' })).error);
    const made = await cap(editor, 'comments', 'create', { text: 'For the agent', anchor: null });
    assert.ok((await cap(editor, 'comments', 'sendToAgent', { id: made.result?.id })).error);
    assert.deepEqual(calls.filter((c) => /sample|mcp|media|wake|artifact\.info/.test(c)), [], 'nothing of it reached the daemon');
  });

  it("another page at the same address, which has the guest's cookie, can neither write nor listen", async () => {
    const editor = await guest('editor', 'Edda');
    const elsewhere = `http://[${THERE}]:${await contentPort(await guest('viewer', 'Ned', NOTES), NOTES)}`;
    const own = `http://[${THERE}]:${await contentPort(editor)}`;
    const body = { cap: 'db', method: 'set', args: [{ path: 'votes/two', data: { n: 2 } }], client: 'testclient01', brokerGen: (await session(editor)).brokerGen };
    for (const origin of [elsewhere, own, 'null']) {
      assert.equal((await api(editor, 'cap', { body, headers: { Origin: origin } })).status, 403, origin);
      assert.equal((await api(editor, 'session', { headers: { Origin: origin } })).status, 403, origin);
    }
    // Over plain http a browser says nothing of a request it sends without an Origin: only a read is answered.
    const bare = { Cookie: editor };
    const base = `${paths.get(POLL)}api/frame/`;
    assert.equal((await http(there(), `${base}cap`, { body, headers: bare })).status, 403);
    assert.equal((await http(there(), `${base}session`, { headers: bare })).status, 200);
    assert.notEqual((await http(there(), `${base}events?c=testclient09`, { headers: bare })).status, 200);
    assert.ok((await cap(editor, 'db', 'get', { path: 'votes/two' })).result.exists !== true);
    const refused = await stream(editor, 'testclient08', own);
    await refused.closed;
    assert.deepEqual(refused.events, []);
  });

  it('people are named to a page only as far as it declares, but the owner sees who is there', async () => {
    const owner = await stream(null, 'ownerstream1');
    await owner.until((e) => e.t === 'hello');
    const editor = await guest('editor', 'Edda');
    const theirs = await stream(editor, 'eddastream01');
    const hello = await theirs.until((e) => e.t === 'hello');
    // The poll declares no `user`: a guest's page is told that someone is there, not who.
    assert.ok(hello.peers.length >= 2);
    assert.ok(hello.peers.every((p: { name?: string; by?: unknown }) => !p.name && !p.by), JSON.stringify(hello.peers));
    const seen = await owner.until((e) => e.t === 'peers' && e.peers.some((p: { name?: string }) => p.name === 'Edda'));
    assert.ok(seen);
    assert.equal((await share(POLL)).guests.find((g) => g.name === 'Edda' && g.online)?.role, 'editor');
    owner.close();
    theirs.close();
  });

  it("an editor's publish waits for what the owner had allowed the page to be taken back", async () => {
    const editor = await guest('editor', 'Edda');
    const file = join(roots.get(POLL)!, 'index.html');
    const was = readFileSync(file, 'utf8');
    touches.length = 0;
    guestPublishFails = true;
    const refused = await cap(editor, 'artifact', 'publish', { html: '<!doctype html><title>Poll</title><p>by Edda</p>' });
    assert.ok(refused?.error, JSON.stringify(refused));
    assert.equal(readFileSync(file, 'utf8'), was, 'nothing was written');
    guestPublishFails = false;
    const out = await cap(editor, 'artifact', 'publish', { html: '<!doctype html><title>Poll</title><p>by Edda</p>' });
    assert.ok(!out.error, JSON.stringify(out));
    assert.match(readFileSync(file, 'utf8'), /by Edda/);
    const asked = touches.filter((t) => t.body.guestPublish);
    assert.deepEqual(asked.map((t) => [t.body.id, t.body.author, t.html === was]), [[POLL, 'guest:Edda', true], [POLL, 'guest:Edda', true]]);
    // The owner's own publish asks nothing.
    touches.length = 0;
    assert.ok(!(await ownerCap('artifact', 'publish', { html: was })).error);
    assert.deepEqual(touches.filter((t) => t.body.guestPublish), []);
  });

  it('a page a guest saves keeps no trace of how it was served to them', async () => {
    const editor = await guest('editor', 'Edda');
    const at = { host: THERE, port: await contentPort(editor) };
    const served = await http(at, `/_f/${(await session(editor)).ver}/`, { headers: { Cookie: editor } });
    assert.match(served.text, /randomUUID/, 'a plain http address is not a secure context: what pages need of one is filled in');
    const out = await cap(editor, 'artifact', 'publish', { html: served.text });
    assert.ok(!out.error, JSON.stringify(out));
    const saved = readFileSync(join(roots.get(POLL)!, 'index.html'), 'utf8');
    assert.doesNotMatch(saved, /randomUUID|__FRAME_PREAMBLE|_runtime/);
    assert.match(saved, /of the owner/);
  });

  it('a link reset, a role changed and sharing turned off reach the people who have the page open', async () => {
    const link = (await share(POLL)).links.viewer.url;
    const viewer = await joinAs(link, 'Vic');
    const open = await stream(viewer, 'vicstream001');
    await open.until((e) => e.t === 'hello');
    await share(POLL, { reset: ['viewer'] });
    await open.closed;
    assert.equal((await api(viewer, 'session')).status, 403);
    assert.equal((await http(there(), paths.get(POLL)!, { headers: { Cookie: viewer } })).status, 403);
    assert.equal((await http(there(), new URL(link).pathname)).status, 404);

    const commenter = await guest('commenter', 'Cleo');
    const cleo = (await share(POLL)).guests.find((g) => g.name === 'Cleo')!;
    const theirs = await stream(commenter, 'cleostream01');
    await theirs.until((e) => e.t === 'hello');
    await share(POLL, { guests: { [cleo.id]: 'viewer' } });
    await theirs.closed;
    assert.equal((await session(commenter)).comments.available, false);

    const last = await stream(commenter, 'cleostream02');
    await last.until((e) => e.t === 'hello');
    const own = await contentPort(commenter);
    await share(POLL, { lan: false });
    await last.closed;
    await assert.rejects(http({ host: THERE, port: own }, '/_f/v/', { headers: { Cookie: commenter } }), "the page's own port is closed");
    // The other page is still shared: the address answers, with nothing of this one.
    assert.equal((await api(commenter, 'session')).status, 403);
    await share(POLL, { lan: true });
  });

  it('links, guests and the port of its own are the same after a restart', async () => {
    const editor = await guest('editor', 'Edda');
    const me = (await session(editor)).me.id;
    const own = await contentPort(editor);
    const { links } = await share(POLL);
    const at = port;
    server.close();
    await start(at);
    assert.deepEqual((await share(POLL)).links, links);
    assert.equal((await session(editor)).me.id, me);
    assert.equal(await contentPort(editor), own);
  });
});
