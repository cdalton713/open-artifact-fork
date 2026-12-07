/**
 * The pieces a browser runs as the daemon does (`sources.ts`, `grants.ts`, `usage.ts`, `consent.ts`), and the fake
 * model's CORS answers a browser test needs.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SampleUsageRecord } from '@openartifactsai/protocol';
import { ConsentHost, UsageBook, allowGrant, applyModelsSet, providerView, removeSource, revokeGrant, testSource } from '../src/index.ts';
import { startFakeModel } from '../testing/fake-model.ts';

const SOURCE = { kind: 'openai' as const, apiKey: 'sk-test-1', models: { default: 'm' } };

test('a source set and removed; its view never carries the key', () => {
  const { models } = applyModelsSet({ providers: {} }, { name: 'mine', provider: SOURCE, makeDefault: true });
  assert.equal(models.default, 'mine');
  assert.equal(JSON.stringify(providerView('mine', models.providers.mine!)).includes('sk-test-1'), false);
  assert.deepEqual(removeSource(models, 'mine')?.providers, {});
  assert.equal(removeSource(models, 'other'), null);
});

test('a permission recorded in each tier and taken back', () => {
  const target = { artifactId: 'art_x', typeId: 'page' };
  let file = allowGrant({}, 'artifact', target, 'mine', true, 't');
  assert.deepEqual(file.artifacts?.art_x?.sample, { provider: 'mine', images: true, at: 't' });
  file = allowGrant(file, 'type', target, 'mine', false, 't');
  assert.ok(file.types?.page?.sample);
  const back = revokeGrant(file, { scope: 'artifact', artifactId: 'art_x' }, 't');
  assert.equal(back?.artifacts?.art_x?.sample, undefined);
  assert.equal(revokeGrant({}, { scope: 'all' }), null);
});

test('a usage book keeps where its subclass says', () => {
  const kept: SampleUsageRecord[] = [];
  class Kept extends UsageBook {
    protected override keep(record: SampleUsageRecord): void {
      kept.push(record);
    }
  }
  const book = new Kept({ now: () => Date.parse('2026-11-28T12:00:00Z') });
  book.append({ artifactId: 'art_x', at: '2026-11-28T12:00:00.000Z', provider: 'mine', model: 'm', input: 3, output: 2 } as SampleUsageRecord);
  assert.equal(book.today('art_x').calls, 1);
  assert.equal(kept.length, 1);
});

test('consent asks with the id its owner makes', async () => {
  const asks: string[] = [];
  const host = new ConsentHost({
    grants: { lookup: () => ({ state: 'none' }) as never, allow: () => {} },
    keyChoices: () => ({ choices: [] }),
    sourceOf: () => null,
    harnessChoices: () => [],
    used: () => false,
    emit: (event) => asks.push((event as { ask: string }).ask),
    shellShowing: () => true,
    shellUrl: () => 'https://a.example.com',
    started: () => {},
    record: () => {},
    log: () => {},
    newId: () => 'fixed',
  });
  const abort = new AbortController();
  const waiting = host.authorize({ artifactId: 'art_x', typeId: 'page', imagesDeclared: false, view: 'v', title: 'T' } as never, { images: false }, () => {}, abort.signal);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(asks, ['ask_fixed']);
  abort.abort();
  await assert.rejects(waiting);
});

test("the fake model answers a browser's preflight, or refuses an origin it does not list", async () => {
  const open = await startFakeModel();
  const listed = await startFakeModel({ cors: { origins: ['https://ok.example.com'] } });
  try {
    const preflight = (url: string, origin: string) =>
      fetch(`${url}/v1/chat/completions`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type', 'access-control-request-private-network': 'true' } });
    const ok = await preflight(open.url, 'https://any.example.com');
    assert.ok(['*', 'https://any.example.com'].includes(ok.headers.get('access-control-allow-origin') ?? ''));
    assert.equal(ok.headers.get('access-control-allow-private-network'), 'true');
    assert.equal(open.preflights.length, 1);
    assert.equal(open.preflights[0]!.headers.origin, 'https://any.example.com');
    assert.equal((await preflight(listed.url, 'https://evil.example.com')).headers.get('access-control-allow-origin'), null);
    assert.equal((await preflight(listed.url, 'https://ok.example.com')).headers.get('access-control-allow-origin') !== null, true);
    // A connection test from a browser whose request never arrives says why, in the words given.
    const failing = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    const result = await testSource({ ...SOURCE, baseUrl: 'https://models.example.com/v1' }, { fetch: failing, reach: (url) => `refused: ${new URL(url).host}` });
    assert.equal(result.ok, false);
    assert.match(result.message ?? '', /refused: models\.example\.com/);
    assert.equal(result.status, undefined);
  } finally {
    await open.close();
    await listed.close();
  }
});
