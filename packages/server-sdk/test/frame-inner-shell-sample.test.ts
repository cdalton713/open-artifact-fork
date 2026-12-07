/**
 * The inner shell's side of `sample` (client/shell.ts), in a vm with a stand-in DOM: how a page's `sample` envelope
 * becomes `POST api/frame/sample`, and how the NDJSON lines that answer become the page's messages (`wait` and `ask`
 * an ack, `ask` the "Allow in Open Artifacts" link, `delta` and `tool` progress, `done` and `error` the answer, a
 * stream that stops early an upstream_error). Then a page's permissions: `state` read from frame-host, `request` and
 * `manage` handed to the outer Shell (`sample_permission`), or, with no Shell, the same link a call's ask shows.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import vm from 'node:vm';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const SHELL_SRC = stripTypeScriptTypes(readFileSync(join(import.meta.dirname, '..', 'src', 'frame', 'client', 'shell.ts'), 'utf8'));
const HERE = 'http://127.0.0.1:4100';
const CONTENT = 'http://art-x.frame.localhost:4100';
const OUTER = 'http://127.0.0.1:4200';

/** A stand-in for any DOM object: every property is another stand-in (or what was set), every call returns one. */
function stub(name = 'stub'): Any {
  const bag: Record<string | symbol, unknown> = {};
  const target = function () {} as Any;
  return new Proxy(target, {
    get(_, key) {
      if (key in bag) return bag[key];
      if (key === Symbol.toPrimitive) return () => '';
      if (key === 'then') return undefined;
      if (key === 'toString') return () => name;
      return (bag[key] = stub(`${name}.${String(key)}`));
    },
    set(_, key, value) {
      bag[key] = value;
      return true;
    },
    deleteProperty(_, key) {
      delete bag[key];
      return true;
    },
    has: () => true,
    apply: () => stub(`${name}()`),
  });
}

/** An element the shell makes, with its listeners. */
function element(tag: string): Any {
  const on = new Map<string, (() => void)[]>();
  const el = stub(tag);
  el.tagName = tag.toUpperCase();
  el.addEventListener = (type: string, fn: () => void) => void (on.get(type) ?? on.set(type, []).get(type)!).push(fn);
  el.fire = (type: string) => on.get(type)?.forEach((fn) => fn());
  el.setAttribute = () => undefined;
  el.removed = false;
  el.remove = () => void (el.removed = true);
  return el;
}

interface Fetched {
  url: string;
  init?: RequestInit;
}

interface Shell {
  /** What the shell sent the page, and the outer Shell. */
  toPage: Any[];
  toOuter: Any[];
  fetched: Fetched[];
  /** The page says something to the shell. */
  page(data: Record<string, unknown>): void;
  /** The outer Shell says something. */
  outer(data: Record<string, unknown>): void;
  /** The link the shell shows, if any. */
  link(): Any | null;
  /** The answers to page call `id`, as plain data. */
  repliesTo(id: string): Any[];
}

/** Answers of the fake frame-host, by path; a function gets the request. */
type Route = (url: URL, init?: RequestInit) => Response | Promise<Response>;

const ndjson = (lines: unknown[], opts: { cut?: boolean; open?: boolean } = {}): Response => {
  const text = lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + (opts.cut ? '' : '\n');
  // Split mid-line, as a network delivers it.
  const half = Math.floor(text.length / 2);
  const chunks = [text.slice(0, half), text.slice(half)].map((t) => new TextEncoder().encode(t));
  return new Response(new ReadableStream({ start: (c) => (chunks.forEach((x) => c.enqueue(x)), opts.open ? undefined : c.close()) }), { headers: { 'content-type': 'application/x-ndjson' } });
};
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const shells: Shell[] = [];

async function turns(n = 8): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
}

/** The inner shell in a vm: its session grants `sample`; `outer` makes it framed by a loopback Shell. */
async function innerShell(routes: Record<string, Route>, opts: { outer?: boolean } = {}): Promise<Shell> {
  const toPage: Any[] = [];
  const toOuter: Any[] = [];
  const fetched: Fetched[] = [];
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const pageWin = { postMessage: (m: unknown, origin: string) => void (origin === CONTENT && toPage.push(JSON.parse(JSON.stringify(m)))) };
  const outerWin = { postMessage: (m: unknown) => void toOuter.push(JSON.parse(JSON.stringify(m))) };
  const made: Any[] = [];
  const byId = new Map<string, Any>();
  const location = new URL(`${HERE}/f/art_x/${opts.outer ? `?open_artifacts_shell=${encodeURIComponent(OUTER)}` : ''}`);
  const document = stub('document');
  Object.assign(document, {
    readyState: 'complete',
    visibilityState: 'visible',
    title: '',
    activeElement: null,
    documentElement: Object.assign(stub('html'), { dataset: {} }),
    body: Object.assign(stub('body'), { append: () => undefined }),
    addEventListener: () => undefined,
    // A removed element is not in the document any more.
    getElementById: (id: string) => (byId.get(id)?.removed === false ? byId.get(id) : id === 'sampleAsk' ? null : byId.set(id, element(id)).get(id)),
    createElement: (tag: string) => {
      const el = element(tag);
      if (tag === 'iframe') el.contentWindow = pageWin;
      made.push(el);
      return el;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  // The link goes in the body: found by its id from then on.
  document.body.append = (el: Any) => {
    if (el?.id) byId.set(el.id, el);
  };
  const fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    fetched.push({ url: url.pathname + url.search, init });
    const route = routes[url.pathname.replace(/^\/f\/art_x\/api\/frame\//, '')];
    if (!route) return json({ error: { code: 'not_found', message: url.pathname } }, 404);
    return route(url, init);
  };
  class FakeSocket {
    onmessage: unknown = null;
    onopen: unknown = null;
    onclose: unknown = null;
    onerror: unknown = null;
    close(): void {}
    send(): void {}
  }
  const win: Record<string, unknown> = {
    location,
    document,
    history: { replaceState: () => undefined, state: null },
    navigator: { language: 'en' },
    crypto: globalThis.crypto,
    fetch,
    WebSocket: FakeSocket,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined }),
    addEventListener: (type: string, fn: (event: unknown) => void) => void (listeners.get(type) ?? listeners.set(type, []).get(type)!).push(fn),
    removeEventListener: () => undefined,
    // Unref'd: the shell's long timers (its ready deadline, a question's ten minutes) do not hold the test run.
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args).unref(),
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
    setInterval: () => 0,
    clearInterval: () => undefined,
    requestAnimationFrame: () => 0,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    Response,
    console: { log: () => undefined, info: () => undefined, debug: () => undefined, warn: () => undefined, error: () => undefined },
    queueMicrotask,
    structuredClone,
    getComputedStyle: () => stub('style'),
    innerWidth: 1280,
    innerHeight: 800,
  };
  win.window = win;
  win.self = win;
  win.top = win;
  win.parent = opts.outer ? outerWin : win;
  const session = {
    id: 'art_x',
    title: 'Notes',
    key: null,
    ver: 'v1',
    contract: '0.2.92',
    contentOrigin: CONTENT,
    shellOrigin: HERE,
    brokerGen: 3,
    grants: ['sample'],
    stubs: {},
    configs: { sample: {} },
    capabilities: { sample: true },
    flags: {},
    readyTimeoutS: 60,
    me: { id: 'u', name: 'Me', avatarUrl: null, color: '#000' },
    comments: { available: false, count: 0 },
    agent: { available: false, name: null },
  };
  routes.session ??= () => json(session);
  vm.runInContext(SHELL_SRC, vm.createContext(win));
  await turns();
  const frame = made.find((el) => el.tagName === 'IFRAME');
  assert.ok(frame, 'the shell mounted the page');
  frame.fire('load');
  const emit = (data: unknown, source: unknown, origin: string): void => listeners.get('message')?.forEach((fn) => fn({ data, source, origin }));
  const shell: Shell = {
    toPage,
    toOuter,
    fetched,
    page: (data) => emit(data, pageWin, CONTENT),
    outer: (data) => emit(data, outerWin, OUTER),
    link: () => {
      const el = byId.get('sampleAsk');
      return el && !el.removed ? el : null;
    },
    repliesTo: (id) => toPage.filter((m) => m && m.id === id),
  };
  shells.push(shell);
  return shell;
}

const call = (id: string, method: string, args: unknown[] = []) => ({ __frame_cap: true, cap: 'sample', method, args, id, brokerGen: 3 });

describe('the inner shell turns a page’s sample call into the stream and back', () => {
  afterEach(() => void shells.splice(0));

  it('posts the call with its client and generation, and relays the lines in order', async () => {
    let body: Any = null;
    const shell = await innerShell({
      sample: (_, init) => {
        body = JSON.parse(String(init?.body));
        return ndjson([{ t: 'start', sample: 's1' }, { t: 'wait' }, { t: 'delta', text: 'Hel' }, 'not json', { t: 'delta', text: 'Hello' }, { t: 'done', text: 'Hello', truncated: false, model: 'm' }, { t: 'delta', text: 'late' }]);
      },
    });
    shell.page(call('a1.1', 'sample', ['Say hi', 'quick', { cache: { gcTime: 1 } }]));
    await turns();
    assert.equal(body.input, 'Say hi');
    assert.equal(body.modelTier, 'quick');
    assert.deepEqual(body.options, { cache: { gcTime: 1 } });
    assert.equal(body.brokerGen, 3);
    assert.equal(typeof body.client, 'string');
    assert.deepEqual(shell.repliesTo('a1.1'), [
      { __frame_cap_ack: true, id: 'a1.1' },
      { __frame_cap_p: true, id: 'a1.1', p: { type: 'text', text: 'Hel' } },
      { __frame_cap_p: true, id: 'a1.1', p: { type: 'text', text: 'Hello' } },
      { __frame_cap_r: true, id: 'a1.1', result: { text: 'Hello', truncated: false, model: 'm' } },
    ], 'nothing after done');
  });

  it('a tool round: progress with the calls, and the results go to sample/tool with the call and its round', async () => {
    let tool: Any = null;
    const shell = await innerShell({
      sample: () => ndjson([{ t: 'start', sample: 's9' }, { t: 'tool', sample: 's9', round: 2, calls: [{ id: 'c1', name: 'count', input: {} }] }], { open: true }),
      'sample/tool': (_, init) => ((tool = JSON.parse(String(init?.body))), json({ ok: true })),
    });
    shell.page(call('a1.2', 'sample', ['x', 'default', {}]));
    await turns();
    assert.deepEqual(shell.repliesTo('a1.2').at(-1), { __frame_cap_p: true, id: 'a1.2', p: { type: 'tool_use', calls: [{ id: 'c1', name: 'count', input: {} }] } });
    shell.page(call('t1', 'toolResults', ['a1.2', [{ id: 'c1', content: '3' }]]));
    await turns();
    assert.deepEqual(tool, { sample: 's9', round: 2, results: [{ id: 'c1', content: '3' }] });
    assert.deepEqual(shell.repliesTo('t1'), [{ __frame_cap_r: true, id: 't1', result: null }]);
  });

  it('an error line ends the call with its code; a stream that stops early, or a refused POST, is upstream_error', async () => {
    let answer: () => Response = () => ndjson([{ t: 'error', code: 'rate_limited', message: 'Slow down.', retryAfterMs: 2000 }]);
    const shell = await innerShell({ sample: () => answer() });
    shell.page(call('e1', 'sample', ['x', 'default', {}]));
    await turns();
    assert.deepEqual(shell.repliesTo('e1'), [{ __frame_cap_r: true, id: 'e1', error: { code: 'rate_limited', message: 'Slow down.', retryAfterMs: 2000 } }]);
    answer = () => ndjson([{ t: 'start', sample: 's' }, { t: 'delta', text: 'par' }], { cut: true });
    shell.page(call('e2', 'sample', ['x', 'default', {}]));
    await turns();
    assert.deepEqual(shell.repliesTo('e2').at(-1), { __frame_cap_r: true, id: 'e2', error: { code: 'upstream_error', message: 'The model call ended without an answer.' } });
    answer = () => json({ error: { code: 'not_declared', message: 'No.' } }, 403);
    shell.page(call('e3', 'sample', ['x', 'default', {}]));
    await turns();
    assert.deepEqual(shell.repliesTo('e3'), [{ __frame_cap_r: true, id: 'e3', error: { code: 'not_declared', message: 'No.' } }]);
    answer = () => json({}, 502);
    shell.page(call('e4', 'sample', ['x', 'default', {}]));
    await turns();
    assert.deepEqual(shell.repliesTo('e4'), [{ __frame_cap_r: true, id: 'e4', error: { code: 'upstream_error', message: 'HTTP 502' } }]);
  });

  it('an ask with no Shell: an ack, and the link to the Shell page while the call waits; gone once it answers', async () => {
    let release: (r: Response) => void = () => undefined;
    const shell = await innerShell({
      sample: () => {
        const parts: string[] = [JSON.stringify({ t: 'ask', url: 'http://127.0.0.1:4100/a/art_x' }) + '\n'];
        const stream = new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode(parts[0]!));
            release = () => {
              c.enqueue(new TextEncoder().encode(JSON.stringify({ t: 'done', text: 'ok', truncated: false }) + '\n'));
              c.close();
            };
          },
        });
        return new Response(stream);
      },
    });
    shell.page(call('k1', 'sample', ['x', 'default', {}]));
    await turns();
    assert.deepEqual(shell.repliesTo('k1'), [{ __frame_cap_ack: true, id: 'k1' }]);
    assert.equal(shell.link()?.href, 'http://127.0.0.1:4100/a/art_x');
    assert.equal(shell.link()?.textContent, 'Allow in Open Artifacts');
    release(new Response());
    await turns();
    assert.equal(shell.repliesTo('k1').at(-1).result.text, 'ok');
    assert.equal(shell.link(), null, 'the link goes');
  });

  it('cancelCall ends the call cancelled and aborts the stream', async () => {
    let signal: AbortSignal | null = null;
    const shell = await innerShell({
      sample: (_, init) => {
        signal = init?.signal ?? null;
        return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(JSON.stringify({ t: 'wait' }) + '\n')) }));
      },
    });
    shell.page(call('c1', 'sample', ['x', 'default', {}]));
    await turns();
    shell.page(call('c2', 'cancelCall', ['c1']));
    await turns();
    assert.equal((signal as AbortSignal | null)?.aborted, true);
    assert.deepEqual(shell.repliesTo('c1').at(-1), { __frame_cap_r: true, id: 'c1', error: { code: 'cancelled', message: 'The call was cancelled.' } });
    assert.deepEqual(shell.repliesTo('c2'), [{ __frame_cap_r: true, id: 'c2', result: null }]);
  });

  it('limits: read from frame-host, an error as its code; an unknown method is refused', async () => {
    const shell = await innerShell({ 'sample/limits': () => json({ maxPromptBytes: 262144, modelTiers: ['default'] }) });
    shell.page(call('l1', 'limits'));
    shell.page(call('l2', 'nope'));
    await turns();
    assert.deepEqual(shell.repliesTo('l1'), [{ __frame_cap_r: true, id: 'l1', result: { maxPromptBytes: 262144, modelTiers: ['default'] } }]);
    assert.equal(shell.repliesTo('l2')[0].error.code, 'capability_removed');
  });
});

describe('the inner shell answers a page’s permissions for sample', () => {
  afterEach(() => void shells.splice(0));

  it('state: what frame-host reads, never a dialog; unreadable is prompt; a "Don’t allow" in this view holds', async () => {
    let state: Any = { state: 'granted' };
    const shell = await innerShell({
      'sample/state': () => json(state),
      sample: () => ndjson([{ t: 'error', code: 'not_granted', message: 'Not allowed.' }]),
    });
    shell.page(call('p1', 'state'));
    await turns();
    assert.deepEqual(shell.repliesTo('p1'), [{ __frame_cap_r: true, id: 'p1', result: 'granted' }]);
    state = { error: { code: 'upstream_error', message: 'x' } };
    shell.page(call('p2', 'state'));
    await turns();
    assert.equal(shell.repliesTo('p2')[0].result, 'prompt');
    // The person answered "Don't allow" to a call: nothing is recorded, but this view is refused.
    shell.page(call('p3', 'sample', ['x', 'default', {}]));
    await turns();
    state = { state: 'prompt' };
    shell.page(call('p4', 'state'));
    await turns();
    assert.equal(shell.repliesTo('p4')[0].result, 'denied');
    assert.equal(shell.toOuter.filter((m) => m.openArtifacts === 'sample_permission').length, 0, 'no question asked');
  });

  it('request with a Shell: decided is answered at once; undecided asks the Shell and waits for its answer', async () => {
    let state: Any = { state: 'denied' };
    const shell = await innerShell({ 'sample/state': () => json(state) }, { outer: true });
    shell.page(call('r1', 'request'));
    await turns();
    assert.equal(shell.repliesTo('r1')[0].result, 'denied');
    state = { state: 'prompt', url: 'http://127.0.0.1:4100/a/art_x' };
    shell.page(call('r2', 'request'));
    await turns();
    assert.deepEqual(shell.repliesTo('r2'), [{ __frame_cap_ack: true, id: 'r2' }], 'acked: the person may take a while');
    assert.deepEqual(shell.toOuter.filter((m) => m.openArtifacts === 'sample_permission'), [{ openArtifacts: 'sample_permission', id: 'r2', op: 'request', openArtifact: 'sample_permission' }]);
    shell.outer({ openArtifacts: 'sample_permission_r', id: 'r2', state: 'granted' });
    await turns();
    assert.deepEqual(shell.repliesTo('r2').at(-1), { __frame_cap_r: true, id: 'r2', result: 'granted' });
    // A "Don't allow" holds in this view, as a call's does.
    shell.page(call('r3', 'request'));
    await turns();
    shell.outer({ openArtifacts: 'sample_permission_r', id: 'r3', state: 'denied' });
    shell.outer({ openArtifacts: 'sample_permission_r', id: 'r3', state: 'granted' });
    await turns();
    assert.equal(shell.repliesTo('r3').at(-1).result, 'denied', 'answered once');
    shell.page(call('r4', 'state'));
    await turns();
    assert.equal(shell.repliesTo('r4')[0].result, 'denied');
  });

  it('manage with a Shell: the Shell opens its AI models panel', async () => {
    const shell = await innerShell({ 'sample/state': () => json({ state: 'granted' }) }, { outer: true });
    shell.page(call('m1', 'manage'));
    await turns();
    assert.deepEqual(shell.toOuter.filter((m) => m.openArtifacts === 'sample_permission'), [{ openArtifacts: 'sample_permission', id: 'm1', op: 'manage', openArtifact: 'sample_permission' }]);
    shell.outer({ openArtifacts: 'sample_permission_r', id: 'm1', state: null });
    await turns();
    assert.deepEqual(shell.repliesTo('m1'), [{ __frame_cap_r: true, id: 'm1', result: null }]);
  });

  it('request and manage with no Shell: the "Allow in Open Artifacts" link, gone once it is followed', async () => {
    const shell = await innerShell({ 'sample/state': () => json({ state: 'prompt', url: 'http://127.0.0.1:4100/a/art_x' }) });
    shell.page(call('n1', 'request'));
    await turns();
    assert.equal(shell.repliesTo('n1')[0].result, 'prompt');
    assert.equal(shell.link()?.href, 'http://127.0.0.1:4100/a/art_x');
    shell.link().fire('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(shell.link(), null);
    shell.page(call('n2', 'manage'));
    await turns();
    assert.deepEqual(shell.repliesTo('n2'), [{ __frame_cap_r: true, id: 'n2', result: null }]);
    assert.equal(shell.link()?.href, 'http://127.0.0.1:4100/a/art_x');
    assert.equal(shell.toOuter.length, 0);
  });
});
