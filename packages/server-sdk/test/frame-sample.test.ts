/**
 * `sample` on frame-host's side: the inner shell's three routes (`/api/frame/sample`, `…/sample/tool`,
 * `…/sample/limits`) in front of a fake daemon whose Type API streams scripted NDJSON: a streamed answer, a tool round
 * trip, an error line, a stream that breaks off, and the inner shell going away (which must reach the daemon). Before
 * the daemon sees anything: the grant, the images declaration, a snapshot's view. And a host without the service (the
 * hosted sites, for now) still answers `sample` exactly as the stub did.
 *
 * Then the page side, in a vm: the frame runtime loading client/sample.ts on first use, every check a call goes
 * through before it leaves, the microtask it leaves on, what `onText` is promised, `json`, page tools, and the ways a
 * call ends early (its signal, a rewire, the page closing, a silent shell).
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, afterEach, before, describe, it, mock } from 'node:test';
import vm from 'node:vm';
import { clientScriptFromSource } from '../src/frame/local.ts';
import { FrameCore, mountFrameCore, replyBytes } from '../src/frame/core.ts';
import type { FrameEnv, FrameReply, FrameRequest, FrameSampleService, FrameSampleStream, FrameViewer } from '../src/frame/env.ts';
import { PLAIN_GUARD } from '../src/frame/files.ts';
import { FrameSite, frameActions, mountFrameSite } from '../src/frame/index.ts';
import { TypeApi, TypeServer } from '../src/index.ts';
import { SAMPLE_MAX_QUEUED_BEFORE_START, SAMPLE_MAX_RUNNING, SAMPLE_MAX_WAITING } from '@openartifactsai/protocol/sample';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const SECRET = 'test-secret-0123456789';
const CLIENT = 'testclient01';
const ARTS = { plain: 'art_sampleplain1', images: 'art_sampleimgs01', search: 'art_samplesrch01', none: 'art_samplenone01' } as const;

interface Streamed {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  events: Any[];
}

/** POSTs JSON and reads the answer as NDJSON lines; `onEvent` may destroy the request (the shell going away). */
function stream(port: number, path: string, body: unknown, onEvent?: (event: Any, req: ReturnType<typeof request>) => void): Promise<Streamed> {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const events: Any[] = [];
    const req = request(
      { host: '127.0.0.1', port, method: 'POST', path, headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json', 'Content-Length': data.length } },
      (res) => {
        let buffered = '';
        const done = (): void => resolve({ status: res.statusCode ?? 0, headers: res.headers, events });
        res.on('data', (c: Buffer) => {
          buffered += c.toString('utf8');
          let at: number;
          while ((at = buffered.indexOf('\n')) >= 0) {
            const line = buffered.slice(0, at);
            buffered = buffered.slice(at + 1);
            if (!line.trim()) continue;
            const event = JSON.parse(line);
            events.push(event);
            onEvent?.(event, req);
          }
        });
        res.on('end', done);
        res.on('close', done);
      },
    );
    req.on('error', (error) => (req.destroyed ? resolve({ status: 0, headers: {}, events }) : reject(error)));
    req.end(data);
  });
}

function http(port: number, opts: { method?: string; path: string; host?: string; body?: unknown }): Promise<{ status: number; text: string; json: Any; type: string }> {
  return new Promise((resolve, reject) => {
    const data = opts.body === undefined ? undefined : Buffer.from(JSON.stringify(opts.body));
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'GET',
        path: opts.path,
        headers: {
          Host: opts.host ?? `127.0.0.1:${port}`,
          ...(opts.host || opts.path.startsWith('/__open-artifacts/') ? {} : { Origin: `http://127.0.0.1:${port}` }),
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
          ...(opts.path.startsWith('/__open-artifacts/') ? { Authorization: `Bearer ${SECRET}` } : {}),
        },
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
          resolve({ status: res.statusCode ?? 0, text, json, type: String(res.headers['content-type'] ?? '') });
        });
      },
    );
    req.on('error', reject);
    req.end(data);
  });
}

describe('frame-host sample routes, in front of the daemon', () => {
  let tmp: string;
  let daemon: Server;
  let server: TypeServer;
  let port: number;
  const pages = new Map<string, string>();
  const sites = new Map<string, FrameSite>();
  const calls: Any[] = [];
  const tools: Any[] = [];
  const limits: Record<string, string>[] = [];
  /** The daemon's request of the call that hangs: closed when frame-host aborts it. */
  let hanging: { closed: Promise<void> } | null = null;
  /** The tool round's continuation, waiting for its results. */
  let afterTools: ((results: Any) => void) | null = null;

  const line = (res: ServerResponse, event: unknown): void => void res.write(`${JSON.stringify(event)}\n`);

  function sampleRoute(req: IncomingMessage, res: ServerResponse, body: Any): void {
    calls.push(body);
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    const script = typeof body.input === 'string' ? body.input : 'text';
    line(res, { t: 'start', sample: 'smp_1' });
    if (script === 'text') {
      line(res, { t: 'wait', for: 'consent' });
      // One event split across two writes, and two in one: frame-host re-frames by line.
      res.write('{"t":"delta","te');
      setTimeout(() => {
        res.write('xt":"Hel"}\n{"t":"delta","text":"lo"}\n');
        res.end(`${JSON.stringify({ t: 'done', text: 'Hello', truncated: false, modelTierApplied: 'default' })}\n{"t":"delta","text":"after the end"}\n`);
      }, 5);
    } else if (script === 'tool') {
      line(res, { t: 'tool', sample: 'smp_1', round: 1, calls: [{ id: 'c1', name: 'getTrack', input: { n: 1 } }] });
      afterTools = (results) => {
        line(res, { t: 'delta', text: `got ${results.results[0].content}` });
        res.end(`${JSON.stringify({ t: 'done', text: `got ${results.results[0].content}`, truncated: false, modelTierApplied: 'quick' })}\n`);
      };
    } else if (script === 'error') {
      line(res, { t: 'delta', text: 'Part' });
      res.end(`${JSON.stringify({ t: 'error', code: 'rate_limited', message: 'Too many calls.', text: 'Part' })}\n`);
    } else if (script === 'broken') {
      line(res, { t: 'delta', text: 'Half' });
      res.end();
    } else if (script === 'hang') {
      line(res, { t: 'delta', text: 'Thinking' });
      hanging = { closed: new Promise((r) => res.on('close', () => r())) };
    } else res.end();
  }

  before(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'open-artifacts-frame-sample-'));
    const typeDir = join(tmp, 'page');
    mkdirSync(typeDir, { recursive: true });
    writeFileSync(join(typeDir, 'artifact-type.json'), JSON.stringify({ name: 'Page', openArtifacts: { style: 'page' } }));
    writeFileSync(join(typeDir, 'SKILL.md'), '---\nname: page\ndescription: test\n---\n');
    const roots: Record<string, string> = {};
    for (const [name, capabilities] of [
      ['plain', { sample: true }],
      ['images', { sample: { images: true } }],
      ['search', { sample: { webSearch: true } }],
      ['none', { db: true }],
    ] as const) {
      const root = join(tmp, name);
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, '.artifact.json'), JSON.stringify({ id: 'x', type: 'page', capabilities }));
      writeFileSync(join(root, 'index.html'), '<!doctype html><title>t</title><p>hi</p>');
      roots[name] = root;
    }

    daemon = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
        const url = new URL(req.url ?? '/', 'http://x');
        if (req.headers.authorization !== 'Bearer type-token') return res.writeHead(401).end('{}');
        if (url.pathname === '/api/open-artifacts.type.sample') return sampleRoute(req, res, body);
        res.setHeader('Content-Type', 'application/json');
        if (url.pathname === '/api/open-artifacts.type.sample.tool') {
          tools.push(body);
          res.end('{"ok":true}');
          afterTools?.(body);
          return;
        }
        if (url.pathname === '/api/open-artifacts.type.sample.limits') {
          limits.push(Object.fromEntries(url.searchParams));
          return res.end(JSON.stringify({ maxPromptBytes: 262144, images: { maxCount: 4, maxInputBytes: 20971520, mediaTypes: ['image/png'] }, webSearch: { maxSearches: 5 }, modelTiers: ['default', 'quick'] }));
        }
        if (url.pathname === '/api/open-artifacts.type.artifact') return res.end(JSON.stringify({ id: url.searchParams.get('id') }));
        if (url.pathname === '/api/open-artifacts.type.presence') return res.end(JSON.stringify({ presence: 'online', canSend: true, canSendSession: true, busy: false }));
        res.end('{}');
      });
    });
    await new Promise<void>((r) => daemon.listen(0, '127.0.0.1', r));
    server = new TypeServer({
      mountSite: async (r, ctx) => {
        const site = await mountFrameSite(r, { ...ctx, typeDir, page: true });
        sites.set(r, site);
        return site;
      },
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
    for (const [name, id] of Object.entries(ARTS)) {
      const r = await http(port, { method: 'POST', path: '/__open-artifacts/open', body: { id, root: roots[name], title: 'Sample page' } });
      assert.equal(r.status, 200, r.text);
      pages.set(id, new URL(r.json.url).pathname);
    }
  });

  after(async () => {
    server.close();
    await new Promise((r) => daemon.close(r));
    rmSync(tmp, { recursive: true, force: true });
  });

  const call = (id: string, body: Record<string, unknown>, onEvent?: Parameters<typeof stream>[3]): Promise<Streamed> =>
    stream(port, `${pages.get(id)}api/frame/sample`, { modelTier: 'default', options: {}, client: CLIENT, ...body }, onEvent);
  const onlyError = (r: Streamed): Any => {
    assert.equal(r.status, 200);
    assert.equal(r.events.length, 1, JSON.stringify(r.events));
    assert.equal(r.events[0].t, 'error');
    return r.events[0];
  };

  it('grants sample with its images config, and serves the page side of it', async () => {
    const session = (await http(port, { path: `${pages.get(ARTS.images)}api/frame/session` })).json;
    assert.ok(session.grants.includes('sample'));
    assert.equal(Object.hasOwn(session.stubs, 'sample'), false);
    assert.deepEqual(session.configs.sample, { images: true });
    assert.deepEqual((await http(port, { path: `${pages.get(ARTS.plain)}api/frame/session` })).json.configs.sample, { images: false });
    assert.deepEqual((await http(port, { path: `${pages.get(ARTS.search)}api/frame/session` })).json.configs.sample, { images: false, webSearch: true });
    const script = await http(port, { path: '/_runtime/open-artifacts-sample.js', host: `${ARTS.plain}.frame.localhost:${port}` });
    assert.equal(script.status, 200);
    assert.match(script.type, /javascript/);
    assert.match(script.text, /__openArtifactsSample/);
    assert.match(script.text, /function parseSampleJson/);
  });

  it('streams a call: the request the daemon gets, and the events relayed line by line, nothing after done', async () => {
    const r = await call(ARTS.plain, { input: 'text', modelTier: 'quick', options: { cache: false, effort: 'low', junk: 1 } });
    assert.equal(r.status, 200);
    assert.match(String(r.headers['content-type']), /^application\/x-ndjson/);
    assert.deepEqual(r.events, [
      { t: 'start', sample: 'smp_1' },
      { t: 'wait', for: 'consent' },
      { t: 'delta', text: 'Hel' },
      { t: 'delta', text: 'lo' },
      { t: 'done', text: 'Hello', truncated: false, modelTierApplied: 'default' },
    ]);
    // Exactly what the daemon is asked: the artifact, the view, the runtime, the images flag, the known options only.
    assert.deepEqual(calls.at(-1), { id: ARTS.plain, view: CLIENT, runtime: 'page', images: false, input: 'text', modelTier: 'quick', options: { cache: false, effort: 'low' } });
  });

  it('hands one round of tool results to the daemon, with the call and its round', async () => {
    const r = await call(ARTS.plain, { input: 'tool' }, (event) => {
      if (event.t !== 'tool') return;
      void http(port, { method: 'POST', path: `${pages.get(ARTS.plain)}api/frame/sample/tool`, body: { sample: event.sample, round: event.round, results: [{ id: 'c1', content: '"track 1"' }] } }).then((out) => {
        assert.deepEqual(out.json, { ok: true });
      });
    });
    assert.deepEqual(r.events.map((e) => e.t), ['start', 'tool', 'delta', 'done']);
    assert.equal(r.events.at(-1).text, 'got "track 1"');
    assert.deepEqual(tools.at(-1), { id: ARTS.plain, sample: 'smp_1', round: 1, results: [{ id: 'c1', content: '"track 1"' }] });
    const bad = await http(port, { method: 'POST', path: `${pages.get(ARTS.plain)}api/frame/sample/tool`, body: { sample: 'smp_1', round: 0, results: [] } });
    assert.equal(bad.json.error.code, 'invalid_request');
    const huge = await http(port, { method: 'POST', path: `${pages.get(ARTS.plain)}api/frame/sample/tool`, body: { sample: 'smp_1', round: 1, results: [{ id: 'c1', content: 'x'.repeat(40_000) }] } });
    assert.equal(huge.json.error.code, 'invalid_request');
  });

  it('relays an error line, and ends a stream that stops without an answer with upstream_error', async () => {
    const failed = await call(ARTS.plain, { input: 'error' });
    assert.deepEqual(failed.events.at(-1), { t: 'error', code: 'rate_limited', message: 'Too many calls.', text: 'Part' });
    const broken = await call(ARTS.plain, { input: 'broken' });
    assert.deepEqual(broken.events.map((e) => e.t), ['start', 'delta', 'error']);
    assert.equal(broken.events.at(-1).code, 'upstream_error');
  });

  it("aborts the daemon's request when the inner shell goes away", async () => {
    hanging = null;
    await call(ARTS.plain, { input: 'hang' }, (event, req) => {
      if (event.t === 'delta') req.destroy();
    });
    for (let i = 0; i < 100 && !hanging; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(hanging, 'the daemon got the call');
    await Promise.race([
      (hanging as { closed: Promise<void> }).closed,
      new Promise((_, reject) => setTimeout(() => reject(new Error('the daemon request stayed open')), 3000)),
    ]);
  });

  it('refuses before the daemon sees it: undeclared, images not declared, a bad call, a stale generation', async () => {
    const before = calls.length;
    assert.equal(onlyError(await call(ARTS.none, { input: 'text' })).code, 'not_declared');
    const image = { mediaType: 'image/png', data: Buffer.from('png').toString('base64') };
    assert.equal(onlyError(await call(ARTS.plain, { input: 'text', options: { images: [image] } })).code, 'images_unavailable');
    assert.equal(onlyError(await call(ARTS.images, { input: 'text', options: { images: [image, image, image, image, image] } })).code, 'image_rejected');
    assert.equal(onlyError(await call(ARTS.images, { input: 'text', options: { images: [{ mediaType: 'image/tiff', data: image.data }] } })).code, 'image_rejected');
    assert.equal(onlyError(await call(ARTS.plain, { input: '   ' })).code, 'invalid_request');
    assert.equal(onlyError(await call(ARTS.plain, { input: 'x'.repeat(262_145) })).code, 'prompt_too_large');
    assert.equal(onlyError(await call(ARTS.plain, { input: 'text', modelTier: 'huge' })).code, 'invalid_request');
    assert.equal(onlyError(await call(ARTS.plain, { input: 'text', options: { tools: [{ name: 'bad name', description: 'd' }] } })).code, 'invalid_request');
    assert.equal(onlyError(await call(ARTS.plain, { input: 'text', client: 'no' })).code, 'invalid_request');
    assert.equal(onlyError(await call(ARTS.plain, { input: 'text', brokerGen: 999 })).code, 'upstream_error');
    assert.equal(calls.length, before, 'the daemon was asked nothing');
    // With images declared, they pass.
    const ok = await call(ARTS.images, { input: 'text', options: { images: [image] } });
    assert.equal(ok.events.at(-1).t, 'done');
    assert.equal(calls.at(-1).images, true);
    assert.deepEqual(calls.at(-1).options.images, [image]);
  });

  it('web search: only for a page that declares it, never with tools, and only `true` travels', async () => {
    const before = calls.length;
    const undeclared = onlyError(await call(ARTS.plain, { input: 'text', options: { webSearch: true } }));
    assert.deepEqual([undeclared.code, undeclared.message], ['web_search_unavailable', "web search isn't available in this view"]);
    const both = onlyError(await call(ARTS.search, { input: 'text', options: { webSearch: true, tools: [{ name: 'look', description: 'd' }] } }));
    assert.deepEqual([both.code, both.message], ['invalid_request', "a call can't have both tools and webSearch, so search in a separate call"]);
    assert.equal(calls.length, before, 'the daemon was asked nothing');
    await call(ARTS.search, { input: 'text', options: { webSearch: true } });
    assert.equal(calls.at(-1).webSearch, true);
    assert.deepEqual(calls.at(-1).options, { webSearch: true });
    await call(ARTS.search, { input: 'text', options: { webSearch: 'yes' } });
    assert.deepEqual(calls.at(-1).options, {});
    const allowed = await http(port, { path: `${pages.get(ARTS.search)}api/frame/sample/limits?client=${CLIENT}` });
    assert.deepEqual(allowed.json.webSearch, { maxSearches: 5 });
    assert.deepEqual(limits.at(-1), { id: ARTS.search, view: CLIENT, webSearch: '1' });
  });

  it('a snapshot visit may read the limits but not call', async () => {
    const site = sites.get([...sites.keys()].find((k) => basename(k) === 'plain')!)!;
    const visit = site.beginSnapshot();
    try {
      const base = new URL(visit.url).pathname;
      const before = calls.length;
      const r = await stream(port, `${base}api/frame/sample`, { input: 'text', modelTier: 'default', options: {}, client: CLIENT });
      assert.equal(onlyError(r).code, 'capability_disabled');
      assert.equal(calls.length, before);
      const got = await http(port, { path: `${base}api/frame/sample/limits?client=${CLIENT}` });
      assert.equal(got.json.maxPromptBytes, 262144);
    } finally {
      visit.end();
    }
  });

  it('limits: the view and the images flag go to the daemon, and images only where they are declared', async () => {
    const plain = await http(port, { path: `${pages.get(ARTS.plain)}api/frame/sample/limits?client=${CLIENT}` });
    assert.deepEqual(plain.json, { maxPromptBytes: 262144, modelTiers: ['default', 'quick'] });
    assert.deepEqual(limits.at(-1), { id: ARTS.plain, view: CLIENT });
    const images = await http(port, { path: `${pages.get(ARTS.images)}api/frame/sample/limits?client=${CLIENT}` });
    assert.equal(images.json.images.maxCount, 4);
    assert.deepEqual(limits.at(-1), { id: ARTS.images, view: CLIENT, images: '1' });
    assert.equal((await http(port, { path: `${pages.get(ARTS.none)}api/frame/sample/limits?client=${CLIENT}` })).json.error.code, 'not_declared');
  });

  it('a capability call to sample is not how it is called', async () => {
    const r = await http(port, { method: 'POST', path: `${pages.get(ARTS.plain)}api/frame/cap`, body: { cap: 'sample', method: 'sample', args: [{}], client: CLIENT } });
    assert.equal(r.json.error.code, 'invalid_request');
  });
});

// ---- the core on an environment of its own -------------------------------------------------------------------------

const SHELL = 'https://inner.sites.example.test';
const PAGE = 'https://page.sites.example.test';
const OWNER: FrameViewer = { id: 'u_owner', name: 'Owner', email: null, avatarUrl: null, color: '#785ee8', level: 'owner', guest: false, canComment: true };
const coreRoots: string[] = [];
after(() => {
  for (const r of coreRoots) rmSync(r, { recursive: true, force: true });
});

function env(capabilities: Record<string, unknown>, sample?: FrameSampleService): FrameEnv {
  return {
    id: 'art_samplecore1',
    title: 'Core',
    log: () => {},
    origins: { shell: SHELL, shellOrigins: [SHELL], content: PAGE, connectSrc: [], frameSrc: PAGE },
    viewer: () => OWNER,
    admit: () => true,
    reader: () => OWNER,
    pageOrigin: () => PAGE,
    people: () => [],
    withholdIdentity: true,
    type: {
      label: 'core type',
      fingerprint: () => 'fp',
      declaration: () => ({ key: 'core', capabilities: capabilities as never, monitoring: {} }),
      manifest: () => ({}),
      indexHtml: () => '<!doctype html><title>t</title>',
      file: () => null,
    },
    client: { file: () => null },
    watch: null,
    restricted: true,
    contentSecurityPolicy: null,
    page: false,
    guard: PLAIN_GUARD,
    debug: () => false,
    daemon: null,
    agentHook: { thread: async () => ({ status: 'delivered' }) as never, request: async () => ({ status: 'delivered' }) as never },
    ...(sample ? { sample } : {}),
  };
}

function core(capabilities: Record<string, unknown>, sample?: FrameSampleService): FrameCore {
  const root = mkdtempSync(join(tmpdir(), 'oa-frame-sample-'));
  coreRoots.push(root);
  return mountFrameCore(root, env(capabilities, sample));
}

function plain(method: string, url: string, body?: unknown): FrameRequest {
  return {
    method,
    url,
    headers: { origin: SHELL, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: async () => Buffer.from(JSON.stringify(body ?? {})),
  };
}

const textOf = (r: FrameReply): string => Buffer.from(replyBytes(r.body) ?? new Uint8Array()).toString('utf8');
const linesOf = (text: string): Any[] => text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
async function drain(answer: FrameReply | FrameSampleStream): Promise<Any[]> {
  if (!('stream' in answer)) return linesOf(textOf(answer));
  let text = '';
  for await (const chunk of answer.stream) text += Buffer.from(chunk).toString('utf8');
  return linesOf(text);
}

/** A service whose stream is these chunks. */
function scripted(chunks: string[], seen: Any[] = []): FrameSampleService {
  return {
    start: async (body) => {
      seen.push(body);
      return (async function* () {
        for (const c of chunks) yield new TextEncoder().encode(c);
      })();
    },
    tool: async () => ({ ok: true }),
    limits: async () => ({ maxPromptBytes: 1, images: { maxCount: 4, maxInputBytes: 1, mediaTypes: [] } }),
  };
}

describe('frame core: sample without and with a service', () => {
  it('without one, a declared sample answers only tools_unavailable, as the stub did', async () => {
    const c = core({ sample: true, db: {} });
    try {
      const session = c.session(OWNER);
      assert.equal(session.grants.includes('sample'), false);
      assert.deepEqual(session.stubs, { sample: 'tools_unavailable' });
      const r = (await c.request(plain('POST', '/api/frame/cap', { cap: 'sample', method: 'sample', args: [{}], client: CLIENT }))) as FrameReply;
      assert.deepEqual(JSON.parse(textOf(r)).error, { code: 'tools_unavailable', message: 'sample is not available on this computer.' });
      const streamed = await drain(await c.sampleStream(plain('POST', '/api/frame/sample', { input: 'hi', client: CLIENT }), new AbortController().signal));
      assert.deepEqual(streamed.map((e) => e.code), ['tools_unavailable']);
      const limits = JSON.parse(textOf((await c.request(plain('GET', `/api/frame/sample/limits?client=${CLIENT}`))) as FrameReply));
      assert.equal(limits.error.code, 'tools_unavailable');
    } finally {
      c.close();
    }
  });

  it('with one: re-frames the stream, drops what is not an event, and ends after the answer', async () => {
    const seen: Any[] = [];
    const c = core({ sample: true }, scripted(['{"t":"start","sample":"s"}\nnot json\n{"t":"nope"}\n{"t":"del', 'ta","text":"a"}\n{"t":"done","text":"a","truncated":false,"modelTierApplied":"default"}', '\n{"t":"delta","text":"late"}\n'], seen));
    try {
      const events = await drain(await c.sampleStream(plain('POST', '/api/frame/sample', { input: 'hi', client: CLIENT }), new AbortController().signal));
      assert.deepEqual(events.map((e) => e.t), ['start', 'delta', 'done']);
      assert.deepEqual(seen[0], { id: 'art_samplecore1', view: CLIENT, runtime: 'page', images: false, input: 'hi', modelTier: 'default', options: {} });
      // Through request() (an adapter that cannot stream), only a refusal or a note that it does not stream.
      const viaRequest = linesOf(textOf((await c.request(plain('POST', '/api/frame/sample', { input: 'hi', client: CLIENT }))) as FrameReply));
      assert.deepEqual(viaRequest.map((e) => e.code), ['upstream_error']);
      // Limits never carry images the page does not declare.
      const limits = JSON.parse(textOf((await c.request(plain('GET', `/api/frame/sample/limits?client=${CLIENT}`))) as FrameReply));
      assert.deepEqual(limits, { maxPromptBytes: 1 });
    } finally {
      c.close();
    }
  });

  it('with one: a call that cannot start, and a stream that ends early, are upstream_error lines', async () => {
    const failing: FrameSampleService = { ...scripted([]), start: async () => { throw new Error('daemon down'); } };
    const c = core({ sample: true }, failing);
    const d = core({ sample: true }, scripted(['{"t":"start","sample":"s"}\n']));
    try {
      const a = await drain(await c.sampleStream(plain('POST', '/api/frame/sample', { input: 'hi', client: CLIENT }), new AbortController().signal));
      assert.equal(a.length, 1);
      assert.equal(a[0].code, 'upstream_error');
      assert.match(a[0].message, /daemon down/);
      const b = await drain(await d.sampleStream(plain('POST', '/api/frame/sample', { input: 'hi', client: CLIENT }), new AbortController().signal));
      assert.deepEqual(b.map((e) => e.t), ['start', 'error']);
    } finally {
      c.close();
      d.close();
    }
  });

  it('checks the inner shell origin and the method first', async () => {
    const c = core({ sample: true }, scripted([]));
    try {
      const evil = await c.sampleStream({ ...plain('POST', '/api/frame/sample', { input: 'hi' }), headers: { origin: 'https://evil.example', 'content-type': 'application/json' } }, new AbortController().signal);
      assert.equal((evil as FrameReply).status, 403);
      const get = await c.sampleStream(plain('GET', '/api/frame/sample'), new AbortController().signal);
      assert.equal((get as FrameReply).status, 405);
    } finally {
      c.close();
    }
  });
});

// ---- the page side, in a vm ----------------------------------------------------------------------------------------

const CLIENT_DIR = join(import.meta.dirname, '..', 'src', 'frame', 'client');
const RUNTIME_SRC = clientScriptFromSource(join(CLIENT_DIR, 'runtime.ts'));
const SAMPLE_SCRIPT = clientScriptFromSource(join(CLIENT_DIR, 'sample.ts'));
const PAGE_SHELL = 'http://127.0.0.1:1';

interface Page {
  /** Everything the page posted to its shell. */
  sent: Any[];
  warns: string[];
  errors: string[];
  /** How many times the sample script was fetched. */
  loads: () => number;
  /** A message from the shell. */
  shell(data: Record<string, unknown>): void;
  /** Runs page code (the page's own realm: its objects are plain there). */
  run(code: string): Any;
  /** The `sample` envelopes posted, by method. */
  posted(method: string): Any[];
  pagehide(): void;
}

/** Every page a test made: closed after it, so no call it left running keeps its timers. */
const openPages: Page[] = [];

/** The frame runtime in a vm with `sample` granted; its sample script runs when the runtime adds its tag. */
function page(opts: { images?: boolean; webSearch?: boolean; framed?: boolean; broken?: () => boolean; gate?: Promise<void>; grants?: string[] } = {}): Page {
  const sent: Any[] = [];
  const warns: string[] = [];
  const errors: string[] = [];
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const parent = { postMessage: (message: unknown) => void sent.push(message) };
  let loads = 0;
  let ctx: vm.Context;
  const el = (tag: string): Record<string, Any> => {
    const on: Record<string, (() => void)[]> = {};
    return {
      tag,
      style: {},
      src: '',
      setAttribute: () => undefined,
      remove: () => undefined,
      addEventListener: (name: string, fn: () => void) => void (on[name] ??= []).push(fn),
      fire: (name: string) => on[name]?.forEach((fn) => fn()),
      appendChild(child: Record<string, Any>) {
        if (child.tag !== 'script' || child.src !== '/_runtime/open-artifacts-sample.js') return;
        loads++;
        void (opts.gate ?? Promise.resolve()).then(() => setImmediate(() => {
          if (opts.broken?.()) return child.fire('error');
          vm.runInContext(SAMPLE_SCRIPT, ctx);
          child.fire('load');
        }));
      },
    };
  };
  const text = (args: unknown[]): string => args.map((a) => (a instanceof Error || (a && typeof a === 'object' && 'message' in a) ? (a as Error).message : String(a))).join(' ');
  const win: Record<string, unknown> = {
    __OPEN_ARTIFACTS_FRAME: { shellOrigin: PAGE_SHELL, id: 'art_x', grants: opts.grants ?? ['sample'], stubs: [], contract: '0.2.92' },
    location: { pathname: '/_f/abc/' },
    document: { readyState: 'complete', addEventListener: () => undefined, removeEventListener: () => undefined, createElement: el, head: el('head'), documentElement: el('html'), body: el('body'), querySelectorAll: () => [] },
    addEventListener: (name: string, fn: (event: unknown) => void) => void (listeners.get(name) ?? listeners.set(name, []).get(name)!).push(fn),
    removeEventListener: () => undefined,
    navigator: {},
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    queueMicrotask,
    URL,
    Blob,
    AbortController,
    AbortSignal,
    btoa,
    MessageChannel,
    structuredClone,
    // Looked up at each call, so mocked timers reach the page too.
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
    console: { log: () => undefined, info: () => undefined, debug: () => undefined, warn: (...a: unknown[]) => warns.push(text(a)), error: (...a: unknown[]) => errors.push(text(a)) },
    requestAnimationFrame: () => undefined,
  };
  win.window = win;
  win.self = win;
  win.parent = opts.framed === false ? win : parent;
  ctx = vm.createContext(win);
  vm.runInContext(RUNTIME_SRC, ctx);
  const p: Page = {
    sent,
    warns,
    errors,
    loads: () => loads,
    shell: (data) => listeners.get('message')?.forEach((fn) => fn({ data, origin: PAGE_SHELL, source: parent })),
    run: (code) => vm.runInContext(code, ctx),
    // Plain copies: the page's arrays are of its own realm.
    posted: (method) => JSON.parse(JSON.stringify(sent.filter((m) => m && m.__frame_cap === true && m.cap === 'sample' && m.method === method))),
    pagehide: () => listeners.get('pagehide')?.forEach((fn) => fn({ persisted: false })),
  };
  openPages.push(p);
  p.shell({ __frame_init: { capabilities: { sample: { config: { images: opts.images === true, ...(opts.webSearch ? { webSearch: true } : {}) } } }, brokerGen: 1, client: 'c1', capBudgets: { sample: { sample: 330_000 } } } });
  return p;
}

/** A few turns of the event loop: the script loads, a call leaves, results go back. */
async function turns(n = 4): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
}

/** How a page promise settles, as plain data. */
async function outcome(promise: Promise<unknown>): Promise<{ ok: true; value: Any } | { ok: false; error: Any }> {
  try {
    return { ok: true, value: JSON.parse(JSON.stringify(await promise) ?? 'null') };
  } catch (error) {
    return { ok: false, error: JSON.parse(JSON.stringify(error)) };
  }
}

/** Starts a call (page code returning its promise), and waits until it has left. */
async function started(p: Page, code: string): Promise<{ result: Promise<{ ok: true; value: Any } | { ok: false; error: Any }>; id: string; args: Any[] }> {
  const before = p.posted('sample').length;
  const result = outcome(p.run(code));
  await turns();
  const calls = p.posted('sample');
  assert.equal(calls.length, before + 1, 'the call left');
  const last = calls.at(-1);
  return { result, id: last.id, args: JSON.parse(JSON.stringify(last.args)) };
}

const answer = (p: Page, id: string, result: unknown): void => p.shell({ __frame_cap_r: true, id, result });
const streamText = (p: Page, id: string, text: string): void => p.shell({ __frame_cap_p: true, id, p: { type: 'text', text } });

describe('the page side of sample', () => {
  afterEach(() => {
    for (const p of openPages.splice(0)) p.pagehide();
  });

  it('use("sample") is openArtifacts.sample: a frozen function with json and limits, its script fetched once', async () => {
    const p = page();
    assert.equal(p.run('typeof openArtifacts.sample'), 'function');
    assert.equal(p.loads(), 0, 'nothing is fetched before the page asks');
    const same = await p.run('openArtifacts.use("sample").then((s) => s === openArtifacts.sample && typeof s.json === "function" && typeof s.limits === "function" && Object.isFrozen(s))');
    assert.equal(same, true);
    assert.equal(p.loads(), 1);
    const a = await started(p, 'openArtifacts.sample("one")');
    const b = await started(p, 'openArtifacts.sample.json("two")');
    assert.equal(p.loads(), 1);
    assert.notEqual(a.id, b.id);
    assert.match(a.id, /^a[0-9a-z]+\.\d+$/);
    assert.deepEqual(a.args, ['one', 'default', { cache: { gcTime: 300_000 } }]);
    assert.deepEqual(b.args, ['two', 'default', { cache: { gcTime: 300_000 }, format: 'json' }]);
    assert.equal(p.posted('sample')[0].brokerGen, 1);
  });

  it('a script that does not load fails the call with upstream_error, and the next call fetches it again', async () => {
    let broken = true;
    const p = page({ broken: () => broken });
    const first = await outcome(p.run('openArtifacts.sample("hi")'));
    assert.equal(first.ok, false);
    assert.equal((first as Any).error.code, 'upstream_error');
    broken = false;
    await started(p, 'openArtifacts.sample("hi")');
    assert.equal(p.loads(), 2);
  });

  it('refuses a call that is wrong before anything leaves the page, with a plain {code, message}', async () => {
    const p = page();
    await p.run('openArtifacts.use("sample")');
    const cases: [string, string][] = [
      ['openArtifacts.sample("hi", new Map())', 'invalid_request'],
      ['openArtifacts.sample("hi", [])', 'invalid_request'],
      ['openArtifacts.sample("hi", {signal: {}})', 'invalid_request'],
      ['openArtifacts.sample("hi", {onText: 1})', 'invalid_request'],
      ['openArtifacts.sample("hi", {modelTier: "huge"})', 'invalid_request'],
      ['openArtifacts.sample("")', 'invalid_request'],
      ['openArtifacts.sample("   ")', 'invalid_request'],
      ['openArtifacts.sample(42)', 'invalid_request'],
      ['openArtifacts.sample("x".repeat(262145))', 'prompt_too_large'],
      ['openArtifacts.sample("hi", {tools: [{name: "t", description: "d"}]})', 'invalid_request'],
      ['openArtifacts.sample("hi", {tools: [{name: "bad name", description: "d", execute() {}}]})', 'invalid_request'],
      ['openArtifacts.sample("hi", {tools: [{name: "t", description: "d", execute() {}}], cache: true})', 'invalid_request'],
      ['openArtifacts.sample("hi", {cache: "yes"})', 'invalid_request'],
      ['openArtifacts.sample("hi", {images: "not a file"})', 'invalid_request'],
      ['openArtifacts.sample("hi", {images: [new Blob(["x"], {type: "image/png"})]})', 'images_unavailable'],
    ];
    for (const [code, expected] of cases) {
      const got = await outcome(p.run(code));
      assert.equal(got.ok, false, code);
      assert.equal((got as Any).error.code, expected, code);
      assert.equal(typeof (got as Any).error.message, 'string', code);
    }
    const controller = await outcome(p.run('openArtifacts.sample("hi", {signal: new AbortController()})'));
    assert.match((controller as Any).error.message, /controller\.signal/);
    assert.equal(p.posted('sample').length, 0, 'nothing left the page');
    // The shape: a plain object of the page's realm, not an Error.
    assert.equal(await p.run('openArtifacts.sample("").catch((e) => Object.getPrototypeOf(e) === Object.prototype && !(e instanceof Error) && Object.keys(e).join())'), 'code,message');
  });

  it('a page that declares images: too many, the wrong type, and how they travel', async () => {
    const p = page({ images: true });
    await p.run('openArtifacts.use("sample")');
    const many = await outcome(p.run('openArtifacts.sample("hi", {images: Array.from({length: 5}, () => new Blob(["x"], {type: "image/png"}))})'));
    assert.equal((many as Any).error.code, 'image_rejected');
    assert.deepEqual(p.posted('imagesRefused').map((m) => m.args), [[5]]);
    const typed = await outcome(p.run('openArtifacts.sample("hi", {images: new Blob(["x"], {type: "text/plain"})})'));
    assert.equal((typed as Any).error.code, 'image_rejected');
    const ok = await started(p, 'openArtifacts.sample("hi", {images: [new Blob(["png"], {type: "image/png"})]})');
    assert.deepEqual(ok.args[2].images, [{ mediaType: 'image/png', data: Buffer.from('png').toString('base64') }]);
  });

  it('notes what it ignores, once, and sends only the options that apply', async () => {
    const p = page();
    await p.run('openArtifacts.use("sample")');
    const a = await started(p, 'openArtifacts.sample("hi", {junk: 1, effort: "max", fast: true, model: "  m-1 "})');
    assert.deepEqual(a.args[2], { cache: { gcTime: 300_000 }, model: 'm-1' });
    await started(p, 'openArtifacts.sample("hi", {junk: 2})');
    assert.equal(p.warns.filter((w) => /options\.junk is not an option/.test(w)).length, 1);
    assert.ok(p.warns.some((w) => /options\.effort/.test(w)));
    assert.ok(p.warns.some((w) => /options\.fast/.test(w)));
    const b = await started(p, 'openArtifacts.sample("hi", {modelTier: "inherit", model: "m-1", effort: "low", fast: false, cache: false})');
    assert.deepEqual(b.args.slice(1), ['inherit', { cache: false, effort: 'low', fast: false }]);
    assert.ok(p.warns.some((w) => /options\.model is ignored/.test(w)));
  });

  it('leaves on a microtask: aborting in the same block sends nothing, and a reused aborted signal is noted', async () => {
    const p = page();
    await p.run('openArtifacts.use("sample")');
    const sync = await outcome(p.run('(() => { const c = new AbortController(); const call = openArtifacts.sample("hi", {signal: c.signal}); c.abort(); return call; })()'));
    assert.equal((sync as Any).error.code, 'cancelled');
    assert.equal(p.posted('sample').length, 0);
    assert.equal(p.posted('cancelCall').length, 0);
    p.run('globalThis.later = openArtifacts.sample("hi"); later.catch(() => {});');
    assert.equal(p.posted('sample').length, 0, 'not in the same synchronous block');
    await turns(1);
    assert.equal(p.posted('sample').length, 1);
    const reused = await outcome(p.run('(() => { const c = new AbortController(); c.abort(); return openArtifacts.sample("hi", {signal: c.signal}); })()'));
    assert.equal((reused as Any).error.code, 'cancelled');
    assert.ok(p.warns.some((w) => /new AbortController for each call/.test(w)));
  });

  it('onText: the whole text and what was added, never blank, never after the end, and its errors are the page’s', async () => {
    const p = page();
    await p.run('openArtifacts.use("sample")');
    p.run('globalThis.updates = []; globalThis.thrown = 0;');
    const call = await started(
      p,
      'openArtifacts.sample("hi", {onText(u) { updates.push({text: u.text, delta: u.delta}); if (updates.length === 1) throw new Error("page bug"); if (updates.length === 2) return Promise.reject(new Error("async bug")); }})',
    );
    streamText(p, call.id, '  ');
    streamText(p, call.id, '');
    streamText(p, call.id, 'Hi');
    streamText(p, call.id, ' there');
    answer(p, call.id, { text: '  Hi there, friend', truncated: false, modelTierApplied: 'nope', modelApplied: 'm-2' });
    streamText(p, call.id, 'late');
    const got = await call.result;
    await turns(1);
    assert.deepEqual(got, { ok: true, value: { text: '  Hi there, friend', truncated: false, modelTierApplied: 'default', modelApplied: 'm-2' } });
    assert.deepEqual(JSON.parse(JSON.stringify(p.run('updates'))), [
      { text: '  Hi', delta: '  Hi' },
      { text: '  Hi there', delta: ' there' },
      { text: '  Hi there, friend', delta: ', friend' },
    ]);
    assert.ok(p.errors.some((e) => /onText threw/.test(e)));
    assert.ok(p.errors.some((e) => /onText rejected/.test(e)));
  });

  it('ends: an error with what streamed, an unknown code, refused, a blank answer, one that does not continue', async () => {
    const p = page();
    await p.run('openArtifacts.use("sample")');
    let c = await started(p, 'openArtifacts.sample("hi")');
    streamText(p, c.id, 'Part');
    p.shell({ __frame_cap_r: true, id: c.id, error: { code: 'rate_limited', message: 'Slow down.' } });
    assert.deepEqual(await c.result, { ok: false, error: { code: 'rate_limited', message: 'Slow down.', text: 'Part' } });
    c = await started(p, 'openArtifacts.sample("hi")');
    p.shell({ __frame_cap_r: true, id: c.id, error: { code: 'weird', message: 'x' } });
    assert.equal(((await c.result) as Any).error.code, 'upstream_error');
    c = await started(p, 'openArtifacts.sample("hi")');
    streamText(p, c.id, 'I will');
    p.shell({ __frame_cap_r: true, id: c.id, error: { code: 'refused', message: 'No.', text: 'I will' } });
    assert.deepEqual(await c.result, { ok: false, error: { code: 'refused', message: 'No.' } });
    c = await started(p, 'openArtifacts.sample("hi")');
    answer(p, c.id, { text: '  ', truncated: false });
    assert.equal(((await c.result) as Any).error.code, 'empty_completion');
    c = await started(p, 'openArtifacts.sample("hi")');
    streamText(p, c.id, 'Hello');
    answer(p, c.id, { text: 'Goodbye', truncated: false });
    assert.deepEqual(await c.result, { ok: false, error: { code: 'upstream_error', message: 'The answer does not continue what had streamed.', text: 'Hello' } });
  });

  it('webSearch: sent as true where the page may search, else noted once and left out', async () => {
    const may = page({ webSearch: true });
    await may.run('openArtifacts.use("sample")');
    assert.equal((await started(may, 'openArtifacts.sample("a", {webSearch: true})')).args[2].webSearch, true);
    for (const value of ['false', 'undefined', 'null', '0']) {
      assert.equal('webSearch' in (await started(may, `openArtifacts.sample("b", {webSearch: ${value}})`)).args[2], false, value);
    }
    assert.deepEqual(may.warns, []);
    for (let i = 0; i < 2; i++) assert.equal('webSearch' in (await started(may, 'openArtifacts.sample("c", {webSearch: "yes"})')).args[2], false);
    assert.equal(may.warns.length, 1);
    assert.match(may.warns[0]!, /option "webSearch" ignored: use true or false$/);
    const sent = may.posted('sample').length;
    const both = outcome(may.run('openArtifacts.sample("d", {webSearch: true, tools: [{name: "t", description: "d", execute() {}}]})'));
    await turns();
    assert.equal(may.posted('sample').length, sent, 'refused in the page');
    assert.deepEqual(await both, { ok: false, error: { code: 'invalid_request', message: "a call can't have both tools and webSearch, so search in a separate call" } });

    const not = page();
    await not.run('openArtifacts.use("sample")');
    for (const value of ['true', '"yes"']) {
      const c = await started(not, `openArtifacts.sample("e", {webSearch: ${value}})`);
      assert.equal('webSearch' in c.args[2], false);
      answer(not, c.id, { text: 'From memory.', truncated: false, modelTierApplied: 'default' });
      assert.deepEqual(await c.result, { ok: true, value: { text: 'From memory.', truncated: false, modelTierApplied: 'default' } });
    }
    assert.equal(not.warns.length, 1);
    assert.match(not.warns[0]!, /option "webSearch" ignored: not available in this view$/);
  });

  it('webSearch: sources a page may link; none from a source that cannot search, with the note', async () => {
    const p = page({ webSearch: true });
    await p.run('openArtifacts.use("sample")');
    let c = await started(p, 'openArtifacts.sample("a", {webSearch: true})');
    const good = { url: 'https://a.example/', title: 'A' };
    answer(p, c.id, { text: 'Yes.', truncated: false, modelTierApplied: 'default', sources: [{ ...good, extra: 1 }, { url: 'javascript:alert(1)', title: 'B' }, { url: 'https://b.example/' }, null, 'x'] });
    assert.deepEqual(((await c.result) as Any).value.sources, [good]);
    c = await started(p, 'openArtifacts.sample("b", {webSearch: true})');
    answer(p, c.id, { text: 'Yes.', truncated: false, sources: [] });
    assert.deepEqual(((await c.result) as Any).value.sources, []);
    assert.deepEqual(p.warns, []);
    c = await started(p, 'openArtifacts.sample("c", {webSearch: true})');
    answer(p, c.id, { text: 'From memory.', truncated: false });
    assert.equal('sources' in ((await c.result) as Any).value, false);
    assert.match(p.warns[0]!, /option "webSearch" ignored: not available in this view$/);
    c = await started(p, 'openArtifacts.sample("d")');
    answer(p, c.id, { text: 'Plain.', truncated: false, sources: [good] });
    assert.equal('sources' in ((await c.result) as Any).value, false, 'only a call that searches has sources');
  });

  it('webSearch: json is the value alone, read after the last search', async () => {
    const p = page({ webSearch: true });
    await p.run('openArtifacts.use("sample")');
    const c = await started(p, 'openArtifacts.sample.json("a", {webSearch: true})');
    const text = 'Looking for {"draft": true}\n\n{"final": 2}';
    answer(p, c.id, { text, truncated: false, sources: [], jsonFrom: text.indexOf('{"final') });
    assert.deepEqual(await c.result, { ok: true, value: { final: 2 } });
  });

  it('json: a fenced value, a cut-short reply, no value, and only the last round after tools', async () => {
    const p = page();
    await p.run('openArtifacts.use("sample")');
    let c = await started(p, 'openArtifacts.sample.json("hi")');
    answer(p, c.id, { text: 'Here:\n```json\n{"a": 1}\n```', truncated: false });
    assert.deepEqual(await c.result, { ok: true, value: { a: 1 } });
    c = await started(p, 'openArtifacts.sample.json("hi")');
    answer(p, c.id, { text: '{"a": ', truncated: true });
    assert.deepEqual(await c.result, { ok: false, error: { code: 'invalid_json', message: 'The reply was cut short before its JSON was complete.', text: '{"a": ' } });
    c = await started(p, 'openArtifacts.sample.json("hi")');
    answer(p, c.id, { text: 'no value here', truncated: false });
    assert.equal(((await c.result) as Any).error.code, 'invalid_json');
    c = await started(p, 'openArtifacts.sample.json("hi", {tools: [{name: "look", description: "d", execute: () => "seen"}]})');
    streamText(p, c.id, 'Checking {"draft": true}');
    p.shell({ __frame_cap_p: true, id: c.id, p: { type: 'tool_use', calls: [{ id: 'u1', name: 'look', input: {} }] } });
    await turns();
    streamText(p, c.id, '{"final": 2}');
    answer(p, c.id, { text: 'Checking {"draft": true}{"final": 2}', truncated: false });
    assert.deepEqual(await c.result, { ok: true, value: { final: 2 } });
  });

  it('tools: run at once, each result encoded, a throw or an unknown tool an Error: result, then the answer', async () => {
    const p = page();
    await p.run('openArtifacts.use("sample")');
    p.run('globalThis.running = 0; globalThis.most = 0; globalThis.release = null; globalThis.gate = new Promise((r) => { release = r; });');
    const c = await started(
      p,
      `openArtifacts.sample("hi", {tools: [
        {name: "slow", description: "d", inputSchema: {type: "object"}, async execute(input) { running++; most = Math.max(most, running); await gate; running--; return {got: input.n}; }},
        {name: "also", description: "d", async execute() { running++; most = Math.max(most, running); await gate; running--; return "plain"; }},
        {name: "boom", description: "d", execute() { throw new Error("it broke"); }},
        {name: "none", description: "d", execute() {}},
        {name: "huge", description: "d", execute: () => "x".repeat(40000)},
      ]})`,
    );
    assert.deepEqual(c.args[2], {
      tools: [
        { name: 'slow', description: 'd', inputSchema: { type: 'object' } },
        { name: 'also', description: 'd' },
        { name: 'boom', description: 'd' },
        { name: 'none', description: 'd' },
        { name: 'huge', description: 'd' },
      ],
      cache: false,
    });
    p.shell({
      __frame_cap_p: true,
      id: c.id,
      p: { type: 'tool_use', calls: [{ id: 't1', name: 'slow', input: { n: 3 } }, { id: 't2', name: 'also', input: {} }, { id: 't3', name: 'boom', input: {} }, { id: 't4', name: 'none', input: {} }, { id: 't5', name: 'huge', input: {} }, { id: 't6', name: 'ghost', input: {} }] },
    });
    await turns();
    assert.equal(p.run('most'), 2, 'both slow tools run at once');
    assert.equal(p.posted('toolResults').length, 0, 'the results go back together');
    p.run('release()');
    await turns();
    const [sent] = p.posted('toolResults');
    const [callId, results] = JSON.parse(JSON.stringify(sent.args));
    assert.equal(callId, c.id);
    assert.deepEqual(results.slice(0, 4), [
      { id: 't1', content: '{"got":3}' },
      { id: 't2', content: 'plain' },
      { id: 't3', content: 'Error: it broke', isError: true },
      { id: 't4', content: '(no return value)' },
    ]);
    assert.equal(results[4].isError, true);
    assert.match(results[4].content, /^Error: result too large/);
    assert.equal(results[5].isError, true);
    assert.match(results[5].content, /^Error: no tool named "ghost"; this call offers: slow, also, boom, none, huge\./);
    streamText(p, c.id, 'Done.');
    answer(p, c.id, { text: 'Done.', truncated: false, modelTierApplied: 'default' });
    assert.equal(((await c.result) as Any).value.text, 'Done.');
  });

  it('cancel: the signal ends the call with what streamed, tells the shell, and aborts the tools under way', async () => {
    const p = page();
    await p.run('openArtifacts.use("sample")');
    p.run('globalThis.ctl = new AbortController(); globalThis.toolSignal = null;');
    const c = await started(p, 'openArtifacts.sample("hi", {signal: ctl.signal, tools: [{name: "wait", description: "d", execute: (_, ctx) => { toolSignal = ctx.signal; return new Promise(() => {}); }}]})');
    streamText(p, c.id, 'So far');
    p.shell({ __frame_cap_p: true, id: c.id, p: { type: 'tool_use', calls: [{ id: 'w1', name: 'wait', input: {} }] } });
    await turns(1);
    assert.equal(p.run('toolSignal.aborted'), false);
    p.run('ctl.abort()');
    assert.deepEqual(await c.result, { ok: false, error: { code: 'cancelled', message: 'The call was cancelled.', text: 'So far' } });
    assert.equal(p.run('toolSignal.aborted'), true);
    assert.deepEqual(p.posted('cancelCall').map((m) => m.args), [[c.id]]);
    answer(p, c.id, { text: 'So far, and more', truncated: false });
    await turns(1);
    assert.equal(p.posted('toolResults').length, 0);
  });

  it('a rewire ends the calls under way with upstream_error, the page closing with cancelled', async () => {
    const p = page();
    await p.run('openArtifacts.use("sample")');
    const a = await started(p, 'openArtifacts.sample("hi")');
    p.shell({ __frame_cap_rewired: true, brokerGen: 2 });
    const rewired = (await a.result) as Any;
    assert.equal(rewired.error.code, 'upstream_error');
    assert.match(rewired.error.message, /artifact was updated/);
    const b = await started(p, 'openArtifacts.sample("hi")');
    assert.equal(p.posted('sample').at(-1).brokerGen, 2);
    p.pagehide();
    assert.deepEqual(await b.result, { ok: false, error: { code: 'cancelled', message: 'The page was closed.' } });
    assert.deepEqual(p.posted('cancelCall').map((m) => m.args[0]), [a.id, b.id]);
  });

  it('limits: asked of the shell, images only where declared, an error as its code', async () => {
    for (const images of [false, true]) {
      const p = page({ images, webSearch: images });
      const got = outcome(p.run('openArtifacts.sample.limits()'));
      await turns();
      const [asked] = p.posted('limits');
      assert.deepEqual(JSON.parse(JSON.stringify(asked.args)), []);
      p.shell({ __frame_cap_r: true, id: asked.id, result: { maxPromptBytes: 262144, images: { maxCount: 4 }, webSearch: { maxSearches: 5 }, modelTiers: ['default'] } });
      const value = ((await got) as Any).value;
      assert.equal(value.maxPromptBytes, 262144);
      assert.equal('images' in value, images);
      assert.deepEqual(value.webSearch, images ? { maxSearches: 5 } : undefined);
    }
    const p = page();
    const failed = outcome(p.run('openArtifacts.sample.limits()'));
    await turns();
    p.shell({ __frame_cap_r: true, id: p.posted('limits')[0].id, error: { code: 'not_declared', message: 'No.' } });
    assert.deepEqual(await failed, { ok: false, error: { code: 'not_declared', message: 'No.' } });
  });

  it('a page outside its frame shell is refused', async () => {
    const p = page({ framed: false });
    const got = await outcome(p.run('openArtifacts.sample("hi")'));
    assert.equal((got as Any).error.code, 'capability_disabled');
  });

  it('timers: a silent shell ends the call (later once it acked), and a tool gets 150 s', async () => {
    const p = page();
    await p.run('openArtifacts.use("sample")');
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      // The budget (330 s) and its margin.
      let c = await started(p, 'openArtifacts.sample("hi")');
      mock.timers.tick(331_000);
      streamText(p, c.id, 'alive');
      mock.timers.tick(331_000);
      await turns(1);
      assert.equal(p.posted('cancelCall').length, 0, 'progress starts the wait again');
      mock.timers.tick(2_000);
      assert.deepEqual(await c.result, { ok: false, error: { code: 'upstream_error', message: 'sample did not answer in time.', text: 'alive' } });
      assert.equal(p.posted('cancelCall').at(-1).args[0], c.id);

      c = await started(p, 'openArtifacts.sample("hi")');
      p.shell({ __frame_cap_ack: true, id: c.id });
      mock.timers.tick(600_000);
      await turns(1);
      assert.equal(p.posted('cancelCall').length, 1, 'an acked call waits longer');
      mock.timers.tick(300_000);
      assert.equal(((await c.result) as Any).error.code, 'upstream_error');

      p.run('globalThis.toolSignal = null;');
      c = await started(p, 'openArtifacts.sample("hi", {tools: [{name: "stuck", description: "d", execute: (_, ctx) => { toolSignal = ctx.signal; return new Promise(() => {}); }}]})');
      p.shell({ __frame_cap_p: true, id: c.id, p: { type: 'tool_use', calls: [{ id: 's1', name: 'stuck', input: {} }] } });
      await turns(1);
      // While the tool runs the shell's wait is stopped: past the budget, the call still runs.
      mock.timers.tick(149_999);
      await turns(1);
      assert.equal(p.posted('toolResults').length, 0);
      mock.timers.tick(1);
      await turns();
      assert.equal(p.run('toolSignal.aborted'), true);
      const [, results] = JSON.parse(JSON.stringify(p.posted('toolResults')[0].args));
      assert.deepEqual(results, [{ id: 's1', content: 'Error: stuck did not finish within 150 s.', isError: true }]);
      answer(p, c.id, { text: 'ok', truncated: false });
      assert.equal(((await c.result) as Any).value.text, 'ok');
    } finally {
      mock.timers.reset();
    }
  });
  it('while its script loads, at most as many calls wait as the shell would hold; more are queue_overflow at once', async () => {
    let open!: () => void;
    const p = page({ gate: new Promise<void>((r) => (open = r)) });
    const held = SAMPLE_MAX_QUEUED_BEFORE_START;
    assert.equal(held, SAMPLE_MAX_RUNNING + SAMPLE_MAX_WAITING, 'the contract: as many as the shell would hold');
    assert.equal(held, 6);
    const early = Array.from({ length: held }, (_, i) => outcome(p.run(`openArtifacts.sample("early ${i}")`)));
    const over = await outcome(p.run('openArtifacts.sample.json("one too many")'));
    assert.equal(over.ok, false);
    assert.equal((over as Any).error.code, 'queue_overflow');
    assert.equal(p.posted('sample').length, 0, 'nothing left while the script loads');
    assert.equal(p.loads(), 1);
    open();
    await turns(6);
    const calls = p.posted('sample');
    assert.equal(calls.length, held, 'the waiting calls leave once it loads');
    for (const c of calls) answer(p, c.id, { text: 'ok', truncated: false });
    for (const r of await Promise.all(early)) assert.equal(r.ok, true);
    await started(p, 'openArtifacts.sample("after")');
  });

  it('permissions: sample state and request are asked of the shell, manage opens its panel; others answer here', async () => {
    const p = page({ grants: ['sample', 'permissions'] });
    const state = outcome(p.run('openArtifacts.permissions.state("sample")'));
    await turns();
    const [asked] = p.posted('state');
    assert.ok(asked, 'state went to the shell');
    p.shell({ __frame_cap_r: true, id: asked.id, result: 'denied' });
    assert.deepEqual(await state, { ok: true, value: 'denied' });

    const requested = outcome(p.run('openArtifacts.permissions.request("sample")'));
    await turns();
    const [req] = p.posted('request');
    assert.ok(req, 'request went to the shell');
    p.shell({ __frame_cap_r: true, id: req.id, result: 'granted' });
    assert.deepEqual(await requested, { ok: true, value: { sample: 'granted' } });

    const odd = outcome(p.run('openArtifacts.permissions.state("sample")'));
    await turns();
    p.shell({ __frame_cap_r: true, id: p.posted('state')[1].id, result: 'maybe' });
    assert.deepEqual(await odd, { ok: true, value: 'prompt' }, 'an answer it does not know is prompt');

    const failed = outcome(p.run('openArtifacts.permissions.state("sample")'));
    await turns();
    p.shell({ __frame_cap_r: true, id: p.posted('state')[2].id, error: { code: 'unavailable', message: 'No shell.' } });
    assert.deepEqual(await failed, { ok: true, value: 'unavailable' });

    const all = outcome(p.run('openArtifacts.permissions.request()'));
    await turns();
    assert.equal(p.posted('request').length, 1, 'a bare request() asks nothing');
    p.shell({ __frame_cap_r: true, id: p.posted('state')[3].id, result: 'prompt' });
    assert.deepEqual(await all, { ok: true, value: { sample: 'prompt', permissions: 'granted' } });

    const managed = outcome(p.run('openArtifacts.permissions.manage()'));
    await turns();
    const [m] = p.posted('manage');
    assert.ok(m, 'manage went to the shell');
    p.shell({ __frame_cap_r: true, id: m.id, result: null });
    assert.deepEqual(await managed, { ok: true, value: null });
  });
});
