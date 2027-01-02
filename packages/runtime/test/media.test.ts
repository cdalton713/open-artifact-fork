/**
 * The editor runtime's `media` capability: the local provider's routes (`_api/media` streamed, its limits and
 * provenance), the capability over a transport (the kind added, progress to `onProgress`, a signal that cancels, every
 * failure an `Error` with a media code), the Shell broker carrying the transport, and the `null` a type server that does
 * not serve it (an older one, a guest's view) answers.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { BROKERED_EVENTS, BROKERED_METHODS, createShellProvider } from '../src/broker.ts';
import type { MediaCapability } from '../src/capabilities.ts';
import type { CapabilityProvider } from '../src/client.ts';
import { createRuntime } from '../src/client.ts';
import { API } from '../src/http-api.ts';
import { createLocalProvider } from '../src/local-provider.ts';
import { MEDIA_TRANSPORT_METHODS } from '../src/media.ts';

const calls: { route: string; url: URL; body: unknown; init: RequestInit | undefined }[] = [];
let stores: Record<string, boolean> = { media: true };
/** What `_api/media` answers next: its stream's lines, or a function that streams them itself. */
let script: ((push: (event: unknown) => void, end: () => void, signal: AbortSignal | null | undefined) => void) | unknown[] = [];
let mediaStatus = 200;
const realFetch = globalThis.fetch;
const realLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
const utf8 = new TextEncoder();
const REF = '/_blob/0123456789abcdef0123456789abcdef';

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
        return reply({ artifact: { id: 'x', title: 'X', type: 'slides' }, viewer: { id: 'v', name: 'V', role: 'owner' }, agent: {}, stores });
      case API.media: {
        if (mediaStatus !== 200) return reply({ code: 'not_found', message: 'No such route.' }, mediaStatus);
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
      case API.mediaLimits:
        return reply({ speech: null, transcript: null, image: { name: 'fix' }, setup: 'Settings' });
      case API.mediaProvenance:
        return reply({ provenance: url.searchParams.get('ref') === REF ? { kind: 'image', source: 'Fixture', name: 'fix', request: { prompt: 'p' }, by: 'editor', at: 'now' } : null });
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
  stores = { media: true };
  script = [];
  mediaStatus = 200;
});

const local = async (): Promise<MediaCapability> => {
  const media = await createLocalProvider().get('media');
  assert.ok(media, 'media is there');
  return media;
};
const failure = async (promise: Promise<unknown>): Promise<{ isError: boolean; code: string; fix?: string }> => {
  try {
    await promise;
  } catch (e) {
    const error = e as Error & { code: string; fix?: string };
    return { isError: error instanceof Error, code: error.code, ...(error.fix ? { fix: error.fix } : {}) };
  }
  throw new Error('it did not fail');
};

describe('the local provider', () => {
  test('offers media only where the type server says it serves it: null, never a throw', async () => {
    stores = {};
    assert.equal(await createLocalProvider().get('media'), null);
    assert.equal(await createRuntime(createLocalProvider()).use('media'), null);
    stores = { media: true };
    const media = await createRuntime(createLocalProvider()).use('media');
    assert.ok(media);
    assert.deepEqual(Object.keys(media).sort(), ['image', 'limits', 'music', 'provenance', 'sfx', 'speech', 'transcript', 'video'], 'the transport is not part of the shape');
    for (const name of BROKERED_METHODS.media) assert.equal(typeof (media as unknown as Record<string, unknown>)[name], 'function', `the Shell can call ${name}`);
  });

  test("on the owner's HTTPS address (withCredentials), the call, the limits and provenance send the login cookie", async () => {
    for (const withCredentials of [true, false]) {
      calls.length = 0;
      const media = await createLocalProvider({ withCredentials }).get('media');
      assert.ok(media);
      script = [{ t: 'done', result: { kind: 'image', images: [{ ref: REF, mime: 'image/png', w: 1, h: 1 }] } }];
      await media.image({ prompt: 'A dot' });
      await media.limits();
      await media.provenance(REF);
      const sent = calls.filter((c) => c.route === API.media || c.route === API.mediaLimits || c.route === API.mediaProvenance);
      assert.equal(sent.length, 3);
      for (const c of sent) assert.equal(c.init?.credentials, withCredentials ? 'include' : undefined, `${c.route} ${withCredentials}`);
    }
  });

  test('a call: the kind added, the client sent, progress to onProgress, the answer at the end', async () => {
    const media = await local();
    script = [{ t: 'wait', for: 'consent' }, { t: 'progress', done: 1, total: 2, note: 'Drawing' }, { t: 'done', result: { kind: 'image', images: [{ ref: REF, mime: 'image/png', w: 1, h: 1 }] } }];
    const progress: unknown[] = [];
    const result = await media.image({ prompt: 'A dot', kind: 'speech' } as never, { onProgress: (p) => void progress.push(p) });
    assert.equal(result.images[0]!.ref, REF);
    assert.deepEqual(progress, [{ done: 1, total: 2, note: 'Drawing' }]);
    const sent = calls.find((c) => c.route === API.media)!.body as { client: string; request: unknown };
    assert.equal(typeof sent.client, 'string');
    assert.deepEqual(sent.request, { prompt: 'A dot', kind: 'image' });
  });

  test('failures are Errors with a media code', async () => {
    const media = await local();
    script = [{ t: 'error', code: 'no_source', message: 'No picture source.', fix: 'Settings → Models.' }];
    assert.deepEqual(await failure(media.image({ prompt: 'x' })), { isError: true, code: 'no_source', fix: 'Settings → Models.' });
    script = [{ t: 'progress', done: 1 }];
    assert.deepEqual(await failure(media.image({ prompt: 'x' })), { isError: true, code: 'upstream_error' });
    mediaStatus = 404;
    assert.deepEqual(await failure(media.speech({ lines: [{ text: 'Hi' }] })), { isError: true, code: 'capability_removed' });
    assert.deepEqual(await failure(media.image('no' as never)), { isError: true, code: 'invalid_request' });
  });

  test('a signal cancels the call', async () => {
    const media = await local();
    script = (push) => push({ t: 'progress', done: 0 });
    const controller = new AbortController();
    const call = media.transcript({ audio: REF }, { signal: controller.signal });
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    assert.equal((await failure(call)).code, 'cancelled');
    const before = new AbortController();
    before.abort();
    assert.equal((await failure(media.image({ prompt: 'x' }, { signal: before.signal }))).code, 'cancelled');
  });

  test('limits and provenance', async () => {
    const media = await local();
    assert.equal((await media.limits()).image?.name, 'fix');
    assert.equal((await media.provenance(REF))?.by, 'editor');
    assert.equal(await media.provenance('/_blob/ffff'), null);
  });
});

describe('the Shell broker', () => {
  const realWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  after(() => {
    if (realWindow) Object.defineProperty(globalThis, 'window', realWindow);
    else delete (globalThis as { window?: unknown }).window;
  });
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
    const pending = provider.get('media') as Promise<MediaCapability | null>;
    await new Promise((r) => setTimeout(r, 0));
    answer({ openArtifacts: 'cap_grant', cap: 'media', ok: grant, gen: 0 });
    return { media: await pending, posted, answer };
  };

  test('carries the transport: start, cancel, limits, provenance, and its events', () => {
    assert.deepEqual([...BROKERED_METHODS.media], [...MEDIA_TRANSPORT_METHODS]);
    assert.deepEqual(BROKERED_EVENTS.media, { onEvent: 'event' });
  });

  test('an older Shell, which does not grant media: null', async () => {
    assert.equal((await brokered(false)).media, null);
  });

  test('a call runs in the page: the Shell starts it, its progress streams in, the end settles it', async () => {
    const { media, posted, answer } = await brokered(true);
    assert.ok(media);
    const progress: unknown[] = [];
    const call = media.speech({ lines: [{ text: 'Hi' }] }, { onProgress: (p) => void progress.push(p) });
    await new Promise((r) => setTimeout(r, 0));
    const start = posted.find((m) => m.openArtifacts === 'cap' && m.method === 'start')!;
    const [id, request] = start.args as [string, unknown];
    assert.deepEqual([start.cap, request], ['media', { lines: [{ text: 'Hi' }], kind: 'speech' }]);
    answer({ openArtifacts: 'cap_ev', cap: 'media', event: 'event', data: { call: 'someone-else', progress: { done: 9 } } });
    answer({ openArtifacts: 'cap_ev', cap: 'media', event: 'event', data: { call: id, progress: { done: 1, total: 1 } } });
    answer({ openArtifacts: 'cap_r', id: start.id, result: { t: 'done', result: { kind: 'speech', clips: [] } } });
    assert.deepEqual(await call, { kind: 'speech', clips: [] });
    assert.deepEqual(progress, [{ done: 1, total: 1 }]);

    const refused = media.image({ prompt: 'x' });
    await new Promise((r) => setTimeout(r, 0));
    const second = posted.filter((m) => m.openArtifacts === 'cap' && m.method === 'start')[1]!;
    answer({ openArtifacts: 'cap_r', id: second.id, result: { t: 'error', code: 'not_granted', message: 'Declined.' } });
    const error = (await refused.catch((e: unknown) => e)) as Error & { code: string };
    assert.ok(error instanceof Error);
    assert.equal(error.code, 'not_granted', 'the code crosses the broker unchanged');

    const controller = new AbortController();
    const cut = media.image({ prompt: 'long' }, { signal: controller.signal });
    await new Promise((r) => setTimeout(r, 0));
    const third = posted.filter((m) => m.openArtifacts === 'cap' && m.method === 'start')[2]!;
    controller.abort();
    await new Promise((r) => setTimeout(r, 0));
    const cancel = posted.find((m) => m.openArtifacts === 'cap' && m.method === 'cancel')!;
    assert.deepEqual(cancel.args, [(third.args as [string])[0]]);
    answer({ openArtifacts: 'cap_r', id: cancel.id, result: null });
    answer({ openArtifacts: 'cap_r', id: third.id, result: { t: 'error', code: 'cancelled', message: 'The call was cancelled.' } });
    assert.equal(((await cut.catch((e: unknown) => e)) as { code: string }).code, 'cancelled');
  });
});
