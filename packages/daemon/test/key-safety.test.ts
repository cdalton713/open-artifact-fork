/**
 * Keys in the key store, through the daemon: entered in Settings they are not in the file, a call gets the real key and
 * never the reference that stands for it, a store that does not give one fails the source with what to do, and the
 * setting is the person's alone. Then what a taken key can cost: the calls of each source per day, over every artifact,
 * after a restart, and at the same moment.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { DaemonState, MediaListResponse, ModelsListResponse, SampleStreamEvent } from '@openartifactsai/protocol';
import { startFakeModel, type FakeModelServer } from '@openartifactsai/model-gateway/testing';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { DOCTOR_CHECKS } from '../src/doctor-checks.ts';
import { KeyKeeper, keyFiles, keyStorageNow } from '../src/key-keeper.ts';
import { modelsFile } from '../src/models/config.ts';
import { files } from '../src/paths.ts';
import { memoryStore } from './key-store-fixture.ts';

const KEY = 'sk-test-secret-key-7f3a9c21';
const MEDIA_KEY = 'sk-media-secret-key-0b1c2d3e';
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'media-source.mjs');
const REFERENCE = /oskey:/;

const memory = memoryStore();
const workspace = tempDir('open-artifacts-key-safety-');
let daemon: Daemon;
let state: DaemonState;
let fake: FakeModelServer;
let n = 0;
/** Added to the keeper's clock: a store that failed is left alone for a while. */
let later = 0;

async function start(): Promise<void> {
  daemon = await startDaemon({
    port: 0,
    quiet: true,
    shellDir: tempDir('open-artifacts-shell-'),
    homeDir: tempDir('open-artifacts-no-home-'),
    harnessCli: async () => [],
    keys: (log) => new KeyKeeper({ storage: keyStorageNow, store: () => memory.store, files: keyFiles, log, now: () => Date.now() + later }),
  });
  state = (await readDaemon())!;
  await daemon.keys.idle();
}

async function library(name: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any; text: string }> {
  const response = await fetch(`${state.url}/api/open-artifacts.${name}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${state.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, json: JSON.parse(text), text };
}

/** A new artifact the source `provider` is allowed for. */
function artifact(provider = 'oa'): string {
  const { id } = daemon.store.create({ root: join(workspace, `a-${++n}`), type: 'greeter', owner: { harness: 'away-app', session: 'chat-keys', workspace }, title: `Keys ${n}` });
  daemon.models.grants.allow('artifact', { artifactId: id, typeId: 'greeter' }, provider, false);
  return id;
}

/** One page call, to its last line. */
async function sample(id: string): Promise<SampleStreamEvent & { code?: string; message?: string }> {
  const response = await fetch(`${state.url}/api/open-artifacts.type.sample`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${daemon.typeToken('greeter')}` },
    body: JSON.stringify({ id, view: 'view-1', runtime: 'page', images: false, input: `Hello ${++n}`, modelTier: 'default', options: { cache: false } }),
  });
  return JSON.parse((await response.text()).trim().split('\n').at(-1)!);
}

const speak = (id: string) =>
  daemon.media.call(
    { artifactId: id, typeId: 'motion', input: async (ref) => ({ path: ref, mime: 'audio/wav', bytes: 1 }), store: async () => `/_blob/${'0'.repeat(32)}` },
    { kind: 'speech', lines: [{ text: 'Hello.' }] },
  );
const models = async (): Promise<ModelsListResponse> => (await library('models.list')).json;
const dayOf = async (name: string) => (await models()).providers.find((p) => p.name === name)?.day;
const onDisk = (): string => readFileSync(modelsFile(), 'utf8');

before(async () => {
  fake = await startFakeModel();
  writeFileSync(files.settings(), JSON.stringify({ keyStorage: 'system' }));
  await start();
});

beforeEach(async () => {
  memory.state.broken = null;
  later += 60_000;
  await library('models.set', { name: 'oa', provider: { kind: 'openai', baseUrl: fake.baseUrls.openai, apiKey: KEY, models: { default: 'fake-default' } }, limits: { perArtifactPerHour: 60, perSourcePerDay: 500 } });
});

after(async () => {
  await daemon.close();
  await fake.close();
});

test('a key entered in Settings is in the key store, not in the file; the provider gets the key, never the reference', async () => {
  const file = JSON.parse(onDisk());
  assert.match(file.providers.oa.apiKey, /^oskey:[0-9a-f]+#9c21$/);
  const list = await models();
  assert.deepEqual(list.keys, { storage: 'system', store: 'keychain' });
  const { keyHint, hasKey } = list.providers[0]!;
  assert.deepEqual([keyHint, hasKey], ['9c21', true]);
  assert.equal((await sample(artifact())).t, 'done');
  assert.equal(fake.requests.at(-1)!.headers.authorization, `Bearer ${KEY}`);
  assert.equal((await library('models.test', { name: 'oa' })).json.ok, true);
  // Edited without a key it keeps the one it has; the key does not go with it to another address.
  await library('models.set', { name: 'oa', provider: { kind: 'openai', baseUrl: fake.baseUrls.openai, label: 'Mine', models: { default: 'fake-default' } } });
  assert.equal(JSON.parse(onDisk()).providers.oa.apiKey, file.providers.oa.apiKey);
  const moved = await library('models.set', { name: 'oa', provider: { kind: 'openai', baseUrl: 'https://elsewhere.example/v1', models: { default: 'fake-default' } } });
  assert.deepEqual([moved.json.code, /Enter the key again/.test(moved.json.message)], ['invalid_argument', true]);
  await library('models.remove', { name: 'oa' });
  await daemon.keys.idle();
  assert.ok(![...memory.kept.values()].includes(KEY), 'removed, its key is out of the store');
  for (const request of fake.requests) assert.doesNotMatch(JSON.stringify([request.headers, request.body]), REFERENCE);
});

test('a reference sent as if it were a key is refused, so none can be pointed at another key', async () => {
  const reference = JSON.parse(onDisk()).providers.oa.apiKey;
  const source = { kind: 'openai', baseUrl: fake.baseUrls.openai, apiKey: reference, models: { default: 'fake-default' } };
  const before = fake.requests.length;
  for (const [name, body] of [
    ['models.set', { name: 'thief', provider: source }],
    ['models.test', { provider: source }],
    ['media.set', { name: 'thief', source: { command: ['node', FIXTURE], kinds: ['speech'], apiKey: reference } }],
    ['media.test', { kind: 'speech', source: { command: ['node', FIXTURE], kinds: ['speech'], apiKey: reference } }],
    ['send.set', { name: 'thief', target: { provider: 'wechat', settings: { appId: 'wx1' }, secrets: { appSecret: reference } } }],
  ] as const) {
    const answer = await library(name, body);
    assert.ok(answer.status >= 400 || answer.json.ok === false, `${name}: ${answer.text}`);
    assert.ok(!answer.text.includes(KEY), name);
  }
  assert.equal(fake.requests.length, before);
  assert.doesNotMatch(onDisk(), /thief/);
});

test('a key store that does not give the key: the source fails and says what to do, and nothing is sent', async () => {
  await library('media.set', { name: 'voice', source: { command: ['node', FIXTURE], kinds: ['speech'], apiKey: MEDIA_KEY }, makeDefault: ['speech'] });
  assert.ok(!onDisk().includes(MEDIA_KEY));
  await daemon.close();
  memory.state.broken = 'get';
  await start();
  const before = fake.requests.length;
  const id = artifact();
  const failed = await sample(id);
  assert.equal(failed.t, 'error');
  assert.match(failed.message!, /key store did not give the key\. Enter it again/);
  const tested = (await library('models.test', { name: 'oa' })).json;
  assert.deepEqual([tested.ok, /key store/.test(tested.message)], [false, true]);
  await assert.rejects(speak(id), (error: Error) => /key store/.test(error.message) && !REFERENCE.test(error.message));
  assert.equal(fake.requests.length, before, 'nothing was sent');
  const lists = [await library('models.list'), await library('media.list')];
  assert.match(lists[0]!.json.keys.problem, /could not be read: the keychain is locked/);
  const said = JSON.stringify([failed, tested, lists.map((l) => l.text), readFileSync(files.daemonLog(), 'utf8')]);
  for (const hidden of [KEY, MEDIA_KEY]) assert.ok(!said.includes(hidden));
  assert.doesNotMatch(said, /oskey:[0-9a-f]/);
  // doctor says it too, without opening the store.
  const asked = memory.state.asked.length;
  const check = DOCTOR_CHECKS.find((c) => c.id === 'keys')!;
  const found = [await check.run({ home: files.settings(), harness: null, session: null, workspace: null, env: {}, daemon: async () => state })].flat();
  assert.deepEqual(found.map((f) => f.status), ['warn', 'ok']);
  assert.match(found[0]!.message, /model and media sources.*locked/);
  assert.equal(memory.state.asked.length, asked);
  // Entered again, it works.
  memory.state.broken = null;
  await daemon.close();
  await start();
  assert.equal((await sample(id)).t, 'done');
  await speak(id);
});

test('a store that takes no key: the key is kept in the file as before, and Settings says so', async () => {
  memory.state.broken = 'put';
  const answer = await library('models.set', { name: 'oa', provider: { kind: 'openai', baseUrl: fake.baseUrls.openai, apiKey: `${KEY}-new`, models: { default: 'fake-default' } } });
  assert.equal(answer.status, 200, answer.text);
  assert.equal(JSON.parse(onDisk()).providers.oa.apiKey, `${KEY}-new`);
  assert.match((await models()).keys!.problem!, /locked/);
  assert.equal((await sample(artifact())).t, 'done');
  assert.equal(fake.requests.at(-1)!.headers.authorization, `Bearer ${KEY}-new`);
  assert.ok(!readFileSync(files.daemonLog(), 'utf8').includes(KEY));
});

test('where keys are kept is the person’s to say: no agent changes it; set, the keys move at once', async () => {
  const refused = await library('config.set', { key: 'keyStorage', value: 'file' }, { 'x-open-artifacts-agent': 'some-agent' });
  assert.equal(refused.status, 403, refused.text);
  assert.doesNotMatch(onDisk(), new RegExp(KEY));
  const set = await library('config.set', { key: 'keyStorage', value: 'file' });
  assert.equal(set.status, 200, set.text);
  assert.equal(JSON.parse(onDisk()).providers.oa.apiKey, KEY);
  await library('config.set', { key: 'keyStorage', value: 'system' });
  assert.match(JSON.parse(onDisk()).providers.oa.apiKey, REFERENCE);
  assert.notEqual((await library('config.set', { key: 'keyStorage', value: 'somewhere' })).status, 200);
});

test('the daily limit counts a source’s calls over every artifact, after a restart too, and is refused before the source', async () => {
  const start0 = (await dayOf('oa'))!.calls;
  await library('models.set', { limits: { perSourcePerDay: start0 + 3 } });
  assert.deepEqual(await dayOf('oa'), { calls: start0, limit: start0 + 3 });
  for (let i = 0; i < 2; i++) assert.equal((await sample(artifact())).t, 'done');
  await daemon.close();
  await start();
  assert.deepEqual(await dayOf('oa'), { calls: start0 + 2, limit: start0 + 3 });
  assert.equal((await sample(artifact())).t, 'done');
  const before = fake.requests.length;
  const refused = await sample(artifact());
  assert.equal(refused.code, 'rate_limited');
  assert.match(refused.message!, /used its \d+ model calls for today.*Settings/);
  assert.equal(fake.requests.length, before);
  // Another source has its own day; one without a key of the person's is not counted.
  await library('models.set', { name: 'free', provider: { kind: 'openai', baseUrl: fake.baseUrls.openai, models: { default: 'fake-default' } } });
  assert.equal((await sample(artifact('free'))).t, 'done');
  assert.equal(await dayOf('free'), undefined);
  await library('models.set', { limits: { perSourcePerDay: 0 } });
  assert.equal((await sample(artifact())).t, 'done', '0: no limit');
});

test('calls at the same moment do not pass the daily limit together', async () => {
  const { calls } = (await dayOf('oa'))!;
  await library('models.set', { limits: { perSourcePerDay: calls + 4 } });
  fake.handle(() => ({ text: ['slow'], chunkDelayMs: 100 }));
  try {
    const before = fake.requests.length;
    const ends = await Promise.all(Array.from({ length: 12 }, () => sample(artifact())));
    assert.equal(ends.filter((e) => e.t === 'done').length, 4);
    assert.ok(ends.filter((e) => e.t !== 'done').every((e) => e.code === 'rate_limited'));
    assert.equal(fake.requests.length - before, 4);
    assert.deepEqual(await dayOf('oa'), { calls: calls + 4, limit: calls + 4 });
  } finally {
    fake.handle(null);
  }
});

test('media: each kind of a source has its day, ten times the hourly limit unless set', async () => {
  await library('media.set', { name: 'voice', source: { command: ['node', FIXTURE], kinds: ['speech', 'image'], apiKey: MEDIA_KEY }, makeDefault: ['speech', 'image'], limits: { speech: 7 } });
  const media = async (): Promise<MediaListResponse> => (await library('media.list')).json;
  let list = await media();
  assert.deepEqual([list.limits.speech, list.dailyLimits.speech], [7, 70]);
  const { calls } = list.sources[0]!.day!.speech!;
  assert.equal((await library('media.set', { dailyLimits: { speech: -1 } })).status >= 400, true);
  await library('media.set', { dailyLimits: { speech: calls + 2 } });
  const ends = await Promise.allSettled(Array.from({ length: 5 }, () => speak(artifact())));
  assert.equal(ends.filter((e) => e.status === 'fulfilled').length, 2);
  const refusal = ends.find((e) => e.status === 'rejected')!.reason as Error & { code: string; fix?: string };
  assert.equal(refusal.code, 'rate_limited');
  assert.match(refusal.message, /for today/);
  assert.match(refusal.fix ?? '', /Settings/);
  list = await until(media);
  assert.deepEqual([list.sources[0]!.day!.speech, list.sources[0]!.day!.image!.calls], [{ calls: calls + 2, limit: calls + 2 }, 0]);
});
