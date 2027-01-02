/**
 * Page-side Shell broker lifecycle tests: grant timer cleanup, AbortSignal
 * listener cleanup on settled/rewired calls, and retryable `room.self()`.
 */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createShellProvider } from '../src/broker.ts';
import { validByteLimit, type ArtifactCapability, type AssetsCapability, type HistoryCapability, type McpCapability, type RoomCapability } from '../src/capabilities.ts';
import { createRuntime, type CapabilityProvider } from '../src/client.ts';

function withFakeWindow<T>(fn: (env: {
  posted: { openArtifacts: string; id?: string; cap?: string; method?: string; args?: unknown[]; gen?: number }[];
  answer: (data: unknown) => void;
  provider: CapabilityProvider;
  fallbacks: string[];
}) => Promise<T>, wantTimeoutMs?: number): Promise<T> {
  const posted: { openArtifacts: string; id?: string; cap?: string; method?: string; args?: unknown[]; gen?: number }[] = [];
  const handlers: ((event: MessageEvent) => void)[] = [];
  const parent = { postMessage: (message: (typeof posted)[number]) => posted.push(message) } as unknown as Window;
  const realWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const realLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { value: { href: 'http://127.0.0.1:9/a/b/index.html' }, configurable: true });
  Object.defineProperty(globalThis, 'window', {
    value: { parent, addEventListener: (_: string, h: (event: MessageEvent) => void) => handlers.push(h) },
    configurable: true,
  });
  const fallbacks: string[] = [];
  const fallback: CapabilityProvider = {
    get(name) {
      fallbacks.push(name);
      return null;
    },
  };
  const provider = createShellProvider({ origin: 'http://shell.test', target: parent, fallback, wantTimeoutMs });
  const answer = (data: unknown): void => {
    for (const h of handlers) h({ source: parent, origin: 'http://shell.test', data } as MessageEvent);
  };
  return fn({ posted, answer, provider, fallbacks }).finally(() => {
    if (realWindow) Object.defineProperty(globalThis, 'window', realWindow);
    else delete (globalThis as { window?: unknown }).window;
    if (realLocation) Object.defineProperty(globalThis, 'location', realLocation);
    else delete (globalThis as { location?: unknown }).location;
  });
}

/** Lets `ms` pass on a free thread: in small steps, so a timer set by a timer fires when it falls due. */
function pass(t: TestContext, ms: number): void {
  for (let left = ms; left > 0; left -= 50) t.mock.timers.tick(Math.min(left, 50));
}

test('a long task does not use up the wait for the first grant', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withFakeWindow(async ({ answer, provider, fallbacks }) => {
    const runtime = createRuntime(provider);
    const artifact = runtime.use('artifact');
    const room = runtime.use('room');
    await Promise.resolve();
    // The thread was busy for 4.4 s: what fell due runs first, the Shell's answer is still queued behind it.
    t.mock.timers.tick(4400);
    // Then the Shell reads the requests, and asks its server before it grants.
    pass(t, 900);
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: true, gen: 0, config: { id: 'art_deck000001' } });
    answer({ openArtifacts: 'cap_grant', cap: 'room', ok: true, gen: 0 });
    assert.equal((await artifact)?.id, 'art_deck000001');
    assert.ok(await room);
    assert.deepEqual(fallbacks, []);
  });
});

test('a silent Shell falls back after a long task too', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withFakeWindow(async ({ provider, fallbacks }) => {
    const runtime = createRuntime(provider);
    const artifact = runtime.use('artifact');
    await Promise.resolve();
    t.mock.timers.tick(4400);
    pass(t, 1500);
    assert.equal(await artifact, null);
    assert.deepEqual(fallbacks, ['artifact']);
  });
});

test('the editor can use an artifact granted after another capability found the Shell', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withFakeWindow(async ({ answer, provider, fallbacks }) => {
    const runtime = createRuntime(provider);
    const room = runtime.use('room');
    const artifact = runtime.use('artifact');
    await Promise.resolve();
    answer({ openArtifacts: 'cap_grant', cap: 'room', ok: true, gen: 0 });
    assert.ok(await room);
    t.mock.timers.tick(1501);
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: true, gen: 0, config: { id: 'art_deck000001' } });
    assert.equal((await artifact)?.id, 'art_deck000001');
    assert.equal(await runtime.use('artifact'), await artifact);
    assert.deepEqual(fallbacks, []);
  });
});

test('a Shell refusal confirms the broker and a later refusal never falls back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withFakeWindow(async ({ answer, provider, fallbacks }) => {
    const runtime = createRuntime(provider);
    const room = runtime.use('room');
    await Promise.resolve();
    answer({ openArtifacts: 'cap_grant', cap: 'room', ok: false, gen: 0 });
    assert.equal(await room, null);
    const artifact = runtime.use('artifact');
    await Promise.resolve();
    t.mock.timers.tick(1501);
    assert.equal(await Promise.race([artifact, nextTurn('pending')]), 'pending');
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: false, gen: 0 });
    assert.equal(await artifact, null);
    assert.deepEqual(fallbacks, []);
  });
});

test('an unanswered capability still expires ten seconds after use even when the Shell answered another', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withFakeWindow(async ({ answer, provider, fallbacks }) => {
    const runtime = createRuntime(provider);
    const room = runtime.use('room');
    const artifact = runtime.use('artifact');
    await Promise.resolve();
    answer({ openArtifacts: 'cap_grant', cap: 'room', ok: true, gen: 0 });
    assert.ok(await room);
    t.mock.timers.tick(9999);
    assert.equal(await Promise.race([artifact, nextTurn('pending')]), 'pending');
    t.mock.timers.tick(1);
    assert.equal(await artifact, null);
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: true, gen: 0 });
    assert.equal(await runtime.use('artifact'), null);
    assert.deepEqual(fallbacks, []);
  });
});

test('a silent Shell still falls back after discovery', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withFakeWindow(async ({ provider, fallbacks }) => {
    const runtime = createRuntime(provider);
    const artifact = runtime.use('artifact');
    await Promise.resolve();
    pass(t, 1499);
    assert.equal(await Promise.race([artifact, nextTurn('pending')]), 'pending');
    pass(t, 1);
    assert.equal(await artifact, null);
    assert.equal(await runtime.use('room'), null);
    assert.deepEqual(fallbacks, ['artifact', 'room']);
  });
});

test('want clears its timeout once cap_grant arrives', async () => {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const active = new Set<ReturnType<typeof setTimeout>>();
  globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
    const id = realSetTimeout(...args);
    active.add(id);
    return id;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    active.delete(id);
    realClearTimeout(id);
  }) as typeof clearTimeout;

  try {
    await withFakeWindow(async ({ answer, provider }) => {
      const pending = provider.get('room');
      assert.equal(active.size, 1);
      answer({ openArtifacts: 'cap_grant', cap: 'room', ok: true, gen: 0 });
      const room = await pending;
      assert.ok(room);
      assert.equal(active.size, 0);
    }, 60_000);
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    for (const id of active) realClearTimeout(id);
  }
});

test('broker removes AbortSignal listeners when calls resolve or are rewired', async () => {
  await withFakeWindow(async ({ posted, answer, provider }) => {
    const pending = provider.get('mcp') as Promise<McpCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'mcp', ok: true, gen: 1 });
    const mcp = (await pending)!;

    const controller = new AbortController();
    const signal = controller.signal;
    let added = 0;
    let removed = 0;
    const origAdd = signal.addEventListener.bind(signal);
    const origRemove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      if (type === 'abort') added += 1;
      return origAdd(type, listener, options);
    }) as typeof signal.addEventListener;
    signal.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
      if (type === 'abort') removed += 1;
      return origRemove(type, listener, options);
    }) as typeof signal.removeEventListener;

    // 1. Settled via cap_r
    const first = mcp.callTool('files', 'read', {}, { signal });
    const firstMsg = posted.filter((m) => m.openArtifacts === 'cap')[0]!;
    answer({ openArtifacts: 'cap_r', id: firstMsg.id, result: { content: [] } });
    await first;
    assert.equal(added, 1);
    assert.equal(removed, 1);

    // 2. Cut via cap_rewired
    const second = mcp.callTool('files', 'read', {}, { signal });
    answer({ openArtifacts: 'cap_rewired', gen: 2 });
    await assert.rejects(second);
    assert.equal(added, 2);
    assert.equal(removed, 2);
  });
});

test('room.self retries after a failed attempt and caches once resolved', async () => {
  await withFakeWindow(async ({ posted, answer, provider }) => {
    const pending = provider.get('room') as Promise<RoomCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'room', ok: true, gen: 1 });
    const room = (await pending)!;

    // First call cut by cap_rewired.
    const failed = room.self();
    answer({ openArtifacts: 'cap_rewired', gen: 2 });
    await assert.rejects(failed);

    // Subsequent call retries on the new generation and caches its resolved id.
    const retried = room.self();
    const calls = posted.filter((m) => m.openArtifacts === 'cap' && m.method === 'self');
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!.gen, 2);
    answer({ openArtifacts: 'cap_r', id: calls[1]!.id, result: 'peer-42' });
    assert.equal(await retried, 'peer-42');
    assert.equal(await room.self(), 'peer-42');
    assert.equal(posted.filter((m) => m.openArtifacts === 'cap' && m.method === 'self').length, 2);
  });
});

test('assets carries the upload limit the Shell grants with it', async () => {
  await withFakeWindow(async ({ answer, provider }) => {
    const pending = provider.get('assets') as Promise<AssetsCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'assets', ok: true, gen: 0, config: { maxBytes: 200 * 1024 * 1024 } });
    assert.equal((await pending)?.maxBytes, 200 * 1024 * 1024);
  });
  await withFakeWindow(async ({ answer, provider }) => {
    const pending = provider.get('assets') as Promise<AssetsCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'assets', ok: true, gen: 0, config: { maxBytes: -1 } });
    assert.equal((await pending)?.maxBytes, undefined, 'a limit that is no positive whole number is left out');
  });
});

test('artifact has info only when the Shell grants it with it, and carries it as a call', async () => {
  await withFakeWindow(async ({ posted, answer, provider }) => {
    const pending = provider.get('artifact') as Promise<ArtifactCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: true, gen: 0, config: { id: 'art_canvas0001', info: true } });
    const artifact = (await pending)!;
    const asked = artifact.info!(['open-artifacts://artifact/art_deck000001']);
    const call = posted.find((m) => m.openArtifacts === 'cap' && m.method === 'info')!;
    assert.deepEqual(call.args, [['open-artifacts://artifact/art_deck000001']]);
    answer({ openArtifacts: 'cap_r', id: call.id, result: { 'open-artifacts://artifact/art_deck000001': { title: 'Deck', type: 'slides' } } });
    assert.equal((await asked)['open-artifacts://artifact/art_deck000001']?.title, 'Deck');
  });
  await withFakeWindow(async ({ answer, provider }) => {
    const pending = provider.get('artifact') as Promise<ArtifactCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: true, gen: 0, config: { id: 'art_canvas0001' } });
    assert.equal((await pending)?.info, undefined);
  });
});

test('artifact has search only when the Shell grants it with it, and carries it as a call', async () => {
  await withFakeWindow(async ({ posted, answer, provider }) => {
    const pending = provider.get('artifact') as Promise<ArtifactCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: true, gen: 0, config: { id: 'art_canvas0001', search: true } });
    const asked = (await pending)!.search!('menu', { cursor: '10' });
    const call = posted.find((m) => m.openArtifacts === 'cap' && m.method === 'search')!;
    assert.deepEqual(call.args, ['menu', { cursor: '10' }]);
    answer({ openArtifacts: 'cap_r', id: call.id, result: { results: [] } });
    assert.deepEqual(await asked, { results: [] });
  });
  await withFakeWindow(async ({ answer, provider }) => {
    const pending = provider.get('artifact') as Promise<ArtifactCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: true, gen: 0, config: { id: 'art_canvas0001', info: true } });
    assert.equal((await pending)?.search, undefined);
  });
});

test('artifact takes pictures only when the Shell grants it, leaves the signal behind and stops the call with it', async () => {
  await withFakeWindow(async ({ posted, answer, provider }) => {
    const pending = provider.get('artifact') as Promise<ArtifactCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: true, gen: 0, config: { id: 'art_canvas0001', picture: true } });
    const artifact = (await pending)!;
    const link = 'open-artifacts://artifact/art_board00001';
    const taken = artifact.picture!(link, { width: 960, height: 540, scale: 1.5, timeoutMs: 9000, signal: new AbortController().signal });
    const call = posted.find((m) => m.openArtifacts === 'cap' && m.method === 'picture')!;
    assert.deepEqual(call.args, [link, { width: 960, height: 540, scale: 1.5, timeoutMs: 9000 }]);
    const png = new Blob(['png'], { type: 'image/png' });
    answer({ openArtifacts: 'cap_r', id: call.id, result: png });
    assert.equal(await taken, png);

    const leaving = new AbortController();
    const left = artifact.picture!(link, { width: 960, height: 540, signal: leaving.signal });
    leaving.abort(new Error('no longer needed'));
    await assert.rejects(left, /no longer needed/);
  });
  await withFakeWindow(async ({ answer, provider }) => {
    const pending = provider.get('artifact') as Promise<ArtifactCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: true, gen: 0, config: { id: 'art_canvas0001', search: true } });
    assert.equal((await pending)?.picture, undefined);
  });
});

test('artifact tells whether people from outside are on it only when the Shell grants it, and hears it change', async () => {
  await withFakeWindow(async ({ posted, answer, provider }) => {
    const pending = provider.get('artifact') as Promise<ArtifactCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: true, gen: 0, config: { id: 'art_board00001', outsiders: true } });
    const artifact = (await pending)!;
    const asked = artifact.outsiders!();
    const call = posted.find((m) => m.openArtifacts === 'cap' && m.method === 'outsiders')!;
    answer({ openArtifacts: 'cap_r', id: call.id, result: false });
    assert.equal(await asked, false);
    const heard: boolean[] = [];
    const stop = artifact.onOutsiders!((outsiders) => heard.push(outsiders));
    answer({ openArtifacts: 'cap_ev', cap: 'artifact', event: 'outsiders', data: true });
    stop();
    answer({ openArtifacts: 'cap_ev', cap: 'artifact', event: 'outsiders', data: false });
    assert.deepEqual(heard, [true]);
  });
  await withFakeWindow(async ({ answer, provider }) => {
    const pending = provider.get('artifact') as Promise<ArtifactCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: true, gen: 0, config: { id: 'art_board00001' } });
    const artifact = await pending;
    assert.equal(artifact?.outsiders, undefined);
    assert.equal(artifact?.onOutsiders, undefined);
  });
});

// #193: a design or deck opened in the Shell never showed whether its design system's copy was behind.
test('artifact compares a design system copy when the Shell grants it, as a call', async () => {
  await withFakeWindow(async ({ posted, answer, provider }) => {
    const pending = provider.get('artifact') as Promise<ArtifactCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: true, gen: 0, config: { id: 'art_canvas0001', systemCopy: true } });
    const artifact = (await pending)!;
    const asked = artifact.systemCopy!('acme', 'status');
    const call = posted.find((m) => m.openArtifacts === 'cap' && m.method === 'systemCopy')!;
    assert.deepEqual(call.args, ['acme', 'status']);
    answer({ openArtifacts: 'cap_r', id: call.id, result: { state: 'behind', changed: 1, removed: 0 } });
    assert.equal((await asked).state, 'behind');
    const turned = artifact.systemCopy!('acme', 'auto-on');
    const on = posted.filter((m) => m.openArtifacts === 'cap' && m.method === 'systemCopy').at(-1)!;
    assert.deepEqual(on.args, ['acme', 'auto-on']);
    answer({ openArtifacts: 'cap_r', id: on.id, result: { state: 'current', changed: 0, removed: 0, auto: { on: true, may: true } } });
    assert.equal((await turned).auto?.on, true);
  });
  await withFakeWindow(async ({ answer, provider }) => {
    const pending = provider.get('artifact') as Promise<ArtifactCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'artifact', ok: true, gen: 0, config: { id: 'art_canvas0001' } });
    assert.equal((await pending)?.systemCopy, undefined);
  });
});

test('history carries a version\u2019s name and note to the Shell', async () => {
  await withFakeWindow(async ({ posted, answer, provider }) => {
    const pending = provider.get('history') as Promise<HistoryCapability | null>;
    answer({ openArtifacts: 'cap_grant', cap: 'history', ok: true, gen: 0 });
    const history = (await pending)!;
    const done = [history.rename(3, 'Board review'), history.note(3, 'Shown on Monday')];
    const calls = posted.filter((m) => m.openArtifacts === 'cap');
    assert.deepEqual(calls.map(({ method, args }) => [method, args]), [['rename', [3, 'Board review']], ['note', [3, 'Shown on Monday']]]);
    for (const { id } of calls) answer({ openArtifacts: 'cap_r', id, result: undefined });
    await Promise.all(done);
  });
});

test('validByteLimit takes positive whole numbers only', () => {
  assert.deepEqual([1, 200 * 1024 * 1024, 0, -5, 1.5, Number.NaN, '20', undefined].map(validByteLimit), [true, true, false, false, false, false, false, false]);
});
