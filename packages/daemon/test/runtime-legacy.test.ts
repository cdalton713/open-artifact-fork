/**
 * Runtime folders and updates across the rename to Open Artifacts (`LEGACY_RUNTIME` in the kit's `runtimes.ts`,
 * `runtime.ts` here, scripts/legacy-runtime.mjs): a runtime folder of 0.22 (`scripts/open-artifact.mjs`, the
 * `openArtifact` package field) is still a candidate and is still copied when its adapter registers it; the variables
 * a 0.22 launcher set are dropped like the new ones; a runtime installed as the bridge (`@open-artifact/cli` 0.23.0)
 * updates from `@openartifactsai/cli`; a mirror set up for the old npm scope still serves updates.
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { LEGACY_RUNTIME, RUNTIME_ENTRY, daemonStartPlan, rankRuntimes, runtimeCandidates, runtimeEnv, runtimeInfo } from '@openartifactsai/harness-kit';
import { RuntimeManager, checkForUpdate, chooseVersion, registryUrl, unusable, updateRuntime } from '../src/runtime.ts';
import { makeRuntime, runtimeTarball, sri, startRegistry, tarball, type FakeRegistry } from './runtime-fixtures.ts';

const SHARED = join(TEST_HOME, 'runtime');
const P1 = { min: 1, max: 1 };
let registry: FakeRegistry | null = null;

beforeEach(() => {
  for (const name of ['runtime', 'runtime-update.json', 'runtimes.json', 'settings.json']) rmSync(join(TEST_HOME, name), { recursive: true, force: true });
});
afterEach(async () => {
  await registry?.close();
  registry = null;
  process.env.OPEN_ARTIFACTS_REGISTRY = 'http://127.0.0.1:9/';
});

/** A runtime folder as Open Artifact 0.22 made it: the old entry, bundle, package name and field, nothing new. */
function makeOldRuntime(dir: string, version: string, protocols = P1): string {
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'vendor'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: LEGACY_RUNTIME.packageName, version, [LEGACY_RUNTIME.packageField]: { protocols } }));
  writeFileSync(join(dir, LEGACY_RUNTIME.entry), `console.log('runtime ${version}');\n`);
  writeFileSync(join(dir, LEGACY_RUNTIME.bundle), `// daemon ${version}\n`);
  return dir;
}

/** The bridge as npm installs it: this release's folder (both entries, both fields) under the old package name. */
function makeBridgeRuntime(dir: string, version: string): string {
  makeRuntime(dir, version);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: LEGACY_RUNTIME.packageName, version, openArtifacts: { protocols: P1 }, [LEGACY_RUNTIME.packageField]: { protocols: P1 } }));
  writeFileSync(join(dir, LEGACY_RUNTIME.entry), "await import('./open-artifacts.mjs');\n");
  writeFileSync(join(dir, LEGACY_RUNTIME.bundle), "await import('./open-artifacts.mjs');\n");
  return dir;
}

test('a runtime folder of 0.22 is still a runtime: its entry, its version, the protocols of its package field', () => {
  const old = makeOldRuntime(join(SHARED, '0.22.0'), '0.22.0', { min: 1, max: 2 });
  assert.deepEqual(runtimeInfo(old), { bin: join(old, LEGACY_RUNTIME.entry), version: '0.22.0', protocols: { min: 1, max: 2 } });
  // A folder of this release carries both entries and both fields: the new ones are what it is read by.
  const both = makeBridgeRuntime(tempDir('open-artifacts-both-'), '0.23.0');
  writeFileSync(join(both, 'package.json'), JSON.stringify({ version: '0.23.0', openArtifacts: { protocols: { min: 1, max: 3 } }, [LEGACY_RUNTIME.packageField]: { protocols: P1 } }));
  assert.deepEqual(runtimeInfo(both), { bin: join(both, RUNTIME_ENTRY), version: '0.23.0', protocols: { min: 1, max: 3 } });
  // Neither entry: no runtime.
  rmSync(join(old, LEGACY_RUNTIME.entry));
  assert.equal(runtimeInfo(old), null);
});

test('old and new folders are candidates side by side; the newest starts, by whichever entry it has', () => {
  makeOldRuntime(join(SHARED, '0.22.0'), '0.22.0');
  const host = makeOldRuntime(tempDir('open-artifacts-old-host-'), '0.21.0');
  writeFileSync(join(TEST_HOME, 'runtimes.json'), JSON.stringify({ runtimes: [{ dir: host, version: '0.21.0', harness: 'old-app' }] }));
  const ranked = rankRuntimes(runtimeCandidates(TEST_HOME), { protocols: P1 });
  assert.deepEqual(ranked.map((c) => `${c.version}:${c.source}`), ['0.22.0:shared', '0.21.0:registered']);
  assert.equal(ranked[0]?.bin, join(SHARED, '0.22.0', LEGACY_RUNTIME.entry));
  makeBridgeRuntime(join(SHARED, '0.23.0'), '0.23.0');
  const plan = daemonStartPlan({ env: { OPEN_ARTIFACTS_HOME: TEST_HOME } });
  assert.equal(plan.tries[0]?.version, '0.23.0');
  assert.equal(plan.tries[0]?.bin, join(SHARED, '0.23.0', RUNTIME_ENTRY));
});

test('the variables a 0.22 launcher set are dropped like the new ones when another runtime starts', () => {
  const own = makeOldRuntime(tempDir('open-artifacts-old-own-'), '0.22.0');
  const chosen = makeRuntime(join(SHARED, '0.23.0'), '0.23.0');
  const [candidate] = runtimeCandidates(TEST_HOME);
  assert.equal(candidate?.dir, chosen);
  const env = runtimeEnv(
    {
      OPEN_ARTIFACT_DAEMON_BIN: join(own, LEGACY_RUNTIME.bundle),
      OPEN_ARTIFACT_SHELL_DIR: join(own, 'vendor', 'shell'),
      OPEN_ARTIFACT_HARNESS_PROFILES: '/elsewhere/harnesses',
      OPEN_ARTIFACT_HOME: TEST_HOME,
    },
    candidate!,
    [{ source: 'own', dir: own, bin: join(own, LEGACY_RUNTIME.entry), version: '0.22.0', protocols: P1 }],
  );
  assert.equal(env.OPEN_ARTIFACT_DAEMON_BIN, undefined);
  assert.equal(env.OPEN_ARTIFACT_SHELL_DIR, undefined);
  assert.equal(env.OPEN_ARTIFACT_HARNESS_PROFILES, '/elsewhere/harnesses', 'not in another runtime: kept');
  assert.equal(env.OPEN_ARTIFACT_HOME, TEST_HOME, 'not a runtime variable: kept');
});

test('the daemon records the runtime a 0.22 adapter registers, and keeps a copy of it when it is the newest', async () => {
  const host = makeOldRuntime(tempDir('open-artifacts-old-host-'), '5.0.0');
  const manager = new RuntimeManager({ version: '1.0.0', log: () => undefined, broadcast: () => undefined, idle: () => true, connected: () => ['old-app'], switchTo: () => undefined });
  manager.hello('old-app', { protocols: P1, runtime: { dir: host, version: '5.0.0' } });
  await manager.settled();
  assert.equal(existsSync(join(SHARED, '5.0.0', LEGACY_RUNTIME.entry)), true);
  assert.equal(runtimeCandidates(TEST_HOME).find((c) => c.source === 'shared')?.version, '5.0.0');
  manager.close();
});

test('a runtime installed as the bridge (@open-artifact/cli) updates from @openartifactsai/cli', async () => {
  const bridge = makeBridgeRuntime(join(SHARED, '98.23.0'), '98.23.0');
  registry = await startRegistry([
    { version: '98.23.0', tarball: runtimeTarball('98.23.0') },
    { version: '98.24.0', tarball: runtimeTarball('98.24.0') },
  ]);
  process.env.OPEN_ARTIFACTS_REGISTRY = registry.url;
  const own = { dir: bridge, version: '98.23.0', protocols: P1 };
  const check = await checkForUpdate({ own });
  assert.equal(check.available, '98.24.0');
  const result = await updateRuntime({ own, running: '98.23.0' });
  assert.equal(result.installed, '98.24.0');
  assert.equal(result.pending, true);
  assert.deepEqual(readdirSync(SHARED).filter((name) => !name.startsWith('.')).sort(), ['98.23.0', '98.24.0']);
  // Only the new package was asked for.
  assert.ok(registry.requests.every((r) => r.path === '/@openartifactsai%2fcli' || r.path.startsWith('/tarballs/')), JSON.stringify(registry.requests.map((r) => r.path)));
  // Once newer, the daemon starts from the new package's folder.
  assert.equal(daemonStartPlan({ env: { OPEN_ARTIFACTS_HOME: TEST_HOME } }).tries[0]?.bin, join(SHARED, '98.24.0', RUNTIME_ENTRY));
});

test('an update is the new package only: a tarball named @open-artifact/cli is refused', async () => {
  const old = tarball([
    { name: 'package/package.json', data: JSON.stringify({ name: LEGACY_RUNTIME.packageName, version: '98.30.0' }) },
    { name: `package/${LEGACY_RUNTIME.entry.split('\\').join('/')}`, data: '' },
  ]);
  registry = await startRegistry([{ version: '98.30.0', tarball: old }]);
  process.env.OPEN_ARTIFACTS_REGISTRY = registry.url;
  await assert.rejects(updateRuntime({ version: '98.30.0' }), /is not @openartifactsai\/cli@98\.30\.0/);
  assert.equal(existsSync(join(SHARED, '98.30.0')), false);
});

test('a version that says its protocols by the old field is judged by them', () => {
  const dist = (v: string) => ({ tarball: `http://127.0.0.1/${v}.tgz`, integrity: sri(Buffer.from(v)) });
  assert.equal(unusable({ version: '98.1.0', [LEGACY_RUNTIME.packageField]: { protocols: { min: 7, max: 7 } }, dist: dist('98.1.0') } as never, { required: [P1] }), 'speaks Harness API 7–7, which an adapter here does not');
  const versions = {
    '98.1.0': { version: '98.1.0', [LEGACY_RUNTIME.packageField]: { protocols: P1 }, dist: dist('98.1.0') },
    '98.2.0': { version: '98.2.0', [LEGACY_RUNTIME.packageField]: { protocols: { min: 7, max: 7 } }, dist: dist('98.2.0') },
  };
  assert.equal(chooseVersion({ versions } as never, { required: [P1] })?.version, '98.1.0');
});

test('the registry: a mirror set up for the old npm scope still counts, after the new scope', () => {
  const saved = process.env.OPEN_ARTIFACTS_REGISTRY;
  delete process.env.OPEN_ARTIFACTS_REGISTRY;
  try {
    const old = `${LEGACY_RUNTIME.packageName.split('/')[0]}:registry`;
    const rc = join(tempDir('open-artifacts-npmrc-'), '.npmrc');
    writeFileSync(rc, `registry=https://a.example/\n${old}=https://old.example/\n`);
    assert.equal(registryUrl({ NPM_CONFIG_USERCONFIG: rc }), 'https://old.example/');
    writeFileSync(rc, `registry=https://a.example/\n${old}=https://old.example/\n@openartifactsai:registry=https://new.example/\n`);
    assert.equal(registryUrl({ NPM_CONFIG_USERCONFIG: rc }), 'https://new.example/');
    assert.equal(registryUrl({ NPM_CONFIG_USERCONFIG: '/nonexistent', [`npm_config_${old}`]: 'https://env-old.example' }), 'https://env-old.example/');
    assert.equal(registryUrl({ NPM_CONFIG_USERCONFIG: '/nonexistent', [`npm_config_${old}`]: 'https://env-old.example', 'npm_config_@openartifactsai:registry': 'https://env-new.example' }), 'https://env-new.example/');
  } finally {
    process.env.OPEN_ARTIFACTS_REGISTRY = saved;
  }
});
