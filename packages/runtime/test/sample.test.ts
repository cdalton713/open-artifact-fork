/**
 * The editor runtime's `sample` capability: the local provider's routes (the NDJSON stream, the tool round, limits,
 * state), the page-facing function over a transport (the one failure shape, `onText`, `json`, cancelling, the reply
 * timer), the Shell broker carrying the transport, and the `null` an older host answers.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { BROKERED_EVENTS, BROKERED_METHODS, createShellProvider } from '../src/broker.ts';
import type { CapabilityProvider } from '../src/client.ts';
import { createRuntime } from '../src/client.ts';
import { API } from '../src/http-api.ts';
import { createLocalProvider } from '../src/local-provider.ts';
import { createSampleFunction, type SampleCapability, type SampleEndEvent, type SampleProgressEvent, type SampleTransport } from '../src/sample.ts';

const calls: { route: string; url: URL; body: unknown; init?: RequestInit }[] = [];
let stores: Record<string, boolean> = { sample: true };
/** What `_api/sample` answers next: the lines of its stream, or a function that streams them itself. */
let script: ((push: (event: unknown) => void, end: () => void, signal: AbortSignal | null | undefined) => void) | unknown[] = [];
const toolPosts: unknown[] = [];
let onToolPost: (() => void) | null = null;
const realFetch = globalThis.fetch;
const realLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
const utf8 = new TextEncoder();

const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

before(() => {
  Object.defineProperty(globalThis, 'location', { value: { href: 'http://127.0.0.1:9/a/b/index.html' }, configurable: true });
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const route = url.pathname.replace('/a/b/', '');
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ route, url, body, init });
    switch (route) {
      case API.session:
        return reply({ artifact: { id: 'x', title: 'X', type: 'sheets' }, viewer: { id: 'v', name: 'V', role: 'owner' }, agent: {}, stores });
      case API.sample: {
        const signal = init?.signal;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const push = (event: unknown): void => {
              try {
                controller.enqueue(utf8.encode(`${JSON.stringify(event)}\n`));
              } catch {
                /* closed */
              }
            };
            const end = (): void => {
              try {
                controller.close();
              } catch {
                /* closed */
              }
            };
            signal?.addEventListener('abort', () => {
              try {
                controller.error(new DOMException('aborted', 'AbortError'));
              } catch {
                /* closed */
              }
            });
            if (typeof script === 'function') script(push, end, signal);
            else {
              for (const event of script) push(event);
              end();
            }
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
      }
      case API.sampleTool:
        toolPosts.push(body);
        queueMicrotask(() => onToolPost?.());
        return reply({ ok: true });
      case API.sampleLimits:
        return reply({ maxPromptBytes: 1000, images: { maxCount: 4, maxInputBytes: 1, mediaTypes: [] }, tools: { maxCount: 16 }, modelTiers: ['default', 'quick'] });
      case API.sampleState:
        return reply({ state: 'granted' });
      default:
        return reply({ code: 'not_found', message: route }, 404);
    }
  };
});

after(() => {
  globalThis.fetch = realFetch;
  if (realLocation) Object.defineProperty(globalThis, 'location', realLocation);
  else delete (globalThis as { location?: unknown }).location;
});

beforeEach(() => {
  calls.length = 0;
  toolPosts.length = 0;
  onToolPost = null;
  stores = { sample: true };
  script = [];
});

const local = async (): Promise<SampleCapability> => {
  const sample = await createLocalProvider().get('sample');
  assert.ok(sample, 'sample is there');
  return sample;
};
const done = (text: string, extra: Record<string, unknown> = {}) => ({ t: 'done', text, truncated: false, modelTierApplied: 'quick', ...extra });

describe('the local provider', () => {
  test('offers sample only where the type server says it serves it (an older one does not): null, never a throw', async () => {
    stores = {};
    assert.equal(await createLocalProvider().get('sample'), null);
    assert.equal(await createRuntime(createLocalProvider()).use('sample'), null);
    stores = { sample: true };
    const sample = await createRuntime(createLocalProvider()).use('sample');
    assert.equal(typeof sample, 'function');
    assert.deepEqual(Object.keys(sample!).sort(), ['json', 'limits', 'request', 'state'], 'the transport is not part of the shape');
    for (const name of BROKERED_METHODS.sample) assert.equal(typeof (sample as unknown as Record<string, unknown>)[name], 'function', `the Shell can call ${name}`);
  });

  test('streams a call: onText gets the whole text and each delta, the result is the answer', async () => {
    const sample = await local();
    script = [{ t: 'start', sample: 's1' }, { t: 'wait', for: 'consent' }, { t: 'delta', text: '  ' }, { t: 'delta', text: 'Hel' }, { t: 'delta', text: 'lo' }, done('  Hello')];
    const updates: { text: string; delta: string }[] = [];
    const result = await sample('Say hello', { modelTier: 'quick', cache: false, onText: (u) => void updates.push(u) });
    assert.deepEqual(result, { text: '  Hello', truncated: false, modelTierApplied: 'quick' });
    assert.deepEqual(updates, [
      { text: '  Hel', delta: '  Hel' },
      { text: '  Hello', delta: 'lo' },
    ]);
    const sent = calls.find((c) => c.route === API.sample)!;
    assert.equal(sent.init?.credentials, undefined, 'ordinary local calls use the browser default');
    const body = sent.body as { input: unknown; modelTier: string; options: Record<string, unknown>; client: string };
    assert.equal(body.input, 'Say hello');
    assert.equal(body.modelTier, 'quick');
    assert.deepEqual(body.options, { cache: false });
    assert.match(body.client, /^[0-9a-f]{16}$/, 'the page load’s client id is the view');
  });

  test('json: parsed; a reply without JSON rejects invalid_json with the raw text, as a plain object', async () => {
    const sample = await local();
    script = [{ t: 'start', sample: 's1' }, { t: 'delta', text: '{"a": [1, 2]}' }, done('{"a": [1, 2]}')];
    assert.deepEqual(await sample.json('JSON please', { cache: false }), { a: [1, 2] });
    assert.equal((calls.findLast((c) => c.route === API.sample)!.body as { options: { format?: string } }).options.format, 'json');
    script = [{ t: 'start', sample: 's2' }, done('No JSON here.')];
    const error = await sample.json('JSON please').catch((e: unknown) => e);
    assert.deepEqual(error, { code: 'invalid_json', message: 'The reply holds no JSON value.', text: 'No JSON here.' });
    assert.equal(Object.getPrototypeOf(error), Object.prototype);
  });

  test('a failure keeps its code and what had streamed; refused drops the text', async () => {
    const sample = await local();
    script = [{ t: 'start', sample: 's1' }, { t: 'delta', text: 'Part' }, { t: 'error', code: 'rate_limited', message: 'Too many.' }];
    assert.deepEqual(await sample('x').catch((e: unknown) => e), { code: 'rate_limited', message: 'Too many.', text: 'Part' });
    script = [{ t: 'start', sample: 's2' }, { t: 'delta', text: 'Part' }, { t: 'error', code: 'refused', message: 'No.' }];
    assert.deepEqual(await sample('x').catch((e: unknown) => e), { code: 'refused', message: 'No.' });
    script = [{ t: 'start', sample: 's3' }, { t: 'error', code: 'something_new', message: 'New.' }];
    assert.equal(((await sample('x').catch((e: unknown) => e)) as { code: string }).code, 'upstream_error', 'an unknown code reads as upstream_error');
    script = [{ t: 'start', sample: 's4' }, { t: 'delta', text: 'cut' }];
    assert.equal(((await sample('x').catch((e: unknown) => e)) as { code: string }).code, 'upstream_error', 'a stream that ends without an answer');
  });

  test('refuses a bad call before anything leaves', async () => {
    const sample = await local();
    const sent = calls.length;
    assert.equal(((await sample('').catch((e: unknown) => e)) as { code: string }).code, 'invalid_request');
    assert.equal(((await sample('x', { modelTier: 'huge' as never }).catch((e: unknown) => e)) as { code: string }).code, 'invalid_request');
    assert.equal(((await sample('x', { images: [new Blob(['x'], { type: 'image/png' })] }).catch((e: unknown) => e)) as { code: string }).code, 'images_unavailable');
    const aborted = new AbortController();
    aborted.abort();
    assert.equal(((await sample('x', { signal: aborted.signal }).catch((e: unknown) => e)) as { code: string }).code, 'cancelled');
    assert.equal(calls.length, sent, 'nothing was sent');
  });

  test('a tool round over HTTPS: the editor sends the login cookie with the call, tool results, limits and state', async () => {
    const sample = await createLocalProvider({ withCredentials: true }).get('sample');
    assert.ok(sample);
    await sample.limits();
    await sample.state();
    script = (push, end) => {
      push({ t: 'start', sample: 's9' });
      push({ t: 'delta', text: 'Reading. ' });
      push({ t: 'tool', sample: 's9', round: 1, calls: [{ id: 'c1', name: 'read_data', input: {} }, { id: 'c2', name: 'nope', input: {} }] });
      onToolPost = () => {
        push({ t: 'delta', text: '\n\n{"rows": 3}' });
        push(done('Reading. \n\n{"rows": 3}'));
        end();
      };
    };
    const ran: unknown[] = [];
    const answer = await sample.json('How many rows?', { tools: [{ name: 'read_data', description: 'Returns the data.', execute: (input) => (ran.push(input), 'a,b,c') }] });
    assert.deepEqual(answer, { rows: 3 }, 'json reads the last round');
    assert.deepEqual(ran, [{}]);
    assert.equal(toolPosts.length, 1);
    assert.deepEqual(calls.map((c) => c.route), [API.session, API.sampleLimits, API.sampleState, API.sample, API.sampleTool]);
    for (const { route, init } of calls) {
      assert.equal(init?.credentials, 'include', route);
      assert.equal(init?.redirect, 'error', route);
    }
    const posted = toolPosts[0] as { sample: string; round: number; results: { id: string; content: string; isError?: boolean }[] };
    assert.equal(posted.sample, 's9');
    assert.equal(posted.round, 1);
    assert.deepEqual(posted.results[0], { id: 'c1', content: 'a,b,c' });
    assert.equal(posted.results[1]?.isError, true);
    assert.match(posted.results[1]!.content, /^Error: no tool named "nope"/);
    assert.equal((calls.find((c) => c.route === API.sample)!.body as { options: { cache: unknown; tools: unknown[] } }).options.cache, false, 'tools never cache');
  });

  test('cancelling: the request is aborted, the call rejects cancelled with what had streamed, no onText after', async () => {
    const sample = await local();
    let pushLater: ((event: unknown) => void) | null = null;
    script = (push) => {
      push({ t: 'start', sample: 's1' });
      push({ t: 'delta', text: 'Some' });
      pushLater = push;
    };
    const controller = new AbortController();
    const updates: string[] = [];
    const call = sample('x', { signal: controller.signal, onText: (u) => void updates.push(u.text) });
    while (!updates.length) await new Promise((r) => setTimeout(r, 5));
    controller.abort();
    assert.deepEqual(await call.catch((e: unknown) => e), { code: 'cancelled', message: 'The call was cancelled.', text: 'Some' });
    const sent = calls.find((c) => c.route === API.sample)!;
    while (!sent.init?.signal?.aborted) await new Promise((r) => setTimeout(r, 5));
    (pushLater as ((event: unknown) => void) | null)?.({ t: 'delta', text: ' more' });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(updates, ['Some']);
  });

  test('limits leave images out (an editor sends none); state says whether a call would ask', async () => {
    const sample = await local();
    assert.deepEqual(await sample.limits(), { maxPromptBytes: 1000, tools: { maxCount: 16 }, modelTiers: ['default', 'quick'] });
    assert.match(calls.find((c) => c.route === API.sampleLimits)!.url.searchParams.get('client') ?? '', /^[0-9a-f]{16}$/);
    assert.equal(await sample.state(), 'granted');
  });
});

describe('over a transport', () => {
  const transport = (over: Partial<SampleTransport> = {}): SampleTransport & { cancelled: string[] } => {
    const cancelled: string[] = [];
    return {
      cancelled,
      start: () => new Promise<SampleEndEvent>(() => {}),
      toolResults: async () => true,
      cancel: async (id) => void cancelled.push(id),
      readLimits: async () => ({ error: { code: 'sampling_disabled', message: 'No model.' } }),
      readState: async () => 'none',
      onEvent: () => () => {},
      ...over,
    };
  };

  test('a host that stops answering: the call ends upstream_error after the budget and is cancelled there', async () => {
    const t = transport();
    const sample = createSampleFunction(t, { budgetMs: 40 });
    assert.equal(((await sample('x').catch((e: unknown) => e)) as { code: string }).code, 'upstream_error');
    assert.equal(t.cancelled.length, 1);
  });

  test('a wait (a consent dialog is up) gets the long deadline', async () => {
    let listener: ((m: { call: string; event: SampleProgressEvent }) => void) | null = null;
    let finish: ((e: SampleEndEvent) => void) | null = null;
    const t = transport({
      onEvent: (l) => ((listener = l), () => {}),
      start: (call) =>
        new Promise<SampleEndEvent>((resolve) => {
          finish = resolve;
          queueMicrotask(() => listener?.({ call, event: { t: 'wait', for: 'consent' } }));
        }),
    });
    const sample = createSampleFunction(t, { budgetMs: 30, waitMs: 2000 });
    const call = sample('x');
    await new Promise((r) => setTimeout(r, 100));
    (finish as ((e: SampleEndEvent) => void) | null)?.({ t: 'done', text: 'Waited.', truncated: false, modelTierApplied: 'default' });
    assert.equal((await call).text, 'Waited.');
    assert.equal(t.cancelled.length, 0);
  });

  test('limits reject with the host’s failure; state reads none when the host cannot tell', async () => {
    const sample = createSampleFunction(transport({ readState: async () => Promise.reject(new Error('down')) }));
    assert.deepEqual(await sample.limits().catch((e: unknown) => e), { code: 'sampling_disabled', message: 'No model.' });
    assert.equal(await sample.state(), 'none');
  });

  test('request(): asks through `ask` when there is one, and reads the state when it cannot ask', async () => {
    const t = transport({ readState: async () => 'none' });
    assert.equal(await createSampleFunction(t).request(), 'none', 'nothing to ask with: the state');
    assert.equal(await createSampleFunction(t, { ask: async () => 'granted' }).request(), 'granted');
    assert.equal(await createSampleFunction(t, { ask: async () => null }).request(), 'none', 'cannot ask: the state');
    assert.equal(await createSampleFunction(t, { ask: async () => Promise.reject(new Error('gone')) }).request(), 'none');
  });
});

describe('the Shell broker', () => {
  const brokered = async (grant: boolean) => {
    const posted: { openArtifacts: string; id?: string; cap?: string; method?: string; args?: unknown[] }[] = [];
    const handlers: ((event: MessageEvent) => void)[] = [];
    const parent = { postMessage: (message: (typeof posted)[number]) => posted.push(message) } as unknown as Window;
    Object.defineProperty(globalThis, 'window', { value: { parent, addEventListener: (_: string, fn: (event: MessageEvent) => void) => handlers.push(fn) }, configurable: true });
    const fallback: CapabilityProvider = { get: () => null };
    const provider = createShellProvider({ origin: 'http://shell.test', target: parent, fallback, wantTimeoutMs: 1000 });
    const answer = (data: unknown): void => {
      for (const fn of handlers) fn({ source: parent, origin: 'http://shell.test', data } as MessageEvent);
    };
    const pending = provider.get('sample') as Promise<SampleCapability | null>;
    await new Promise((r) => setTimeout(r, 0));
    answer({ openArtifacts: 'cap_grant', cap: 'sample', ok: grant, gen: 0 });
    return { sample: await pending, posted, answer };
  };
  const realWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  after(() => {
    if (realWindow) Object.defineProperty(globalThis, 'window', realWindow);
    else delete (globalThis as { window?: unknown }).window;
  });

  test('carries the transport: start, toolResults, cancel, readLimits, readState, and its events', () => {
    assert.deepEqual([...BROKERED_METHODS.sample], ['start', 'toolResults', 'cancel', 'readLimits', 'readState']);
    assert.deepEqual(BROKERED_EVENTS.sample, { onEvent: 'event' });
  });

  test('an older Shell, which does not grant sample: null', async () => {
    assert.equal((await brokered(false)).sample, null);
  });

  test('a call runs in the page: the Shell starts it, its events stream in, the last one settles it', async () => {
    const { sample, posted, answer } = await brokered(true);
    assert.ok(sample);
    const updates: string[] = [];
    const call = sample('Hi?', { onText: (u) => void updates.push(u.text) });
    await new Promise((r) => setTimeout(r, 0));
    const start = posted.find((m) => m.openArtifacts === 'cap' && m.method === 'start')!;
    const [id, input, tier, options] = start.args as [string, unknown, unknown, unknown];
    assert.deepEqual([start.cap, input, tier, options], ['sample', 'Hi?', 'default', { cache: { gcTime: 300000 } }]);
    answer({ openArtifacts: 'cap_ev', cap: 'sample', event: 'event', data: { call: 'someone-else', event: { t: 'delta', text: 'No' } } });
    answer({ openArtifacts: 'cap_ev', cap: 'sample', event: 'event', data: { call: id, event: { t: 'delta', text: 'Hello' } } });
    answer({ openArtifacts: 'cap_r', id: start.id, result: { t: 'done', text: 'Hello', truncated: false, modelTierApplied: 'default' } });
    assert.deepEqual(await call, { text: 'Hello', truncated: false, modelTierApplied: 'default' });
    assert.deepEqual(updates, ['Hello']);

    const refused = sample('Again?');
    await new Promise((r) => setTimeout(r, 0));
    const second = posted.filter((m) => m.openArtifacts === 'cap' && m.method === 'start')[1]!;
    answer({ openArtifacts: 'cap_r', id: second.id, result: { t: 'error', code: 'not_granted', message: 'Declined.' } });
    assert.deepEqual(await refused.catch((e: unknown) => e), { code: 'not_granted', message: 'Declined.' }, 'the code crosses the broker unchanged');

    const controller = new AbortController();
    const cut = sample('Long?', { signal: controller.signal });
    await new Promise((r) => setTimeout(r, 0));
    const third = posted.filter((m) => m.openArtifacts === 'cap' && m.method === 'start')[2]!;
    controller.abort();
    assert.equal(((await cut.catch((e: unknown) => e)) as { code: string }).code, 'cancelled');
    const cancel = posted.find((m) => m.openArtifacts === 'cap' && m.method === 'cancel')!;
    assert.deepEqual(cancel.args, [(third.args as unknown[])[0]]);
    // The Shell settles the cancelled start, as it does once the stream closes.
    answer({ openArtifacts: 'cap_r', id: third.id, result: { t: 'error', code: 'cancelled', message: 'The call was cancelled.' } });
    answer({ openArtifacts: 'cap_r', id: cancel.id, result: null });
  });

  test('request(): the Shell asks the person (sample_permission), without a model call', async () => {
    const { sample, posted, answer } = await brokered(true);
    assert.ok(sample);
    const asked = sample.request();
    const ask = posted.find((m) => m.openArtifacts === 'sample_permission') as unknown as { id: string; op: string };
    assert.equal(ask.op, 'request');
    answer({ openArtifacts: 'sample_permission_r', id: 'not-this-one', state: 'denied' });
    answer({ openArtifacts: 'sample_permission_r', id: ask.id, state: 'granted' });
    assert.equal(await asked, 'granted');
    assert.ok(!posted.some((m) => m.openArtifacts === 'cap' && m.method === 'start'), 'no call starts');

    // Closed without an answer: a call would still ask.
    const closed = sample.request();
    answer({ openArtifacts: 'sample_permission_r', id: (posted.filter((m) => m.openArtifacts === 'sample_permission').at(-1) as { id: string }).id, state: 'prompt' });
    assert.equal(await closed, 'none');

    // A Shell that cannot ask (`null`): what the grants say.
    const cannot = sample.request();
    answer({ openArtifacts: 'sample_permission_r', id: (posted.filter((m) => m.openArtifacts === 'sample_permission').at(-1) as { id: string }).id, state: null });
    await new Promise((r) => setTimeout(r, 0));
    const read = posted.find((m) => m.openArtifacts === 'cap' && m.method === 'readState')!;
    answer({ openArtifacts: 'cap_r', id: read.id, result: 'denied' });
    assert.equal(await cannot, 'denied');
  });
});
