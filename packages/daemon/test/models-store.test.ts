/**
 * The local halves of a page's `sample` calls, without a daemon: `models.json` (where it is, 0600, `${ENV}` keys, views
 * that never carry a key, `models.set` keeping a key), `grants.json` (the three tiers, "not this page", revoke, a
 * deleted artifact's entry), the usage log (records, summaries, the limiter's hourly counts) and the consent throttle
 * (the cooldown after a closed dialog, the cap per artifact), with refusals folded per minute and old records into sums.
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { SAMPLE_CONSENT_COOLDOWN_MS, type GrantAskEvent, type SampleLibraryEvent, type SampleUsageRecord } from '@openartifactsai/protocol';
import { createKeyProvider, SampleFailure } from '@openartifactsai/model-gateway';
import { applyModelsSet, keyOf, limitsOf, modelsFile, providerFrom, providerView, readModels, writeModels } from '../src/models/config.ts';
import { ConsentHost, type DaemonCallContext } from '../src/models/consent.ts';
import { GrantStore } from '../src/models/grants.ts';
import { UsageLog, tookTurn } from '../src/models/usage.ts';
import { UsageBook, compactUsage } from '@openartifactsai/model-gateway';

/** Windows keeps no POSIX permission bits: a file there reads back 0666 whatever it was written with. */
const POSIX_MODES = process.platform !== 'win32';

test('models.json: beside settings.json, or where OPEN_ARTIFACTS_MODELS says', () => {
  assert.equal(modelsFile({ OPEN_ARTIFACTS_HOME: TEST_HOME }), join(TEST_HOME, 'models.json'));
  assert.equal(modelsFile({ OPEN_ARTIFACTS_MODELS: '/tmp/elsewhere/m.json' }), resolve('/tmp/elsewhere/m.json'));
});

test('models.json is written 0600, unusable entries are left out, and limits default', () => {
  const file = join(tempDir(), 'models.json');
  writeModels({ default: 'a', providers: { a: { kind: 'openai', apiKey: 'sk-literal-0123456789', models: { default: 'm' } } } }, file);
  if (POSIX_MODES) assert.equal(statSync(file).mode & 0o777, 0o600);
  writeFileSync(file, JSON.stringify({ providers: { ok: { kind: 'gemini', models: { default: 'g' } }, bad: { kind: 'nope', models: { default: 'x' } }, 'harness:x': { kind: 'openai', models: { default: 'x' } } } }));
  const read = readModels(file);
  assert.deepEqual(Object.keys(read.providers), ['ok']);
  assert.deepEqual(limitsOf(read), { perArtifactPerHour: 60, maxOutputTokens: 16000, perSourcePerDay: 500 });
});

test('a key is a literal or ${ENV}; a view shows the last four characters or the variable, never the key', () => {
  const literal = { kind: 'openai' as const, apiKey: 'sk-secret-abcdefgh1234', models: { default: 'm' } };
  const fromEnv = { kind: 'anthropic' as const, apiKey: '${TEST_MODEL_KEY}', models: { default: 'm' } };
  assert.equal(keyOf(literal), 'sk-secret-abcdefgh1234');
  assert.equal(keyOf(fromEnv, { TEST_MODEL_KEY: 'from-env' }), 'from-env');
  assert.equal(keyOf(fromEnv, {}), undefined);
  const view = providerView('work', literal, {});
  assert.equal(view.keyHint, '1234');
  assert.equal(view.hasKey, true);
  assert.ok(!JSON.stringify(view).includes('sk-secret'));
  assert.equal(view.host, 'api.openai.com');
  assert.deepEqual(providerView('c', fromEnv, { TEST_MODEL_KEY: 'x' }).keyEnv, { name: 'TEST_MODEL_KEY', set: true });
  assert.deepEqual(providerView('c', fromEnv, {}).keyEnv, { name: 'TEST_MODEL_KEY', set: false });
  assert.equal(providerView('c', fromEnv, {}).keyHint, undefined);
});

test('models.set: a source without apiKey keeps its key, an empty one clears it; makeDefault and limits', () => {
  const start = { providers: { w: { kind: 'openai' as const, apiKey: 'sk-keep-me-0000', models: { default: 'm' } } } };
  const kept = applyModelsSet(start, { name: 'w', provider: { kind: 'openai', models: { default: 'n' } }, makeDefault: true, limits: { perArtifactPerHour: 5 } });
  assert.equal(kept.models.providers.w!.apiKey, 'sk-keep-me-0000');
  assert.equal(kept.models.providers.w!.models.default, 'n');
  assert.equal(kept.models.default, 'w');
  assert.equal(limitsOf(kept.models).perArtifactPerHour, 5);
  assert.ok(!kept.said.join(' ').includes('sk-keep-me'), 'the audit words never carry the key');
  const cleared = applyModelsSet(start, { name: 'w', provider: { kind: 'openai', apiKey: '', models: { default: 'm' } } });
  assert.equal(cleared.models.providers.w!.apiKey, undefined);
  assert.throws(() => applyModelsSet(start, { name: 'harness:x', provider: { kind: 'openai', models: { default: 'm' } } }), /name/);
  assert.throws(() => applyModelsSet(start, { name: 'x', provider: { kind: 'openai', models: { default: '' } } }), /models\.default/);
  // "Fetch models": no model typed yet.
  assert.equal(providerFrom({ kind: 'openai', models: { default: '' } }, { modelsOptional: true }).models.default, '');
});

test('grants.json: artifact → type → all, a denial wins, images ask again, revoke and forget', () => {
  const grants = new GrantStore(join(tempDir(), 'grants.json'));
  assert.deepEqual(grants.lookup('art_a', 'sheets', false), { state: 'none' });
  grants.allow('all', { artifactId: 'art_a', typeId: 'sheets' }, 'p-all', false);
  if (POSIX_MODES) assert.equal(statSync(grants.file).mode & 0o777, 0o600);
  assert.equal((grants.lookup('art_a', 'sheets', false) as { scope: string }).scope, 'all');
  grants.allow('type', { artifactId: 'art_a', typeId: 'sheets' }, 'p-type', false);
  assert.equal((grants.lookup('art_a', 'sheets', false) as { grant: { provider: string } }).grant.provider, 'p-type');
  assert.equal((grants.lookup('art_b', 'docs', false) as { grant: { provider: string } }).grant.provider, 'p-all');
  grants.allow('artifact', { artifactId: 'art_a', typeId: 'sheets' }, 'p-own', false);
  assert.equal((grants.lookup('art_a', 'sheets', false) as { grant: { provider: string } }).grant.provider, 'p-own');
  // Allowed without images, the page now declares them: the type's permission governs (it covers images).
  assert.equal((grants.lookup('art_a', 'sheets', true) as { scope: string }).scope, 'type');
  assert.equal(grants.revoke({ scope: 'artifact', artifactId: 'art_a', deny: true }), true);
  assert.equal(grants.lookup('art_a', 'sheets', false).state, 'denied');
  assert.equal(grants.revoke({ scope: 'artifact', artifactId: 'art_a' }), true);
  assert.equal((grants.lookup('art_a', 'sheets', false) as { scope: string }).scope, 'type');
  assert.equal(grants.revoke({ scope: 'type', typeId: 'sheets' }), true);
  assert.equal(grants.revoke({ scope: 'all' }), true);
  assert.equal(grants.revoke({ scope: 'all' }), false);
  assert.deepEqual(grants.lookup('art_a', 'sheets', false), { state: 'none' });
  grants.allow('artifact', { artifactId: 'art_c', typeId: 'page' }, 'p', true);
  assert.equal(grants.forget('art_c'), true);
  assert.equal(grants.read().artifacts?.art_c, undefined);
  assert.equal(grants.forget('art_c'), false);
});

const record = (fields: Partial<SampleUsageRecord>): SampleUsageRecord => ({ at: new Date().toISOString(), artifactId: 'art_u', provider: 'p', tokens: 'exact', input: 10, output: 5, ms: 3, code: 'ok', rounds: 1, ...fields });

test('usage: one line per call, summaries by period, and the hourly counts start from the file', () => {
  const file = join(tempDir(), 'usage', 'models.jsonl');
  const now = Date.now();
  const log = new UsageLog({ file, now: () => now });
  log.append(record({ at: new Date(now - 10 * 60_000).toISOString() }));
  log.append(record({ at: new Date(now - 2 * 3_600_000).toISOString() }));
  log.append(record({ code: 'rate_limited', tokens: 'unreported', input: undefined, output: undefined }));
  log.append(record({ cached: true, tokens: 'unreported', input: undefined, output: undefined }));
  log.append(record({ artifactId: 'art_v', tokens: 'estimated', at: new Date(now + 1000).toISOString() }));
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 4, 'the refused call is written when its minute is over');
  log.close();
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 5);
  if (POSIX_MODES) assert.equal(statSync(file).mode & 0o777, 0o600);
  const again = new UsageLog({ file, now: () => now });
  assert.equal(again.records().length, 5);
  const [u] = again.summary(() => ({ calls: 7, limit: 60 }), 'art_u');
  assert.equal(u!.total.calls, 4);
  assert.equal(u!.total.input, 20);
  assert.equal(u!.total.unreported, 1, 'the cached call reported nothing because it spent nothing: not counted');
  assert.deepEqual(u!.total.unreportedBy, ['p'], 'whose calls reported nothing, each source once');
  assert.deepEqual(u!.hour, { calls: 7, limit: 60 });
  assert.ok(u!.recent.length === 4 && Date.parse(u!.recent[0]!.at) >= Date.parse(u!.recent[1]!.at));
  assert.equal(again.summary(() => ({ calls: 0, limit: 60 })).length, 2);
  assert.equal(again.summary(() => ({ calls: 0, limit: 60 }))[0]!.artifactId, 'art_v', 'the newest first');
  assert.equal(again.today('art_v').estimated, 1);
  // The hour: the call 10 minutes ago; not the one 2 hours ago, the refused one or the cached one.
  assert.equal(tookTurn(record({ cached: true })), false);
  const counter = again.counter();
  assert.equal(counter.count('art_u', now - 3_600_000), 1);
  counter.add('art_u', now);
  assert.equal(counter.count('art_u', now - 3_600_000), 2);
});

// 2026-11-30: the newest calls followed the file, where a refusal is written once its minute is over, so a refusal
// came before a call made after it (CI failed the test above whenever the two records were a millisecond apart).
test('usage: the newest calls go by when they were made, a refusal written later included', () => {
  const file = join(tempDir(), 'usage', 'models.jsonl');
  const now = Date.parse('2026-11-30T12:00:05Z');
  const log = new UsageLog({ file, now: () => now });
  log.append(record({ at: new Date(now).toISOString(), code: 'rate_limited', tokens: 'unreported', input: undefined, output: undefined, rounds: 0 }));
  log.append(record({ at: new Date(now + 2).toISOString(), cached: true, tokens: 'unreported', input: undefined, output: undefined }));
  log.append(record({ at: new Date(now + 5).toISOString() }));
  log.close();
  const order = (book: UsageLog): string[] => book.summary(() => ({ calls: 0, limit: 60 }), 'art_u')[0]!.recent.map((r) => r.at);
  const expected = [now + 5, now + 2, now].map((t) => new Date(t).toISOString());
  assert.deepEqual(order(new UsageLog({ file, now: () => now })), expected, 'read back from the file');
  assert.deepEqual(order(log), expected, 'in the book that wrote them');
});

test('usage: refusals are one record per artifact, code and minute with a count, written when the minute is over', () => {
  const file = join(tempDir(), 'usage', 'models.jsonl');
  let now = Date.parse('2026-11-28T12:00:05Z');
  const log = new UsageLog({ file, now: () => now });
  const refusal = (code: SampleUsageRecord['code']): SampleUsageRecord => record({ at: new Date(now).toISOString(), code, tokens: 'unreported', input: undefined, output: undefined, rounds: 0 });
  for (let i = 0; i < 500; i++) log.append(refusal('not_granted'));
  for (let i = 0; i < 3; i++) log.append(refusal('rate_limited'));
  log.append(record({ at: new Date(now).toISOString() }));
  // Nothing of the refusals is written while their minute counts; the real call is.
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 1);
  const list = log.records();
  assert.equal(list.length, 3, 'one call and one record per refusal code');
  assert.equal(list.find((r) => r.code === 'not_granted')!.count, 500);
  assert.equal(list.find((r) => r.code === 'rate_limited')!.count, 3);
  const [summary] = log.summary(() => ({ calls: 0, limit: 60 }), 'art_u');
  assert.equal(summary!.total.calls, 1 + 3, 'a refusal by the person counts no call; a rate-limited one counts each time');
  now += 60_000;
  log.append(refusal('not_granted'));
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as SampleUsageRecord);
  assert.equal(lines.length, 3, 'the minute over: both refusal records are written');
  assert.equal(lines.find((r) => r.code === 'not_granted')!.count, 500);
  log.close();
  const written = readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(written.length, 4, 'close writes the record still counting');
  assert.equal(new UsageLog({ file, now: () => now }).records().length, 4);
});

test('usage: old records and records past the cap are folded into sums, the file is rewritten, and totals stay', () => {
  const file = join(tempDir(), 'usage', 'models.jsonl');
  const now = Date.parse('2026-11-28T12:00:00Z');
  const day = 86_400_000;
  const lines: SampleUsageRecord[] = [];
  for (let i = 0; i < 30; i++) lines.push(record({ at: new Date(now - (500 + i) * day).toISOString(), input: 1, output: 2 }));
  lines.push(record({ at: new Date(now - 450 * day).toISOString(), code: 'not_granted', tokens: 'unreported', input: undefined, output: undefined }));
  lines.push(record({ at: new Date(now - 2 * day).toISOString(), input: 7, output: 1 }));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const log = new UsageLog({ file, now: () => now });
  const [s] = log.summary(() => ({ calls: 0, limit: 60 }), 'art_u');
  assert.equal(s!.total.calls, 31);
  assert.equal(s!.total.input, 37);
  assert.equal(s!.total.output, 61);
  assert.equal(s!.recent.length, 1, 'a sum is not a call to list');
  const rewritten = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as SampleUsageRecord);
  assert.equal(rewritten.length, 2, 'one sum for the old calls (the old refusal dropped) and the recent call');
  assert.equal(rewritten[0]!.aggregate, true);
  assert.equal(rewritten[0]!.count, 30);
  assert.equal(log.counter().count('art_u', 0), 1, 'a sum never counts toward the hour');
  log.close();
  // Past the cap: the oldest fold into one sum per day; today, the month and the total do not change.
  const many: SampleUsageRecord[] = [];
  for (let i = 0; i < 100; i++) many.push(record({ at: new Date(now - (i % 5) * day - i * 1000).toISOString() }));
  const folded = compactUsage(many, now, { maxRecords: 50 });
  assert.ok(folded.length <= 50);
  const book = new (class extends UsageBook {
    protected override load(): SampleUsageRecord[] {
      return folded;
    }
  })({ now: () => now });
  const plain = new (class extends UsageBook {
    protected override load(): SampleUsageRecord[] {
      return many;
    }
  })({ now: () => now });
  const [a] = book.summary(() => ({ calls: 0, limit: 60 }), 'art_u');
  const [b] = plain.summary(() => ({ calls: 0, limit: 60 }), 'art_u');
  assert.deepEqual([a!.today, a!.month, a!.total], [b!.today, b!.month, b!.total]);
});

test('usage: the hourly count is read from the records, so another process\'s calls count once reloaded', () => {
  const file = join(tempDir(), 'usage', 'models.jsonl');
  const now = Date.now();
  const one = new UsageLog({ file, now: () => now });
  const two = new UsageLog({ file, now: () => now });
  const counter = one.counter();
  counter.add('art_u', now);
  assert.equal(counter.count('art_u', now - 3_600_000), 1, 'a turn taken, its call still running');
  one.append(record({ at: new Date(now).toISOString() }));
  assert.equal(counter.count('art_u', now - 3_600_000), 1, 'the record replaces the turn: not counted twice');
  two.append(record({ at: new Date(now).toISOString() }));
  two.append(record({ at: new Date(now).toISOString() }));
  one.reload();
  assert.equal(counter.count('art_u', now - 3_600_000), 3);
  one.close();
  two.close();
});

test('consent: a closed dialog holds off another for the cooldown, and an artifact closed twice asks no more in any view', async () => {
  let now = 1_000_000;
  const events: SampleLibraryEvent[] = [];
  const grants = new GrantStore(join(tempDir(), 'grants.json'));
  const provider = createKeyProvider('openai', { baseUrl: 'http://127.0.0.1:9/v1', models: { default: 'm' } });
  const host = new ConsentHost({
    grants,
    keyChoices: () => ({ choices: [{ provider: 'k', kind: 'openai', label: 'K', host: '127.0.0.1', available: true }], preselect: 'k' }),
    sourceOf: (ref) => (ref === 'k' ? { ref, provider, models: { default: 'm' } } : null),
    used: () => false,
    emit: (event) => events.push(event),
    shellShowing: () => true,
    shellUrl: (id) => `http://x/a/${id}`,
    started: () => {},
    record: () => {},
    log: () => {},
    now: () => now,
  });
  const context = (view: string): DaemonCallContext => ({ artifactId: 'art_d', typeId: 'page', imagesDeclared: false, view, title: 'D' });
  const lastAsk = (): GrantAskEvent => events.filter((e): e is GrantAskEvent => e.type === 'grant/ask').at(-1)!;
  const code = (p: Promise<unknown>): Promise<string> => p.then(() => 'ok', (e: SampleFailure) => e.code);

  const first = code(host.authorize(context('v1'), { images: false }, () => {}, new AbortController().signal));
  host.answer({ ask: lastAsk().ask, allow: false, dismissed: true });
  assert.equal(await first, 'not_granted');
  const asks = events.filter((e) => e.type === 'grant/ask').length;
  assert.equal(await code(host.authorize(context('v2'), { images: false }, () => {}, new AbortController().signal)), 'not_granted', 'in the cooldown: no dialog');
  assert.equal(events.filter((e) => e.type === 'grant/ask').length, asks);
  now += SAMPLE_CONSENT_COOLDOWN_MS + 1;
  const second = code(host.authorize(context('v1'), { images: false }, () => {}, new AbortController().signal));
  host.answer({ ask: lastAsk().ask, allow: false, dismissed: true });
  assert.equal(await second, 'not_granted');
  now += SAMPLE_CONSENT_COOLDOWN_MS + 1;
  assert.equal(await code(host.authorize(context('v1'), { images: false }, () => {}, new AbortController().signal)), 'not_granted', 'closed twice: v1 asks no more');
  assert.equal(events.filter((e) => e.type === 'grant/ask').length, asks + 1);
  // The artifact's other views do not ask either (a reload or a second tab is no new question).
  assert.equal(await code(host.authorize(context('v3'), { images: false }, () => {}, new AbortController().signal)), 'not_granted', 'closed twice: another view asks no more');
  assert.equal(events.filter((e) => e.type === 'grant/ask').length, asks + 1);
  // The person changes the artifact's permission outside a dialog: it asks again.
  host.reset('art_d');
  const other = host.authorize(context('v3'), { images: false }, () => {}, new AbortController().signal);
  assert.equal(events.filter((e) => e.type === 'grant/ask').length, asks + 2);
  host.answer({ ask: lastAsk().ask, allow: true, provider: 'k' });
  assert.equal((await other).ref, 'k');
  assert.throws(() => host.answer({ ask: lastAsk().ask, allow: true, provider: 'k' }), (e: { code: string }) => e.code === 'not_found');
});

test('consent: the cooldown after a closed dialog can be set (a daemon option, for tests)', async () => {
  let now = 1_000_000;
  const events: SampleLibraryEvent[] = [];
  const provider = createKeyProvider('openai', { baseUrl: 'http://127.0.0.1:9/v1', models: { default: 'm' } });
  const host = new ConsentHost({
    grants: new GrantStore(join(tempDir(), 'grants.json')),
    keyChoices: () => ({ choices: [{ provider: 'k', kind: 'openai', label: 'K', host: '127.0.0.1', available: true }], preselect: 'k' }),
    sourceOf: (ref) => (ref === 'k' ? { ref, provider, models: { default: 'm' } } : null),
    used: () => false,
    emit: (event) => events.push(event),
    shellShowing: () => true,
    shellUrl: (id) => `http://x/a/${id}`,
    started: () => {},
    record: () => {},
    log: () => {},
    now: () => now,
    cooldownMs: 50,
  });
  const context: DaemonCallContext = { artifactId: 'art_c', typeId: 'page', imagesDeclared: false, view: 'v1', title: 'C' };
  const other: DaemonCallContext = { ...context, view: 'v2' };
  const asks = (): GrantAskEvent[] => events.filter((e): e is GrantAskEvent => e.type === 'grant/ask');
  const first = host.authorize(context, { images: false }, () => {}, new AbortController().signal).catch((e: SampleFailure) => e.code);
  host.answer({ ask: asks().at(-1)!.ask, allow: false, dismissed: true });
  assert.equal(await first, 'not_granted');
  now += 49;
  assert.equal(await host.authorize(other, { images: false }, () => {}, new AbortController().signal).catch((e: SampleFailure) => e.code), 'not_granted');
  assert.equal(asks().length, 1);
  now += 2;
  const again = host.authorize(other, { images: false }, () => {}, new AbortController().signal);
  assert.equal(asks().length, 2, 'past the shorter cooldown: it asks');
  host.answer({ ask: asks().at(-1)!.ask, allow: true, provider: 'k' });
  assert.equal((await again).ref, 'k');
  assert.ok(SAMPLE_CONSENT_COOLDOWN_MS >= 30_000, 'the default is unchanged');
});

/** A consent host with one key source `k` and one Harness source `harness:cli` (read-only: one artifact at a time). */
function tieredHost(over: { scopes?: ('artifact' | 'type' | 'all')[]; identity?: string } = {}) {
  const events: SampleLibraryEvent[] = [];
  const grants = new GrantStore(join(tempDir(), 'grants.json'));
  const provider = createKeyProvider('openai', { baseUrl: 'http://127.0.0.1:9/v1', models: { default: 'm' } });
  const host = new ConsentHost({
    grants,
    keyChoices: () => ({ choices: [{ provider: 'k', kind: 'openai', label: 'K', host: '127.0.0.1', available: true }], preselect: 'k' }),
    harnessChoices: () => [{ provider: 'harness:cli', kind: 'harness', label: 'Cli', available: true, artifactOnly: true, noteCode: 'cli-read-only', way: 'cli' }],
    sourceOf: (ref) =>
      ref === 'k'
        ? { ref, provider, models: { default: 'm' } }
        : ref === 'harness:cli'
          ? { ref, provider, models: { default: 'm' }, artifactOnly: true }
          : ref === 'harness:mcp'
            ? { ref, provider, models: { default: 'm' }, identity: over.identity ?? 'mcpapp|Client A' }
            : null,
    ...(over.scopes ? { scopesFor: () => over.scopes! } : {}),
    used: () => false,
    emit: (event) => events.push(event),
    shellShowing: () => true,
    shellUrl: (id) => `http://x/a/${id}`,
    started: () => {},
    record: () => {},
    log: () => {},
  });
  const context = (artifactId = 'art_t'): DaemonCallContext => ({ artifactId, typeId: 'page', imagesDeclared: false, view: 'v', title: 'T' });
  const lastAsk = (): GrantAskEvent => events.filter((e): e is GrantAskEvent => e.type === 'grant/ask').at(-1)!;
  const asks = (): number => events.filter((e) => e.type === 'grant/ask').length;
  return { host, grants, context, lastAsk, asks };
}

test('consent: a read-only command line is allowed for one artifact only, never preselected, and broader grants for it ask', async () => {
  const { host, grants, context, lastAsk, asks } = tieredHost();
  const signal = new AbortController().signal;
  const waiting = host.authorize(context(), { images: false }, () => {}, signal);
  const ask = lastAsk();
  assert.equal(ask.preselect, 'k', 'the key source, not the read-only command line, is preselected');
  assert.equal(ask.choices.find((c) => c.provider === 'harness:cli')?.artifactOnly, true);
  assert.equal(ask.choices.find((c) => c.provider === 'harness:cli')?.noteCode, 'cli-read-only');
  for (const scope of ['type', 'all'] as const) {
    assert.throws(() => host.answer({ ask: ask.ask, allow: true, provider: 'harness:cli', scope }), (e: { code: string }) => e.code === 'invalid_argument', scope);
  }
  host.answer({ ask: ask.ask, allow: true, provider: 'harness:cli', scope: 'artifact' });
  assert.equal((await waiting).ref, 'harness:cli');
  // A type or "every page" permission naming it (written by hand, or before) does not let it answer: the page is asked.
  grants.allow('all', { artifactId: 'art_u', typeId: 'page' }, 'harness:cli', false);
  const before = asks();
  void host.authorize(context('art_u'), { images: false }, () => {}, signal).catch(() => undefined);
  assert.equal(asks(), before + 1, 'asked, although every page is allowed with it');
  host.answer({ ask: lastAsk().ask, allow: false });
});

test('consent: scopesFor narrows the tiers (a site, an artifact the account does not own)', async () => {
  const { host, grants, context, lastAsk, asks } = tieredHost({ scopes: ['artifact'] });
  const signal = new AbortController().signal;
  grants.allow('all', { artifactId: 'art_x', typeId: 'page' }, 'k', false);
  const waiting = host.authorize(context(), { images: false }, () => {}, signal);
  assert.equal(asks(), 1, 'the "every page" permission does not cover it: asked');
  assert.deepEqual(lastAsk().scopes, ['artifact']);
  assert.throws(() => host.answer({ ask: lastAsk().ask, allow: true, provider: 'k', scope: 'type' }), (e: { code: string }) => e.code === 'invalid_argument');
  host.answer({ ask: lastAsk().ask, allow: true, provider: 'k', scope: 'artifact' });
  assert.equal((await waiting).ref, 'k');
});

test('consent: an MCP-sampling permission names its client; another client under the same profile is asked', async () => {
  const signal = new AbortController().signal;
  const same = tieredHost({ identity: 'mcpapp|Client A' });
  same.grants.allow('artifact', { artifactId: 'art_t', typeId: 'page' }, 'harness:mcp', false, { identity: 'mcpapp|Client A', title: 'Client A' });
  assert.equal((await same.host.authorize(same.context(), { images: false }, () => {}, signal)).ref, 'harness:mcp');
  assert.equal(same.asks(), 0);
  const other = tieredHost({ identity: 'mcpapp|Client B' });
  other.grants.allow('artifact', { artifactId: 'art_t', typeId: 'page' }, 'harness:mcp', false, { identity: 'mcpapp|Client A', title: 'Client A' });
  void other.host.authorize(other.context(), { images: false }, () => {}, signal).catch(() => undefined);
  assert.equal(other.asks(), 1, 'Client B is not Client A');
  other.host.answer({ ask: other.lastAsk().ask, allow: false });
});

test('models.set and models.test: a saved key follows a source only while its kind and endpoint origin stay', () => {
  const current = { providers: { a: { kind: 'openai' as const, baseUrl: 'https://api.example.com/v1', apiKey: 'sk-kept-0123456789', models: { default: 'm' } } } };
  const samePlace = applyModelsSet(current, { name: 'a', provider: { kind: 'openai', baseUrl: 'https://api.example.com/v2', label: 'renamed', models: { default: 'm' } } });
  assert.equal(samePlace.models.providers.a!.apiKey, 'sk-kept-0123456789');
  for (const provider of [
    { kind: 'openai', baseUrl: 'https://elsewhere.example.net/v1', models: { default: 'm' } },
    { kind: 'anthropic', baseUrl: 'https://api.example.com/v1', models: { default: 'm' } },
    { kind: 'openai', baseUrl: 'http://api.example.com/v1', models: { default: 'm' } },
  ]) {
    assert.throws(() => applyModelsSet(current, { name: 'a', provider: provider as never }), (e: { code: string; message: string }) => e.code === 'invalid_argument' && /Enter the key again/.test(e.message), provider.baseUrl);
  }
  // A new key typed in goes anywhere.
  const moved = applyModelsSet(current, { name: 'a', provider: { kind: 'openai', baseUrl: 'https://elsewhere.example.net/v1', apiKey: 'sk-new-0123456789', models: { default: 'm' } } });
  assert.equal(moved.models.providers.a!.apiKey, 'sk-new-0123456789');
});
