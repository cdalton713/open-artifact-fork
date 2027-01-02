/**
 * `sample` on a site, run in the viewer's browser (`lib/browser-models.ts`, `lib/site-models.ts`): what the browser
 * keeps (versioned, tolerant of a bad value, read again on another tab's write, in memory where it cannot be kept), the
 * endpoints a site takes, and the gateway against a fake model: a key never listed, "this tab only" never saved, the
 * consent ask, a streamed answer and a tool round, the usage records, a reload keeping it all, forgetting the keys, and
 * a test that cannot reach its endpoint saying why in words of its own.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it, test } from 'node:test';
import { startFakeModel, type FakeModelServer } from '@openartifactsai/model-gateway/testing';
import type { GrantAskEvent, SampleLibraryEvent, SampleUsageRecord } from '@openartifactsai/protocol';
import type { SampleProgressEvent } from '@openartifactsai/runtime';
import { BrowserModels, type BrowserProviderView } from '../src/lib/browser-models.ts';
import { JsonStore, USAGE_KEPT, USAGE_REFUSALS_KEPT, USAGE_TODAY_KEPT, mergeUsage, type StorageEvents } from '../src/lib/browser-storage.ts';
import {
  ANON_ACCOUNT,
  SITE_KEYS,
  accountOf,
  forgetSiteKeys,
  isPrivateHost,
  reachProblemOf,
  siteEndpointProblem,
  siteModelsOf,
  siteSampleOf,
  type KeyValueStorage,
} from '../src/lib/site-models.ts';

/** A `localStorage` of a Map; `broken` throws on every write. */
function memoryStorage(broken = false): KeyValueStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      if (broken) throw new Error('QuotaExceededError');
      map.set(key, value);
    },
    removeItem: (key) => void map.delete(key),
  };
}

/** A window's `storage` events, fired by hand. */
function storageEvents(): StorageEvents & { fire(key: string | null): void } {
  const listeners = new Set<(event: { key: string | null }) => void>();
  return {
    addEventListener: ((_type: string, listener: (event: { key: string | null }) => void) => listeners.add(listener)) as never,
    removeEventListener: ((_type: string, listener: (event: { key: string | null }) => void) => listeners.delete(listener)) as never,
    fire: (key) => {
      for (const listener of [...listeners]) listener({ key });
    },
  };
}

const SITE = 'https://artifacts.example.com';

test('cloud.sample and the account: viewer-key or nothing; the user id, else anon', () => {
  assert.equal(siteSampleOf(undefined), null);
  assert.equal(siteSampleOf({ mode: 'off' }), null);
  assert.deepEqual(siteSampleOf({ mode: 'viewer-key' }), { mode: 'viewer-key' });
  assert.deepEqual(siteSampleOf({ mode: 'viewer-key', endpoints: ['https://a.example.com', 'javascript:x', 3, 'https://b.example.com/path'] }), { mode: 'viewer-key', endpoints: ['https://a.example.com'] });
  assert.equal(accountOf(null), ANON_ACCOUNT);
  assert.equal(accountOf({ id: 'usr_1' }), 'usr_1');
  assert.equal(siteModelsOf(null, SITE), null);
  assert.equal(siteModelsOf({ user: null }, SITE), null);
  assert.deepEqual(siteModelsOf({ user: { id: 'usr_1' }, sample: { mode: 'viewer-key' } }, SITE), { account: 'usr_1', config: { mode: 'viewer-key' }, origin: SITE });
});

test('endpoints: the list when there is one, else https (http on this computer, or on an http site)', () => {
  const any = { mode: 'viewer-key' as const };
  assert.equal(siteEndpointProblem('https://api.openai.com/v1', any, SITE), null);
  assert.equal(siteEndpointProblem('http://127.0.0.1:11434/v1', any, SITE), null);
  assert.equal(siteEndpointProblem('http://models.example.com/v1', any, SITE), 'endpoint_needs_https');
  assert.equal(siteEndpointProblem('http://models.example.com/v1', any, 'http://localhost:4900'), null);
  assert.equal(siteEndpointProblem('ftp://x', any, SITE), 'endpoint_bad');
  assert.equal(siteEndpointProblem('not a url', any, SITE), 'endpoint_bad');
  const listed = { mode: 'viewer-key' as const, endpoints: ['https://api.anthropic.com'] };
  assert.equal(siteEndpointProblem('https://api.anthropic.com/v1', listed, SITE), null);
  assert.equal(siteEndpointProblem('https://api.openai.com/v1', listed, SITE), 'endpoint_not_allowed');
  assert.equal(siteEndpointProblem('http://127.0.0.1:11434/v1', listed, SITE), 'endpoint_not_allowed');
});

test('a public site asking a private address is told apart from a refusal', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]', '10.0.0.2', '192.168.1.4', '172.20.0.1', 'box.local', 'fd12:3456::1']) assert.ok(isPrivateHost(host), host);
  for (const host of ['api.openai.com', '8.8.8.8', '172.32.0.1']) assert.equal(isPrivateHost(host), false, host);
  assert.equal(reachProblemOf('http://127.0.0.1:11434/v1', SITE), 'private');
  assert.equal(reachProblemOf('https://api.example.com/v1', SITE), 'blocked');
  assert.equal(reachProblemOf('http://127.0.0.1:11434/v1', 'http://localhost:4900'), 'blocked');
});

test("stored usage: a page's refusals never push out a real call's record, and a counted refusal keeps its count", () => {
  const at = (i: number): string => new Date(Date.parse('2026-11-28T00:00:00Z') + i * 1000).toISOString();
  const call = (i: number): SampleUsageRecord => ({ at: at(i), artifactId: 'art_x', provider: 'p', model: 'm', tokens: 'exact', input: 1, output: 1, ms: 1, code: 'ok', rounds: 1 });
  const refusal = (i: number, count = 1): SampleUsageRecord => ({ at: at(i), artifactId: 'art_x', provider: 'p', tokens: 'unreported', ms: 0, code: 'not_granted', rounds: 0, count });
  const calls = Array.from({ length: 50 }, (_, i) => call(i));
  const refusals = Array.from({ length: USAGE_KEPT + 500 }, (_, i) => refusal(100 + i));
  const merged = mergeUsage(calls, refusals);
  assert.equal(merged.filter((r) => r.code === 'ok').length, 50, 'every call kept');
  assert.equal(merged.filter((r) => r.code === 'not_granted').length, USAGE_REFUSALS_KEPT);
  assert.equal(merged.at(-1)!.at, refusals.at(-1)!.at, 'the newest refusals kept');
  const counted = mergeUsage([refusal(5, 3)], [refusal(5, 9)]);
  assert.deepEqual(counted.map((r) => r.count), [9]);
  assert.deepEqual(mergeUsage([refusal(5, 9)], [refusal(5, 3)]).map((r) => r.count), [9], 'a stale tab never lowers the count');
});

test("stored usage: every call of today is kept past the usual number, and calls of one moment stay as many as they were", () => {
  const noon = new Date(2026, 10, 28, 12).getTime();
  const call = (ms: number): SampleUsageRecord => ({ at: new Date(ms).toISOString(), artifactId: 'art_x', provider: 'p', model: 'm', tokens: 'exact', ms: 1, code: 'ok', rounds: 1, sent: true });
  const today = Array.from({ length: USAGE_KEPT + 300 }, (_, i) => call(noon + i));
  const before = Array.from({ length: 100 }, (_, i) => call(noon - 48 * 3_600_000 + i));
  assert.equal(mergeUsage([...before, ...today], [], noon + 60_000).length, today.length, "today's alone");
  assert.equal(mergeUsage(today, [], noon + 48 * 3_600_000).length, USAGE_KEPT, 'another day: the usual number');
  const flood = Array.from({ length: USAGE_TODAY_KEPT + 50 }, (_, i) => call(noon + i));
  assert.equal(mergeUsage(flood, [], noon + 60_000).length, USAGE_TODAY_KEPT);
  assert.equal(mergeUsage([call(noon), call(noon)], [call(noon), call(noon), call(noon)], noon).length, 3);
  assert.equal(mergeUsage([call(noon), call(noon)], [call(noon)], noon).length, 2);
});

describe('JsonStore', () => {
  const parse = (d: unknown): string[] => (Array.isArray(d) ? d.filter((x): x is string => typeof x === 'string') : []);

  it('writes {v, data}; reads another version or a bad value as empty', () => {
    const storage = memoryStorage();
    const store = new JsonStore('k', { storage, parse, empty: () => [] });
    store.write(['a']);
    assert.deepEqual(JSON.parse(storage.map.get('k')!), { v: 1, data: ['a'] });
    assert.deepEqual(store.read(), ['a']);
    storage.map.set('k', '{not json');
    assert.deepEqual(store.read(), []);
    storage.map.set('k', JSON.stringify({ v: 2, data: ['b'] }));
    assert.deepEqual(store.read(), []);
    storage.map.set('k', JSON.stringify(['c']));
    assert.deepEqual(store.read(), []);
    store.clear();
    assert.equal(storage.map.has('k'), false);
  });

  it('keeps a value in memory when the storage cannot be written, or there is none', () => {
    const broken = new JsonStore('k', { storage: memoryStorage(true), parse, empty: () => [] });
    broken.write(['kept']);
    assert.deepEqual(broken.read(), ['kept']);
    const none = new JsonStore('k', { storage: null, parse, empty: () => [] });
    none.write(['here']);
    assert.deepEqual(none.read(), ['here']);
  });

  it("hears another tab's write of its key (or a clear of everything), not of others", () => {
    const events = storageEvents();
    const store = new JsonStore('k', { storage: memoryStorage(), events, parse, empty: () => [] });
    let heard = 0;
    const stop = store.onChange(() => heard++);
    events.fire('k');
    events.fire('other');
    events.fire(null);
    assert.equal(heard, 2);
    stop();
    events.fire('k');
    assert.equal(heard, 2);
  });
});

describe('BrowserModels against a fake model', () => {
  let fake: FakeModelServer;
  const ARTIFACT = { id: 'art_ask0000001', typeId: 'page', title: 'Ask' };

  before(async () => {
    fake = await startFakeModel();
  });
  after(() => fake.close());

  const make = (storage: KeyValueStorage, options: { account?: string; endpoints?: string[]; fetch?: typeof fetch; events?: StorageEvents } = {}) =>
    new BrowserModels({
      account: options.account ?? 'usr_ada',
      config: options.endpoints ? { mode: 'viewer-key', endpoints: options.endpoints } : { mode: 'viewer-key' },
      // A site on this computer: the fake model's http address is allowed.
      origin: 'http://localhost:4900',
      storage,
      events: options.events ?? null,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  const source = () => ({ kind: 'openai' as const, label: 'Fake', baseUrl: fake.baseUrls.openai, apiKey: 'sk-test-viewer', models: { default: 'fake-1' } });

  /** Runs one call, answering its ask (allow) and its tool round. */
  const run = async (models: BrowserModels, input: string, options: Record<string, unknown> = {}, tools?: (calls: unknown[]) => Array<{ id: string; content: string }>) => {
    const transport = models.transport(ARTIFACT);
    const seen: SampleProgressEvent[] = [];
    const asks: GrantAskEvent[] = [];
    const stopEvents = models.on((event: SampleLibraryEvent) => {
      if (event.type === 'grant/ask') {
        asks.push(event);
        // As a person answers the dialog: later than the ask went out.
        setTimeout(() => models.grantsAnswer({ ask: event.ask, allow: true, provider: event.choices[0]!.provider, scope: 'artifact' }), 5);
      }
    });
    const stop = transport.onEvent(({ event }) => {
      seen.push(event);
      if (event.t === 'tool' && tools) void transport.toolResults('call-1', tools(event.calls));
    });
    try {
      const last = await transport.start('call-1', input, 'default', options as never);
      return { last, seen, asks };
    } finally {
      stop();
      stopEvents();
    }
  };

  it('a source is listed without its key, kept under the account; "this tab only" is never saved', () => {
    const storage = memoryStorage();
    const models = make(storage);
    models.modelsSet({ name: 'fake', provider: source(), makeDefault: true });
    const list = models.modelsList();
    assert.equal(JSON.stringify(list).includes('sk-test-viewer'), false);
    assert.equal(list.default, 'fake');
    assert.deepEqual(list.harnesses, []);
    assert.ok(storage.map.get(SITE_KEYS.models + 'usr_ada')!.includes('sk-test-viewer'));
    models.modelsSet({ name: 'tab', provider: { ...source(), apiKey: 'sk-test-tab' }, tabOnly: true });
    assert.equal((models.modelsList().providers as BrowserProviderView[]).find((p) => p.name === 'tab')?.tabOnly, true);
    assert.equal(storage.map.get(SITE_KEYS.models + 'usr_ada')!.includes('sk-test-tab'), false);
    assert.equal(make(storage).modelsList().providers.some((p) => p.name === 'tab'), false, 'a reload forgets it');
    assert.deepEqual(models.modelsRemove('tab'), { removed: true });
  });

  it('refuses an endpoint the site does not allow, an http endpoint on an https site and a ${ENV} key', () => {
    const listed = make(memoryStorage(), { endpoints: ['https://api.anthropic.com'] });
    assert.throws(() => listed.modelsSet({ name: 'x', provider: source() }), (e: Error & { code?: string }) => e.code === 'invalid_argument' && /api\.anthropic\.com/.test(e.message));
    const https = new BrowserModels({ account: 'a', config: { mode: 'viewer-key' }, origin: 'https://artifacts.example.com', storage: memoryStorage(), events: null });
    assert.throws(() => https.modelsSet({ name: 'x', provider: { ...source(), baseUrl: 'http://models.example.com/v1' } }), (e: Error & { code?: string }) => e.code === 'invalid_argument');
    assert.throws(() => make(memoryStorage()).modelsSet({ name: 'x', provider: { ...source(), apiKey: '${OPENAI_API_KEY}' } }), (e: Error & { code?: string }) => e.code === 'invalid_argument');
  });

  it('asks, then streams the answer from this browser with the viewer\'s key; usage is recorded; a reload keeps it all', async () => {
    const storage = memoryStorage();
    const models = make(storage);
    models.modelsSet({ name: 'fake', provider: source(), makeDefault: true });
    assert.equal(await models.transport(ARTIFACT).readState(), 'none');
    fake.script({ text: ['Hello ', 'there'], usage: { input: 5, output: 2 } });
    const { last, seen, asks } = await run(models, 'Say hello');
    assert.equal(asks.length, 1);
    assert.equal(asks[0]!.artifactId, ARTIFACT.id);
    assert.equal(last.t, 'done', JSON.stringify(last));
    assert.equal((last as { text: string }).text, 'Hello there');
    assert.ok(seen.some((e) => e.t === 'delta'));
    const request = fake.requests.at(-1)!;
    assert.equal(request.headers.authorization, 'Bearer sk-test-viewer');
    const summary = models.usageSummary(ARTIFACT.id).artifacts[0]!;
    assert.ok(summary.today.calls >= 1, JSON.stringify(summary));
    // A new tab of the same account: the permission, the key and the usage are there; no ask this time.
    const again = make(storage);
    assert.equal(await again.transport(ARTIFACT).readState(), 'granted');
    assert.ok(again.usageSummary(ARTIFACT.id).artifacts[0]!.today.calls >= 1);
    fake.script({ text: 'Again' });
    const second = await run(again, 'Once more');
    assert.equal(second.asks.length, 0);
    assert.equal((second.last as { text: string }).text, 'Again');
    // Another account in the same browser has no key and no permission.
    const other = make(storage, { account: 'usr_bob' });
    assert.deepEqual(other.modelsList().providers, []);
    assert.equal(await other.transport(ARTIFACT).readState(), 'none');
  });

  it('a page never searches the web on a site, whatever it asks and wherever the key is good', async () => {
    const official = (input: Parameters<typeof fetch>[0], init?: RequestInit) => fetch(String(input).replace('https://api.openai.com/v1', fake.baseUrls.openai), init);
    const models = make(memoryStorage(), { fetch: official });
    models.modelsSet({ name: 'official', provider: { ...source(), baseUrl: 'https://api.openai.com/v1' }, makeDefault: true });
    const before = fake.requests.length;
    const { last, asks } = await run(models, 'What is new?', { webSearch: true });
    assert.equal((last as { code?: string }).code, 'web_search_unavailable');
    assert.equal(asks.length, 0);
    assert.equal(fake.requests.length, before);
    assert.equal('webSearch' in (await models.transport(ARTIFACT).readLimits()), false);
    fake.script({ text: 'Plain' });
    assert.equal((await run(models, 'Hello')).last.t, 'done');
    assert.equal(fake.requests.at(-1)!.body.tools, undefined);
  });

  it("one hourly budget for every tab: another tab's call counts here once its write is heard", async () => {
    const storage = memoryStorage();
    const events = storageEvents();
    const one = make(storage, { events });
    one.modelsSet({ name: 'fake', provider: source(), makeDefault: true });
    const two = make(storage, { events });
    const since = Date.now() - 3_600_000;
    assert.equal(two.limiter.counter.count(ARTIFACT.id, since), 0);
    fake.script({ text: 'Hi' });
    const { last } = await run(one, 'Hi');
    assert.equal(last.t, 'done', JSON.stringify(last));
    assert.equal(two.limiter.counter.count(ARTIFACT.id, since), 0, 'not heard yet');
    events.fire(SITE_KEYS.usage + 'usr_ada');
    assert.equal(two.limiter.counter.count(ARTIFACT.id, since), 1);
    assert.equal(one.limiter.counter.count(ARTIFACT.id, since), 1, 'the call counts once where it ran');
  });

  it("a source's daily limit: every artifact and tab counts, past it nothing is sent; a reference to a key store is no key", async () => {
    const storage = memoryStorage();
    const events = storageEvents();
    const one = make(storage, { events });
    one.modelsSet({ name: 'fake', provider: source(), makeDefault: true, limits: { perSourcePerDay: 2 } });
    assert.deepEqual([one.modelsList().limits.perSourcePerDay, one.modelsList().providers[0]!.day], [2, { calls: 0, limit: 2 }]);
    fake.script({ text: 'a' }, { text: 'b' });
    assert.equal((await run(one, 'one')).last.t, 'done');
    const two = make(storage, { events });
    assert.equal((await run(two, 'two')).last.t, 'done');
    events.fire(SITE_KEYS.usage + 'usr_ada');
    assert.deepEqual(one.modelsList().providers[0]!.day, { calls: 2, limit: 2 });
    const before = fake.requests.length;
    for (const models of [one, two, make(storage)]) {
      const { last } = await run(models, 'three');
      assert.deepEqual([last.t, (last as { code?: string }).code], ['error', 'rate_limited']);
      assert.match((last as { message: string }).message, /for today.*Settings/);
    }
    assert.equal(fake.requests.length, before);
    one.modelsSet({ limits: { perSourcePerDay: 0 } });
    fake.script({ text: 'c' });
    assert.equal((await run(one, 'four')).last.t, 'done');
    assert.throws(() => one.modelsSet({ name: 'ref', provider: { ...source(), apiKey: 'oskey:00ff#wxyz' } }), (e: Error & { code?: string }) => e.code === 'invalid_argument');
    assert.equal(one.modelsList().keys, undefined, 'a site keeps no key: there is nothing to say of a key store');
  });

  it('runs a tool round through the caller', async () => {
    const storage = memoryStorage();
    const models = make(storage);
    models.modelsSet({ name: 'fake', provider: source(), makeDefault: true });
    fake.script({ toolCalls: [{ id: 't1', name: 'count', input: {} }] }, { text: 'There are 3.' });
    const { last, seen } = await run(models, 'How many?', { tools: [{ name: 'count', description: 'Counts.' }] }, () => [{ id: 't1', content: '3' }]);
    assert.equal(last.t, 'done', JSON.stringify(last));
    assert.equal((last as { text: string }).text, 'There are 3.');
    assert.ok(seen.some((e) => e.t === 'tool'));
  });

  it('forgetting the keys drops the sources; the permission and usage stay', async () => {
    const storage = memoryStorage();
    const models = make(storage);
    models.modelsSet({ name: 'fake', provider: source(), makeDefault: true });
    fake.script({ text: 'ok' });
    await run(models, 'hi');
    models.forgetKeys();
    assert.deepEqual(models.modelsList().providers, []);
    assert.ok(storage.map.has(SITE_KEYS.grants + 'usr_ada'));
    assert.ok(storage.map.has(SITE_KEYS.usage + 'usr_ada'));
    // Signing out does the same without the gateway.
    const other = make(storage);
    other.modelsSet({ name: 'fake', provider: source() });
    forgetSiteKeys('usr_ada', storage);
    assert.equal(storage.map.has(SITE_KEYS.models + 'usr_ada'), false);
    assert.ok(storage.map.has(SITE_KEYS.grants + 'usr_ada'));
  });

  it('a test that cannot reach its endpoint names a refused origin and an unreachable host', async () => {
    const failing = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    const blocked = new BrowserModels({ account: 'a', config: { mode: 'viewer-key' }, origin: 'https://artifacts.example.com', storage: memoryStorage(), events: null, fetch: failing });
    const one = await blocked.modelsTest({ provider: { ...source(), baseUrl: 'https://models.example.com/v1' } });
    assert.equal(one.ok, false);
    assert.match(one.message ?? '', /models\.example\.com/);
    assert.match(one.message ?? '', /https:\/\/artifacts\.example\.com/);
    const local = await blocked.modelsTest({ provider: { ...source(), baseUrl: 'http://127.0.0.1:11434/v1' } });
    assert.equal(local.ok, false);
    assert.match(local.message ?? '', /127\.0\.0\.1:11434/);
    assert.notEqual(local.message, one.message);
    // A source the fake answers passes.
    assert.equal((await make(memoryStorage()).modelsTest({ provider: source() })).ok, true);
  });
});
