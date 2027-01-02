/**
 * Where keys are kept: moved into the key store only once read back, left in the file when the store fails, moved back,
 * taken out of the store when no file names them, none lost by a change made meanwhile or by a run that ended half way,
 * and never in a log line, a view or an error.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { isKeyReference, type KeyStorage } from '@openartifactsai/protocol';
import { defaultKeyStorage, KeyKeeper, typedKeys, type KeyFile } from '../src/key-keeper.ts';
import { files } from '../src/paths.ts';
import type { SecretStore } from '../src/secret-store.ts';
import { memoryStore } from './key-store-fixture.ts';

/** Windows has no file modes. */
const POSIX_MODES = process.platform !== 'win32';
const KEY = 'sk-test-secret-key-7f3a9c21';
const OTHER = 'sk-other-secret-key-0b1c2d3e';
const SHORT = 'short-key';

/** A keeper over the files of a fresh folder. */
function world(options: { store?: SecretStore | { missing: string }; storage?: KeyStorage } = {}) {
  const folder = tempDir('open-artifacts-keys-');
  const models: KeyFile = { path: join(folder, 'models.json'), kind: 'models' };
  const send: KeyFile = { path: join(folder, 'send.json'), kind: 'send' };
  const memory = memoryStore();
  const log: string[] = [];
  const clock = { now: Date.UTC(2026, 0, 2) };
  const setting = { storage: options.storage ?? ('system' as KeyStorage) };
  const keeper = (store = options.store ?? memory.store): KeyKeeper =>
    new KeyKeeper({ storage: () => setting.storage, store: () => store, files: () => [models, send], log: (line) => log.push(line), now: () => clock.now });
  return { models, send, ...memory, log, clock, setting, keeper };
}

const write = (file: KeyFile, value: unknown): void => writeFileSync(file.path, JSON.stringify(value));
const read = (file: KeyFile): any => JSON.parse(readFileSync(file.path, 'utf8'));
const source = (apiKey: string) => ({ kind: 'openai', apiKey, models: { default: 'm' } });

const bothFiles = (w: ReturnType<typeof world>): void => {
  write(w.models, { default: 'a', providers: { a: source(KEY), env: source('${MY_KEY}'), bad: { apiKey: OTHER, kind: 'nope' } }, media: { sources: { pics: { provider: 'x', kinds: ['image'], apiKey: SHORT } } }, extra: { kept: true } });
  write(w.send, { targets: { mp: { provider: 'wechat', settings: { appId: 'wx1' }, secrets: { appSecret: KEY, other: '${NAME}' } } } });
};

beforeEach(() => rmSync(files.keyStore(), { force: true }));

test('every key as typed moves, read back first; variables, everything else and the file’s mode stay', async () => {
  const w = world();
  bothFiles(w);
  assert.equal(typedKeys(w.models), 3);
  const keeper = w.keeper();
  await keeper.settle();
  const models = read(w.models);
  assert.match(models.providers.a.apiKey, /^oskey:[0-9a-f]{32}#9c21$/);
  assert.match(models.providers.bad.apiKey, /^oskey:/, 'an entry this version cannot use has a key all the same');
  assert.equal(models.providers.env.apiKey, '${MY_KEY}');
  assert.match(models.media.sources.pics.apiKey, /^oskey:[0-9a-f]{32}$/, 'nothing of a short key is shown');
  assert.deepEqual(models.extra, { kept: true });
  const { secrets } = read(w.send).targets.mp;
  assert.ok(isKeyReference(secrets.appSecret) && secrets.other === '${NAME}');
  assert.equal(new Set([models.providers.a.apiKey, secrets.appSecret]).size, 2, 'the same key in two places is kept twice');
  assert.deepEqual([...w.kept.values()].sort(), [KEY, KEY, OTHER, SHORT].sort());
  if (POSIX_MODES) for (const file of [w.models.path, w.send.path, files.keyStore()]) assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual([keeper.reveal(models.providers.a.apiKey), keeper.reveal('${MY_KEY}'), typedKeys(w.models)], [KEY, '${MY_KEY}', 0]);
  assert.deepEqual(keeper.view(w.models), { storage: 'system', store: 'keychain' });
  assert.equal(w.log.filter((l) => l.startsWith('audit:')).length, 2);
  assert.match(w.log[0]!, /^audit: moved 3 keys of models\.json to this computer's keychain$/);
  // Again: nothing to do, nothing asked twice.
  const [before, asked] = [readFileSync(w.models.path, 'utf8'), w.state.asked.length];
  await keeper.settle();
  assert.deepEqual([readFileSync(w.models.path, 'utf8'), w.state.asked.length], [before, asked]);
});

test('a store that gives back something else, or fails, leaves the file as it is and says so without the key', async () => {
  for (const [set, why] of [[{ wrong: true }, /gave back something else/], [{ broken: 'put' }, /locked/], [{ broken: 'get' }, /locked/]] as const) {
    const w = world();
    bothFiles(w);
    const before = [readFileSync(w.models.path, 'utf8'), readFileSync(w.send.path, 'utf8')];
    Object.assign(w.state, set);
    const keeper = w.keeper();
    await keeper.settle();
    assert.deepEqual([readFileSync(w.models.path, 'utf8'), readFileSync(w.send.path, 'utf8')], before);
    const view = keeper.view(w.models);
    assert.deepEqual([view.storage, view.store], ['system', 'keychain']);
    assert.match(view.problem!, why);
    // What was put before the failure is out again.
    assert.equal(w.kept.size, 0);
    const said = JSON.stringify([w.log, view, keeper.view(w.send)]);
    for (const key of [KEY, OTHER, SHORT]) assert.ok(!said.includes(key));
    // Once it works again the next start moves them.
    Object.assign(w.state, { wrong: false, broken: null });
    await keeper.settle();
    assert.equal(typedKeys(w.models), 0);
    assert.equal(keeper.view(w.models).problem, undefined);
  }
});

test('a computer without a key store keeps keys in the file and says why', async () => {
  const w = world({ store: { missing: 'secret-tool (libsecret) is not installed' } });
  bothFiles(w);
  const before = readFileSync(w.models.path, 'utf8');
  const keeper = w.keeper();
  await keeper.settle();
  assert.equal(readFileSync(w.models.path, 'utf8'), before);
  assert.deepEqual(keeper.view(w.models), { storage: 'system', problem: 'secret-tool (libsecret) is not installed' });
  const made = await keeper.change(w.models, () => ({ value: { ...read(w.models), providers: { b: source(OTHER) } }, answer: 'written' }));
  assert.deepEqual([made, read(w.models).providers.b.apiKey], ['written', OTHER]);
});

test('set back to the file, the keys come back and leave the store; one it does not give stays named', async () => {
  const w = world();
  bothFiles(w);
  const before = read(w.models);
  await w.keeper().settle();
  const lost = read(w.send).targets.mp.secrets.appSecret as string;
  w.kept.delete(lost.slice(6, 38));
  w.setting.storage = 'file';
  const keeper = w.keeper();
  await keeper.settle();
  assert.deepEqual(read(w.models), before);
  assert.equal(read(w.send).targets.mp.secrets.appSecret, lost);
  assert.equal(w.kept.size, 0);
  assert.deepEqual([keeper.view(w.models), keeper.view(w.send).storage], [{ storage: 'file' }, 'file']);
  assert.match(keeper.view(w.send).problem!, /did not give it|could not be read/);
  assert.ok(w.log.some((l) => /^audit: moved 3 keys of models\.json back into the file$/.test(l)));
});

test('a new key is never written down as typed; a replaced and a removed one leave the store', async () => {
  const w = world();
  write(w.models, { providers: {} });
  const keeper = w.keeper();
  const seen: string[] = [];
  w.state.beforePut = () => seen.push(readFileSync(w.models.path, 'utf8') + readFileSync(files.keyStore(), 'utf8'));
  const put = (apiKey: string) => keeper.change(w.models, () => ({ value: { ...read(w.models), providers: { a: source(apiKey) } }, answer: null }));
  await put(KEY);
  const first = read(w.models).providers.a.apiKey as string;
  assert.ok(seen.every((text) => !text.includes(KEY)));
  await put(OTHER);
  await keeper.idle();
  assert.deepEqual([...w.kept.values()], [OTHER]);
  assert.notEqual(read(w.models).providers.a.apiKey, first);
  await keeper.change(w.models, () => ({ value: { providers: {} }, answer: null }));
  await keeper.idle();
  assert.deepEqual([w.kept.size, JSON.parse(readFileSync(files.keyStore(), 'utf8'))], [0, {}]);
});

test('changes at the same moment are all kept, and one that is refused writes nothing', async () => {
  const w = world();
  write(w.models, { providers: {} });
  const keeper = w.keeper();
  const add = (name: string, apiKey: string) => keeper.change(w.models, () => ({ value: { providers: { ...read(w.models).providers, [name]: source(apiKey) } }, answer: name }));
  const names = Array.from({ length: 6 }, (_, i) => `s${i}`);
  assert.deepEqual(await Promise.all(names.map((name, i) => add(name, `${KEY}-${i}`))), names);
  const { providers } = read(w.models);
  assert.deepEqual(names.map((name) => keeper.reveal(providers[name].apiKey)), names.map((_, i) => `${KEY}-${i}`));
  const before = readFileSync(w.models.path, 'utf8');
  // The file changed while the store was busy, so that the change no longer fits: it says so, and its key is out again.
  let tries = 0;
  await assert.rejects(
    keeper.change(w.models, () => {
      if (tries++) throw new Error('that name is taken');
      return { value: { providers: { ...read(w.models).providers, late: source(OTHER) } }, answer: null };
    }),
    /taken/,
  );
  await keeper.idle();
  assert.equal(readFileSync(w.models.path, 'utf8'), before);
  assert.ok(![...w.kept.values()].includes(OTHER));
});

test('a run that ended between the store and the file leaves nothing behind once started again', async () => {
  const w = world();
  bothFiles(w);
  // As a crash leaves it: ids written down and put, the file still with its keys.
  const id = 'ab'.repeat(16);
  w.kept.set(id, KEY);
  writeFileSync(files.keyStore(), JSON.stringify({ [id]: { file: w.models.path } }));
  await w.keeper().settle();
  assert.ok(!w.kept.has(id));
  assert.equal(typedKeys(w.models) + typedKeys(w.send), 0);
  // A file that is gone or broken may come back: what it names is not thrown away.
  const names = w.kept.size;
  writeFileSync(w.models.path, '{ broken');
  rmSync(w.send.path);
  await w.keeper().settle();
  assert.equal(w.kept.size, names);
});

test('a key the store does not give is asked for again only after a while; the reference stands in for it', async () => {
  const w = world();
  bothFiles(w);
  await w.keeper().settle();
  const reference = read(w.models).providers.a.apiKey as string;
  w.state.broken = 'get';
  const keeper = w.keeper();
  assert.equal(keeper.failed(reference), false, 'not asked for yet');
  await keeper.load([reference, undefined, '${MY_KEY}']);
  assert.deepEqual([keeper.reveal(reference), keeper.failed(reference)], [reference, true]);
  assert.match(keeper.view(w.models).problem!, /could not be read: the keychain is locked/);
  w.state.broken = null;
  await keeper.load([reference]);
  assert.equal(keeper.failed(reference), true);
  w.clock.now += 60_000;
  await keeper.load([reference]);
  assert.deepEqual([keeper.reveal(reference), keeper.failed(reference), keeper.view(w.models).problem], [KEY, false, undefined]);
  // Of another system's store: said to be lost here, never handed on.
  await keeper.load(['dpapi:AAAA']);
  assert.equal(keeper.failed('dpapi:AAAA'), true);
});

test('a store that keeps nothing itself (Windows) leaves the ciphertext in the file and no list of ids', async () => {
  const { store } = memoryStore(false);
  const w = world({ store });
  bothFiles(w);
  const keeper = w.keeper();
  await keeper.settle();
  const text = readFileSync(w.models.path, 'utf8') + readFileSync(w.send.path, 'utf8');
  for (const key of [KEY, OTHER]) assert.ok(!text.includes(key));
  assert.match(read(w.models).providers.a.apiKey, /^dpapi:.+#9c21$/);
  assert.equal(keeper.reveal(read(w.models).providers.a.apiKey), KEY);
  assert.throws(() => readFileSync(files.keyStore()), { code: 'ENOENT' });
});

test('only the person’s own home uses the key store unless told to; a keeper without options always writes the file', async () => {
  assert.equal(defaultKeyStorage(tempDir()), 'file');
  assert.equal(defaultKeyStorage(), 'file', 'this test’s home');
  const w = world();
  bothFiles(w);
  const plain = new KeyKeeper();
  await plain.change(w.models, () => ({ value: { providers: { a: source(KEY) } }, answer: null }));
  assert.deepEqual([read(w.models).providers.a.apiKey, plain.view(w.models)], [KEY, { storage: 'file' }]);
});
