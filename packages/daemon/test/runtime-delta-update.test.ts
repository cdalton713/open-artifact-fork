/**
 * Updating the runtime by a delta (`runtime.ts`, `runtime-delta.ts`) against a fake registry on 127.0.0.1: from each
 * folder a runtime is carried in, what makes it fall back to the whole package, what a check says of the download, the
 * media providers of the new version, and a whole update through a running daemon.
 */

import { TEST_HOME, tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import type { OwnRuntime } from '@openartifactsai/harness-kit';
import { LIBRARY_ROUTES, type RuntimeStatus, type RuntimeUpdateResult } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon } from '../src/daemon.ts';
import { providersCache } from '../src/media/package.ts';
import { RuntimeManager, checkForUpdate, runtimeCheckFile, runtimeStatus, runtimeStatusText, saveRuntimeSettings, updateRuntime } from '../src/runtime.ts';
import { runtimeFolders } from '../src/runtime-delta.ts';
import { carry, copyOf, deltaPackage, listed, noise, pair, release } from './runtime-delta-fixtures.ts';
import { sri, startRegistry, tarball, type FakeRegistry, type RegistryPackage } from './runtime-fixtures.ts';

const [FROM, TO] = ['98.1.0', '98.2.0'];
const SHARED = join(TEST_HOME, 'runtime');
const LOG = join(TEST_HOME, 'logs', 'daemon.log');
const { older, newer, delta } = await pair(FROM, TO, { importantSince: TO, requires: { desktop: '98.0.0' } });
const packed = deltaPackage(delta);
const DELTA_PATHS = [`/@openartifactsai%2fcli-delta/${TO}-from.${FROM}`, `/tarballs/@openartifactsai/cli-delta@${TO}-from.${FROM}.tgz`];
const PACKUMENT = '/@openartifactsai%2fcli';
const WHOLE = `/tarballs/${TO}.tgz`;

let registry: FakeRegistry | null = null;

beforeEach(() => {
  for (const name of ['runtime', 'runtime-update.json', 'runtimes.json', 'settings.json', 'logs']) rmSync(join(TEST_HOME, name), { recursive: true, force: true });
  rmSync(providersCache(), { recursive: true, force: true });
});
afterEach(async () => {
  await registry?.close();
  registry = null;
  process.env.OPEN_ARTIFACTS_REGISTRY = 'http://127.0.0.1:9/';
});

async function serve(others: RegistryPackage[] = [packed], versions = [listed(older), listed(newer)]): Promise<FakeRegistry> {
  registry = await startRegistry(versions, others);
  process.env.OPEN_ARTIFACTS_REGISTRY = registry.url;
  return registry;
}

/** What was asked of the runtime's own packages. The media providers, which Desktop's folder carries, have tests of their own. */
const paths = (): string[] => registry!.requests.map((request) => request.path).filter((path) => !path.includes('media-providers'));
const log = (): string => (existsSync(LOG) ? readFileSync(LOG, 'utf8') : '');
const own = (as: Parameters<typeof carry>[2] = 'desktop', made = older): OwnRuntime & { dir: string } => ({ dir: carry(made, tempDir('open-artifacts-rt-'), as), version: made.version });

/** The new version is there, file by file as the whole package has it. */
function isNewer(): void {
  const dir = join(SHARED, TO);
  const found = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1).split('\\').join('/'));
  assert.deepEqual(found.sort(), [...newer.tree.keys(), '.install.json'].sort());
  for (const [path, file] of newer.tree) {
    assert.ok(readFileSync(join(dir, path)).equals(file.data), path);
    if (process.platform !== 'win32') assert.equal(statSync(join(dir, path)).mode & 0o777, path.startsWith('scripts/') ? 0o755 : 0o644, path);
  }
  assert.deepEqual(readdirSync(SHARED).filter((name) => name.startsWith('.')), [], 'nothing is left beside it');
}

const record = (): { integrity: string; delta?: { from: string; version: string; bytes: number } } => JSON.parse(readFileSync(join(SHARED, TO, '.install.json'), 'utf8'));

for (const as of ['desktop', 'plugin', 'npm'] as const) {
  test(`an update from the folder ${as} carries downloads the delta alone`, async () => {
    const reg = await serve();
    const result = await updateRuntime({ own: own(as) });
    assert.equal(result.installed, TO);
    assert.deepEqual(paths(), [PACKUMENT, ...DELTA_PATHS]);
    assert.equal(reg.sent, packed.tarball.length);
    isNewer();
    assert.equal(record().integrity, sri(newer.tarball));
    assert.deepEqual(record().delta, { from: FROM, version: `${TO}-from.${FROM}`, integrity: sri(packed.tarball), bytes: packed.tarball.length });
    assert.match(log(), /installed @openartifactsai\/cli@98\.2\.0 .*made from 98\.1\.0 here and a delta of \d+ bytes; content verified/);
    for (const request of reg.requests) {
      assert.equal(request.headers.authorization, undefined);
      assert.equal(request.headers['user-agent'], 'open-artifacts-runtime');
    }
  });
}

test('the shared and the registered runtimes serve too, and a folder that is not as published gives way to the next', async () => {
  await serve();
  // The caller's own was changed by hand; one an app registered is as published.
  const changed = own('plugin');
  writeFileSync(join(changed.dir, 'vendor', 'open-artifacts.mjs'), '// changed by hand\n');
  const registered = carry(older, tempDir('open-artifacts-rt-'), 'plugin');
  writeFileSync(join(TEST_HOME, 'runtimes.json'), JSON.stringify({ runtimes: [{ dir: registered, version: FROM, harness: 'some-app' }, { dir: changed.dir, version: FROM, harness: 'other' }] }));
  assert.deepEqual(runtimeFolders(TEST_HOME, changed), [changed.dir, registered], 'each folder once');
  assert.equal((await updateRuntime({ own: changed })).installed, TO);
  assert.deepEqual(paths(), [PACKUMENT, ...DELTA_PATHS]);
  isNewer();

  // And one in the shared folder, with no runtime of the caller's.
  rmSync(SHARED, { recursive: true });
  rmSync(join(TEST_HOME, 'runtimes.json'));
  carry(older, join(SHARED, FROM), 'npm');
  assert.equal((await updateRuntime({})).installed, TO);
  isNewer();
  assert.equal(record().delta?.from, FROM);
});

test('whatever is wrong with a delta, the whole package is installed in the same call', async () => {
  const spoil = (change: (manifest: ReturnType<typeof copyOf>) => void): RegistryPackage => {
    const manifest = copyOf(delta.manifest);
    change(manifest);
    return deltaPackage(delta, { manifest });
  };
  const evil = noise('evil', 300);
  const cases: Array<[string, RegistryPackage[], RegExp, { touch?: (dir: string) => void; tried?: number }?]> = [
    ['the registry has none (not published yet)', [], /answered 404/, { tried: 1 }],
    ['the tarball does not match its integrity', [{ ...packed, integrity: sri(Buffer.from('another')) }], /does not match the registry's integrity/],
    ['the download breaks off', [{ ...packed, interrupt: true }], /interrupted|ended after/],
    ['it is no tarball', [{ ...packed, tarball: evil }], /not a gzip tarball/],
    ['it is of another pair', [spoil((m) => (m.from = '98.0.0'))], /not from 98\.1\.0/],
    ['it leads outside', [spoil((m) => (m.files[0]!.path = '../../evil.txt'))], /leaves its folder/],
    ['it has one file more than the version', [spoil((m) => m.files.push({ ...m.files.find((f) => f.path === 'vendor/new.txt')!, path: 'vendor/evil.mjs' }))], /as the registry describes it/],
    ['its data is another file', [deltaPackage(delta, { bin: Buffer.concat([delta.bin.subarray(0, 40), evil, delta.bin.subarray(340)]) })], /The delta|made from the delta/],
    ['a file of the folder here is missing', [packed], /has no vendor\/open-artifacts\.mjs|has no vendor/, { touch: (dir) => rmSync(join(dir, 'vendor', 'shell', 'assets', 'fonts.woff2')) }],
    ['a file of the folder here is another one', [packed], /not the one of 98\.1\.0/, { touch: (dir) => writeFileSync(join(dir, 'vendor', 'shell', 'assets', 'fonts.woff2'), 'changed') }],
  ];
  for (const [what, others, why, { touch, tried = 2 } = {}] of cases) {
    rmSync(SHARED, { recursive: true, force: true });
    rmSync(LOG, { force: true });
    await serve(others);
    const from = own();
    touch?.(from.dir);
    const result = await updateRuntime({ own: from });
    assert.equal(result.installed, TO, what);
    assert.deepEqual(paths(), [PACKUMENT, ...DELTA_PATHS.slice(0, tried), WHOLE], what);
    isNewer();
    assert.equal(record().delta, undefined, what);
    const lines = log().split('\n').filter((line) => line.includes('no update to 98.2.0 by a delta from 98.1.0, downloading the whole package'));
    assert.equal(lines.length, 1, `${what}: one line says so`);
    assert.match(lines[0]!, why, what);
    await registry!.close();
    registry = null;
  }
});

test('a delta is not asked for when it cannot be used', async () => {
  const cases: Array<[string, () => Promise<Parameters<typeof updateRuntime>[0]>]> = [
    ['this Node reads none', async () => ({ own: own(), deltas: false })],
    ['no runtime here is of a version it has one from', async () => ({ own: { ...own(), ...carryOther() } })],
    ['the runtime here was packaged with some types only', async () => {
      const made = own('plugin');
      writeFileSync(join(made.dir, 'vendor', 'runtime.json'), JSON.stringify({ version: FROM, packed: true, types: ['docs'] }));
      return { own: made };
    }],
    ['the runtime here is a package of its own, with the runtime inside', async () => {
      const made = own('npm');
      writeFileSync(join(made.dir, 'package.json'), JSON.stringify({ name: 'dsh-open-artifacts', version: FROM }));
      return { own: made };
    }],
  ];
  function carryOther(): OwnRuntime {
    const other = release('98.0.5');
    return { dir: carry(other, tempDir('open-artifacts-rt-'), 'desktop'), version: other.version };
  }
  for (const [what, options] of cases) {
    rmSync(SHARED, { recursive: true, force: true });
    await serve();
    assert.equal((await updateRuntime(await options())).installed, TO, what);
    assert.deepEqual(paths(), [PACKUMENT, WHOLE], what);
    isNewer();
    assert.doesNotMatch(log(), /by a delta/, what);
    await registry!.close();
    registry = null;
  }
});

test('a check says how much is downloaded, whether the update is important and what it needs', async () => {
  await serve();
  const check = await checkForUpdate({ own: own() });
  assert.equal(check.available, TO);
  assert.equal(check.size, (newer.says.deltas as Record<string, number>)[FROM]);
  assert.ok(Math.abs(check.size! - packed.tarball.length) < 300, `about the delta: ${check.size} and ${packed.tarball.length}`);
  assert.equal(check.important, true);
  assert.deepEqual(check.requires, { desktop: '98.0.0' });
  const status = runtimeStatus({ running: null, own: own() });
  assert.deepEqual({ size: status.check?.size, important: status.check?.important, requires: status.check?.requires }, { size: check.size, important: true, requires: { desktop: '98.0.0' } });
  assert.match(runtimeStatusText(status), /98\.2\.0 is available .*, about 0\.1 MB to download\n {2}Important: .*\n {2}Needs Open Artifacts Desktop 98\.0\.0/);

  // Without a delta that serves here it is the whole package.
  const whole = await checkForUpdate({ own: own(), deltas: false });
  assert.equal(whole.size, newer.says.size);
  assert.ok(whole.size! > check.size! * 20);
  // An update writes what it found too.
  await updateRuntime({ own: own() });
  assert.equal((JSON.parse(readFileSync(runtimeCheckFile(), 'utf8')) as { size?: number }).size, check.size);
  assert.doesNotMatch(runtimeStatusText(runtimeStatus({ running: null, own: own() })), /to download|Important|Needs/, 'it is here now');
});

test('a check says nothing it does not know: an older release, a field that is not sound, a runtime that is new enough', async () => {
  const plain = release(TO, { newer: true });
  await serve([], [{ version: TO, tarball: plain.tarball }]);
  const bare = await checkForUpdate({ own: own() });
  assert.deepEqual(Object.keys(bare).filter((key) => key !== 'manifest').sort(), ['at', 'attestation', 'available']);
  await registry!.close();
  await serve([], [{ version: TO, tarball: plain.tarball, says: { content: 'x', size: '12', deltas: { [FROM]: -3, nonsense: 1 }, importantSince: 'soon', requires: { desktop: 7 } } }]);
  const odd = await checkForUpdate({ own: own() });
  assert.deepEqual(Object.keys(odd).filter((key) => key !== 'manifest').sort(), ['at', 'attestation', 'available']);
  await registry!.close();
  // Important is for who is below it.
  await serve([], [{ version: TO, tarball: plain.tarball, says: { importantSince: FROM } }]);
  assert.equal((await checkForUpdate({ own: own() })).important, undefined);
  // What a daemon of an earlier version saved still reads.
  writeFileSync(runtimeCheckFile(), JSON.stringify({ at: '2026-12-30T00:00:00.000Z', available: TO, attestation: { present: true, verified: false } }));
  const status = runtimeStatus({ running: null, own: own() });
  assert.equal(status.check?.available, TO);
  assert.equal(status.check?.size, undefined);
  assert.match(runtimeStatusText(status), /98\.2\.0 is available \(open-artifacts runtime update\)\n/);
});

// ---- the media providers --------------------------------------------------------------------------------------------

const providers = (version: string): RegistryPackage => ({
  name: '@openartifactsai/media-providers',
  version,
  tarball: tarball([
    { name: 'package/package.json', data: JSON.stringify({ name: '@openartifactsai/media-providers', version }) },
    { name: 'package/media.mjs', data: `// the media providers ${version}\n` },
  ]),
});

test('an update downloads the new version of the media providers for who had them', async () => {
  // Desktop's runtime carries them; what comes from npm does not.
  await serve([packed, providers(TO)]);
  await updateRuntime({ own: own('desktop') });
  assert.equal(readFileSync(join(providersCache(), TO, 'media.mjs'), 'utf8'), `// the media providers ${TO}\n`);
  await registry!.close();

  // Used once from the command line: some version is in the cache.
  rmSync(SHARED, { recursive: true });
  rmSync(join(providersCache(), TO), { recursive: true });
  mkdirSync(join(providersCache(), FROM), { recursive: true });
  writeFileSync(join(providersCache(), FROM, 'media.mjs'), '');
  await serve([packed, providers(TO)]);
  await updateRuntime({ own: own('plugin') });
  assert.ok(existsSync(join(providersCache(), TO, 'media.mjs')));
  await registry!.close();

  // Never used: not asked for.
  rmSync(SHARED, { recursive: true });
  rmSync(providersCache(), { recursive: true });
  await serve([packed, providers(TO)]);
  await updateRuntime({ own: own('plugin') });
  assert.deepEqual(registry!.requests.map((request) => request.path), [PACKUMENT, ...DELTA_PATHS]);
  assert.equal(existsSync(providersCache()), false);
});

test('an update does without the media providers when they cannot be had', async () => {
  await serve([packed]);
  assert.equal((await updateRuntime({ own: own('desktop') })).installed, TO);
  isNewer();
  assert.match(log(), /the media providers 98\.2\.0 are downloaded at their first use/);
});

// ---- the daemon -----------------------------------------------------------------------------------------------------

function manager(from: OwnRuntime): RuntimeManager {
  return new RuntimeManager({ version: from.version, own: from, log: () => undefined, broadcast: () => undefined, idle: () => false, connected: () => [], switchTo: () => undefined, checkDelayMs: 0 });
}

test('who asks for the same update while it runs shares it; its download shows meanwhile and not after', async () => {
  const reg = await serve();
  const from = own();
  const m = manager(from);
  const seen: Array<RuntimeStatus['download']> = [];
  // The policy's own install of the version the check found, and two people's clicks.
  saveRuntimeSettings({ update: 'auto' });
  let asked: Array<Promise<RuntimeUpdateResult>> = [];
  reg.halfway = async (path) => {
    if (!path.includes('cli-delta')) return;
    asked = [m.update(), m.update(TO)];
    await until(() => (m.status().download?.received ?? 0) > 0);
    seen.push(m.status().download);
  };
  const status = await m.check();
  assert.equal(status.check?.available, TO);
  await m.settled();
  const results = await Promise.all(asked);
  assert.deepEqual(results.map((result) => result.installed), [TO, TO]);
  assert.equal(results[0], results[1], 'one install answered both');
  assert.equal(paths().filter((path) => path === DELTA_PATHS[1]).length, 1);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.version, TO);
  assert.equal(seen[0]!.total, packed.tarball.length);
  assert.ok(seen[0]!.received > 0 && seen[0]!.received < packed.tarball.length);
  assert.equal(m.status().download, undefined);
  assert.equal('download' in m.status(), false);
  m.close();
});

test('a failed update is over: its download is gone and the next one starts afresh; another version waits its turn', async () => {
  const reg = await serve([], [listed(older), { ...listed(newer), integrity: sri(Buffer.from('x')) }, listed(release('98.1.5'))]);
  const m = manager({ ...own('desktop', release('98.0.1')) });
  const [failed, other] = await Promise.allSettled([m.update(), m.update('98.1.5')]);
  assert.equal(failed.status, 'rejected');
  assert.equal(other.status === 'fulfilled' && other.value.installed, '98.1.5');
  assert.equal(m.status().download, undefined);
  reg.versions.get(TO)!.integrity = undefined;
  assert.equal((await m.update()).installed, TO);
  m.close();
});

test('a whole update through a daemon: by a delta, and without one', async () => {
  // The daemon under test is this checkout, newer than the runtime in its shared folder, which the delta is from.
  const [base, next] = ['0.0.5', '99.1.0'];
  const made = await pair(base, next);
  const small = deltaPackage(made.delta);
  const shell = tempDir('open-artifacts-shell-');
  writeFileSync(join(shell, 'index.html'), '<!doctype html><title>shell</title>');
  for (const [others, file, bytes] of [
    [[small], `/tarballs/@openartifactsai/cli-delta@${next}-from.${base}.tgz`, small.tarball.length],
    [[], `/tarballs/${next}.tgz`, made.newer.tarball.length],
  ] as const) {
    rmSync(SHARED, { recursive: true, force: true });
    carry(made.older, join(SHARED, base), 'npm');
    const reg = await serve([...others], [listed(made.newer)]);
    const daemon = await startDaemon({ port: 0, quiet: true, shellDir: shell, homeDir: join(shell, 'none') });
    try {
      const state = (await readDaemon())!;
      const status = (): Promise<RuntimeStatus> => api<RuntimeStatus>(state, LIBRARY_ROUTES.runtimeStatus);
      const checked = await api<RuntimeStatus>(state, LIBRARY_ROUTES.runtimeCheck, {});
      assert.equal(checked.check?.available, next);
      assert.equal(checked.check?.size, (made.newer.says.deltas as Record<string, number>)[base]);
      assert.equal(checked.download, undefined);
      let during: RuntimeStatus['download'];
      reg.halfway = async () => {
        during = (await until(async () => ((await status()).download?.received ? status() : null))).download;
      };
      const result = await api<RuntimeUpdateResult>(state, LIBRARY_ROUTES.runtimeUpdate, {});
      assert.equal(result.installed, next);
      assert.equal(result.pending, true);
      assert.deepEqual({ version: during?.version, total: during?.total }, { version: next, total: bytes });
      assert.ok(during!.received > 0 && during!.received < bytes);
      assert.equal(paths().at(-1), file);
      assert.equal(reg.sent, bytes);
      const after = await status();
      assert.equal(after.download, undefined);
      assert.equal(after.pending, next);
      assert.ok(after.runtimes.some((runtime) => runtime.version === next && runtime.source === 'shared'));
      assert.ok(readFileSync(join(SHARED, next, 'vendor', 'open-artifacts.mjs')).equals(made.newer.tree.get('vendor/open-artifacts.mjs')!.data));
    } finally {
      await daemon.close();
      await registry!.close();
      registry = null;
    }
  }
});
