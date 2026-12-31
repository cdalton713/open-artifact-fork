/**
 * `media` on frame-host's side and the page's: the core grants it only where the daemon's media gateway is and only to
 * the owner; its routes (`/api/frame/media`, `…/limits`, `…/provenance`) check the call before the daemon sees it (a
 * path instead of an upload, a stale generation, a snapshot) and relay the daemon's NDJSON line by line, ending with
 * one answer. Then the page side, in a vm: `use("media")`, the request it posts (its kind added), progress handed to
 * `onProgress`, a signal that cancels, and failures that reject as an `Error` with a media code.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, describe, it } from 'node:test';
import vm from 'node:vm';
import { FrameCore, mountFrameCore, replyBytes } from '../src/frame/core.ts';
import type { FrameEnv, FrameMediaService, FrameReply, FrameRequest, FrameSampleStream, FrameViewer } from '../src/frame/env.ts';
import { PLAIN_GUARD } from '../src/frame/files.ts';
import { checkMediaBody, relayMedia } from '../src/frame/media-relay.ts';
import { clientScriptFromSource } from '../src/frame/local.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const CLIENT = 'testclient01';
const SHELL = 'https://inner.media.example.test';
const PAGE = 'https://page.media.example.test';
const OWNER: FrameViewer = { id: 'u_owner', name: 'Owner', email: null, avatarUrl: null, color: '#785ee8', level: 'owner', guest: false, canComment: true };
const GUEST: FrameViewer = { ...OWNER, id: 'u_guest', name: 'Guest', level: 'interact', guest: true };
const roots: string[] = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function env(capabilities: Record<string, unknown>, media: FrameMediaService | undefined, viewer: FrameViewer = OWNER): FrameEnv {
  return {
    id: 'art_mediacore01',
    title: 'Core',
    log: () => {},
    origins: { shell: SHELL, shellOrigins: [SHELL], content: PAGE, connectSrc: [], frameSrc: PAGE },
    viewer: () => viewer,
    admit: () => true,
    reader: () => viewer,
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
    ...(media ? { media } : {}),
  };
}

function core(capabilities: Record<string, unknown>, media?: FrameMediaService, viewer?: FrameViewer): FrameCore {
  const root = mkdtempSync(join(tmpdir(), 'oa-frame-media-'));
  roots.push(root);
  return mountFrameCore(root, env(capabilities, media, viewer));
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

/** A media service whose stream is these chunks; what it was asked is kept. */
function scripted(chunks: string[], seen: Any[] = []): FrameMediaService {
  return {
    start: async (body, signal) => {
      seen.push(body);
      return (async function* () {
        for (const c of chunks) {
          if (signal.aborted) return;
          yield new TextEncoder().encode(c);
        }
      })();
    },
    limits: async (id) => ({ speech: null, transcript: null, image: { name: 'fix', label: 'Fixture', remote: false, available: true, image: { maxCount: 2 } }, setup: `set up for ${id}` }) as never,
    provenance: async (_id, ref) => ({ provenance: ref === '/_blob/0123456789abcdef0123456789abcdef' ? ({ kind: 'image', source: 'Fixture', name: 'fix', request: { prompt: 'p' }, by: 'page', at: 'now' } as never) : null }),
  };
}

const IMAGE = { kind: 'image', prompt: 'A lighthouse' };

describe('frame core: media', () => {
  it('is granted only with a gateway, only to the owner; without one use("media") is null (no stub)', () => {
    const none = core({ media: true });
    const guest = core({ media: true }, scripted([]), GUEST);
    const served = core({ media: true }, scripted([]));
    try {
      const s = none.session(OWNER);
      assert.equal(s.grants.includes('media'), false);
      assert.equal(Object.hasOwn(s.stubs, 'media'), false);
      assert.equal(guest.session(GUEST).grants.includes('media'), false);
      assert.equal(served.session(OWNER).grants.includes('media'), true);
    } finally {
      none.close();
      guest.close();
      served.close();
    }
  });

  it('relays the stream to one answer; the daemon is asked for the artifact, the view and the page', async () => {
    const seen: Any[] = [];
    const c = core({ media: true }, scripted(['{"t":"wait","for":"consent"}\n{"t":"progress","do', 'ne":1,"total":2}\nnot json\n{"t":"done","result":{"kind":"image","images":[]}}\n{"t":"progress","done":2}\n'], seen));
    try {
      const events = await drain(await c.mediaStream(plain('POST', '/api/frame/media', { client: CLIENT, request: IMAGE, brokerGen: 1 }), new AbortController().signal));
      assert.deepEqual(events.map((e) => e.t), ['wait', 'progress', 'done']);
      assert.deepEqual(seen[0], { id: 'art_mediacore01', view: CLIENT, runtime: 'page', request: IMAGE });
      // A stream that stops without an answer ends with one.
      const d = core({ media: true }, scripted(['{"t":"progress","done":1}\n']));
      const cut = await drain(await d.mediaStream(plain('POST', '/api/frame/media', { client: CLIENT, request: IMAGE }), new AbortController().signal));
      assert.deepEqual(cut.map((e) => e.t), ['progress', 'error']);
      assert.equal(cut.at(-1).code, 'upstream_error');
      d.close();
    } finally {
      c.close();
    }
  });

  it('refuses before the daemon sees it: undeclared, a path, a bad client, a stale generation', async () => {
    const seen: Any[] = [];
    const undeclared = core({ db: {} }, scripted([], seen));
    const c = core({ media: true }, scripted([], seen));
    try {
      const one = async (cc: FrameCore, body: unknown): Promise<Any> => {
        const lines = await drain(await cc.mediaStream(plain('POST', '/api/frame/media', body), new AbortController().signal));
        assert.equal(lines.length, 1, JSON.stringify(lines));
        lines[0].body = body;
        return lines[0];
      };
      assert.equal((await one(undeclared, { client: CLIENT, request: IMAGE })).code, 'not_declared');
      const path = await one(c, { client: CLIENT, request: { kind: 'transcript', audio: '/etc/hosts' } });
      assert.equal(path.code, 'invalid_request', JSON.stringify(path));
      assert.equal((await one(c, { client: CLIENT, request: { kind: 'image', prompt: 'x', references: ['../a.png'] } })).code, 'invalid_request');
      assert.equal((await one(c, { client: 'no', request: IMAGE })).code, 'invalid_request');
      assert.equal((await one(c, { client: CLIENT, request: { kind: 'video' } })).code, 'invalid_request');
      assert.equal((await one(c, { client: CLIENT, request: IMAGE, brokerGen: 999 })).code, 'upstream_error');
      assert.equal(seen.length, 0, 'the daemon was asked nothing');
      // Through request() (an adapter that cannot stream): a refusal, or a note that it does not stream.
      const viaRequest = linesOf(textOf((await c.request(plain('POST', '/api/frame/media', { client: CLIENT, request: IMAGE }))) as FrameReply));
      assert.deepEqual(viaRequest.map((e) => e.code), ['upstream_error']);
    } finally {
      undeclared.close();
      c.close();
    }
  });

  it('limits and provenance are reads, refused where media is not granted', async () => {
    const c = core({ media: true }, scripted([]));
    const undeclared = core({ db: {} }, scripted([]));
    try {
      const limits = JSON.parse(textOf((await c.request(plain('GET', '/api/frame/media/limits'))) as FrameReply));
      assert.equal(limits.image.name, 'fix');
      assert.equal(limits.setup, 'set up for art_mediacore01');
      const made = JSON.parse(textOf((await c.request(plain('GET', '/api/frame/media/provenance?ref=%2F_blob%2F0123456789abcdef0123456789abcdef'))) as FrameReply));
      assert.equal(made.provenance.request.prompt, 'p');
      const unknown = JSON.parse(textOf((await c.request(plain('GET', '/api/frame/media/provenance?ref=%2F_blob%2Fffff'))) as FrameReply));
      assert.equal(unknown.provenance, null);
      const refused = JSON.parse(textOf((await undeclared.request(plain('GET', '/api/frame/media/limits'))) as FrameReply));
      assert.equal(refused.error.code, 'not_declared');
    } finally {
      c.close();
      undeclared.close();
    }
  });

  it('the body check and the relay on their own', async () => {
    assert.deepEqual(checkMediaBody({ client: CLIENT, request: IMAGE }), { client: CLIENT, request: IMAGE });
    assert.equal((checkMediaBody({ client: CLIENT, request: { kind: 'transcript', audio: 'C:\\x.wav' } }) as Any).code, 'invalid_request');
    const abort = new AbortController();
    const source = (async function* () {
      yield new TextEncoder().encode('{"t":"progress","done":1}\n');
      abort.abort();
      yield new TextEncoder().encode('{"t":"done","result":{}}\n');
    })();
    let text = '';
    for await (const chunk of relayMedia(source, abort.signal)) text += Buffer.from(chunk).toString('utf8');
    assert.ok(linesOf(text).length >= 1);
  });
});

// ---- the page side, in a vm ----------------------------------------------------------------------------------------

const CLIENT_DIR = join(import.meta.dirname, '..', 'src', 'frame', 'client');
const RUNTIME_SRC = clientScriptFromSource(join(CLIENT_DIR, 'runtime.ts'));
const PAGE_SHELL = 'http://127.0.0.1:1';

interface Page {
  sent: Any[];
  shell(data: Record<string, unknown>): void;
  run(code: string): Any;
  posted(method: string): Any[];
  pagehide(): void;
}
const openPages: Page[] = [];

function page(grants: string[] = ['media']): Page {
  const sent: Any[] = [];
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const parent = { postMessage: (message: unknown) => void sent.push(message) };
  const el = (tag: string): Record<string, Any> => ({ tag, style: {}, setAttribute: () => undefined, remove: () => undefined, addEventListener: () => undefined, appendChild: () => undefined });
  const win: Record<string, unknown> = {
    __OPEN_ARTIFACTS_FRAME: { shellOrigin: PAGE_SHELL, id: 'art_x', grants, stubs: [], contract: '0.2.92' },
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
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
    console: { log: () => undefined, info: () => undefined, debug: () => undefined, warn: () => undefined, error: () => undefined },
    requestAnimationFrame: () => undefined,
  };
  win.window = win;
  win.self = win;
  win.parent = parent;
  const ctx = vm.createContext(win);
  vm.runInContext(RUNTIME_SRC, ctx);
  const p: Page = {
    sent,
    shell: (data) => listeners.get('message')?.forEach((fn) => fn({ data, origin: PAGE_SHELL, source: parent })),
    run: (code) => vm.runInContext(code, ctx),
    posted: (method) => JSON.parse(JSON.stringify(sent.filter((m) => m && m.__frame_cap === true && m.cap === 'media' && m.method === method))),
    pagehide: () => listeners.get('pagehide')?.forEach((fn) => fn({ persisted: false })),
  };
  openPages.push(p);
  p.shell({ __frame_init: { capabilities: Object.fromEntries(grants.map((g) => [g, {}])), brokerGen: 1, client: 'c1' } });
  return p;
}

async function turns(n = 4): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
}

describe('the page side of media', () => {
  afterEach(() => {
    for (const p of openPages.splice(0)) p.pagehide();
  });

  it('use("media") is the namespace; null when it is not granted', async () => {
    const p = page();
    assert.equal(await p.run('openArtifacts.use("media").then((m) => m === openArtifacts.media && ["limits","speech","transcript","image","provenance"].every((k) => typeof m[k] === "function"))'), true);
    const q = page(['db']);
    assert.equal(await q.run('openArtifacts.use("media")'), null);
  });

  it('a call posts its request with the kind, hands progress to onProgress, and resolves with the answer', async () => {
    const p = page();
    p.run('globalThis.seen = []; globalThis.out = openArtifacts.media.image({kind: "speech", prompt: "A lighthouse"}, {onProgress: (x) => seen.push(x)})');
    await turns();
    const [call] = p.posted('call');
    assert.deepEqual(call.args[0], { request: { prompt: 'A lighthouse', kind: 'image' } });
    p.shell({ __frame_cap_ack: true, id: call.id });
    p.shell({ __frame_cap_p: true, id: call.id, p: { done: 1, total: 2, note: 'Drawing', extra: 1 } });
    p.shell({ __frame_cap_r: true, id: call.id, result: { kind: 'image', images: [{ ref: '/_blob/0123456789abcdef0123456789abcdef' }] } });
    const result = JSON.parse(JSON.stringify(await p.run('out')));
    assert.equal(result.images[0].ref, '/_blob/0123456789abcdef0123456789abcdef');
    assert.deepEqual(JSON.parse(JSON.stringify(p.run('seen'))), [{ done: 1, total: 2, note: 'Drawing' }]);
  });

  it('rejects with an Error whose code is the media code', async () => {
    const p = page();
    p.run('globalThis.out = openArtifacts.media.speech({lines: [{text: "Hi"}]}).catch((e) => ({isError: e instanceof Error, code: e.code, message: e.message, fix: e.fix}))');
    await turns();
    const [call] = p.posted('call');
    p.shell({ __frame_cap_r: true, id: call.id, error: { code: 'no_source', message: 'No speech source.', fix: 'Set one up in Settings.' } });
    assert.deepEqual(JSON.parse(JSON.stringify(await p.run('out'))), { isError: true, code: 'no_source', message: 'No speech source.', fix: 'Set one up in Settings.' });
    const bad = JSON.parse(JSON.stringify(await p.run('openArtifacts.media.image("no").catch((e) => ({isError: e instanceof Error, code: e.code}))')));
    assert.deepEqual(bad, { isError: true, code: 'invalid_request' });
  });

  it('a signal cancels: the shell is asked to cancel that call', async () => {
    const p = page();
    p.run('globalThis.ac = new AbortController(); globalThis.out = openArtifacts.media.transcript({audio: "/_blob/0123456789abcdef0123456789abcdef"}, {signal: ac.signal}).catch((e) => e.code)');
    await turns();
    const [call] = p.posted('call');
    p.run('ac.abort()');
    await turns();
    const [cancel] = p.posted('cancel');
    assert.deepEqual(cancel.args[0], { call: call.id });
    p.shell({ __frame_cap_r: true, id: cancel.id, result: null });
    p.shell({ __frame_cap_r: true, id: call.id, error: { code: 'cancelled', message: 'The call was cancelled.' } });
    assert.equal(await p.run('out'), 'cancelled');
    assert.equal(await p.run('(() => { const c = new AbortController(); c.abort(); return openArtifacts.media.image({prompt: "x"}, {signal: c.signal}).catch((e) => e.code); })()'), 'cancelled');
  });

  it('limits and provenance', async () => {
    const p = page();
    p.run('globalThis.lim = openArtifacts.media.limits(); globalThis.prov = openArtifacts.media.provenance("/_blob/0123456789abcdef0123456789abcdef")');
    await turns();
    const [limits] = p.posted('limits');
    const [prov] = p.posted('provenance');
    assert.deepEqual(prov.args[0], { ref: '/_blob/0123456789abcdef0123456789abcdef' });
    p.shell({ __frame_cap_r: true, id: limits.id, result: { image: { name: 'fix' }, speech: null, transcript: null } });
    p.shell({ __frame_cap_r: true, id: prov.id, result: { provenance: null } });
    assert.equal(JSON.parse(JSON.stringify(await p.run('lim'))).image.name, 'fix');
    assert.equal(await p.run('prov'), null);
  });
});
