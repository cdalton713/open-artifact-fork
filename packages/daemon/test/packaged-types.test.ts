/**
 * A runtime an app packaged with some of the built-in types (`open-artifacts runtime pack`): what the daemon says of the
 * types left out, where it does not start, which copies of it stay, and the command itself. Which runtime a caller starts
 * is the kit's (`runtime-types.test.ts` there); the real package is packed and started by `e2e/runtime-pack.test.mjs`.
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import { runTestCli } from './cli-helper.ts';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { readDaemon, readRuntimesFile, runtimeFolderName, runtimeInfo } from '@openartifactsai/harness-kit';
import type { EmbeddingHost } from '@openartifactsai/protocol';
import { ownRuntime } from '../src/client.ts';
import { packagedTypes } from '../src/builtin-types.ts';
import { startDaemon } from '../src/daemon.ts';
import { builtinsHere, embeddingHost, packagedNotes, refusalHere, templateHere } from '../src/embedding-host.ts';
import { files } from '../src/paths.ts';
import { RuntimeManager, pruneShared, runtimeStatus, runtimeStatusText, updateRuntime } from '../src/runtime.ts';
import { loadSettings } from '../src/settings.ts';
import { TypeRegistry } from '../src/types.ts';
import { makeRuntime, runtimeTarball, startRegistry } from './runtime-fixtures.ts';

const SHARED = join(TEST_HOME, 'runtime');
const REPO_TYPES = join(import.meta.dirname, '..', '..', '..', 'artifact-types');
const ALL = readdirSync(REPO_TYPES);
const HOUR = 60 * 60_000;
const kept = { ...process.env };

function setHost(more: Partial<EmbeddingHost> | null): void {
  if (more) writeFileSync(files.host(), JSON.stringify({ schema: 1, harness: 'my-app', title: 'My App', ...more }));
  else rmSync(files.host(), { force: true });
  embeddingHost({ fresh: true });
}

/** Makes this process one of a runtime packaged with `types`: the others have their manifest only, as `runtime pack` leaves them. */
function packagedWith(types: string[]): string {
  const vendor = join(tempDir('open-artifacts-packaged-'), 'vendor');
  for (const id of ALL) {
    mkdirSync(join(vendor, 'artifact-types', id), { recursive: true });
    for (const file of types.includes(id) ? ['artifact-type.json', 'SKILL.md'] : ['artifact-type.json']) cpSync(join(REPO_TYPES, id, file), join(vendor, 'artifact-types', id, file));
  }
  writeFileSync(join(vendor, 'runtime.json'), JSON.stringify({ version: '1.0.0', packed: true, types }));
  process.env.OPEN_ARTIFACTS_BUILTIN_TYPES = join(vendor, 'artifact-types');
  return vendor;
}

afterEach(() => {
  for (const name of ['OPEN_ARTIFACTS_BUILTIN_TYPES', 'OPEN_ARTIFACTS_HOME', 'HOME', 'USERPROFILE', 'OPEN_ARTIFACTS_REGISTRY']) {
    if (kept[name] === undefined) delete process.env[name];
    else process.env[name] = kept[name];
  }
  setHost(null);
  for (const name of ['runtime', 'runtimes.json', 'runtime-update.json', 'settings.json']) rmSync(join(TEST_HOME, name), { recursive: true, force: true });
});

describe('the types left out', () => {
  test('are known, and refused with the reason: with the app that declared itself, and without one', () => {
    assert.equal(packagedTypes(), undefined);
    packagedWith(['design-system', 'slides', 'docs']);
    assert.deepEqual(packagedTypes(), ['design-system', 'slides', 'docs']);
    const registry = new TypeRegistry(loadSettings);
    assert.equal(registry.get('slides')?.enabled, true);
    assert.equal(registry.get('motion')?.enabled, false);
    assert.match(registry.get('motion')?.blocked?.reason ?? '', /packaged without motion artifacts/);
    assert.equal(registry.get('motion')?.blocked?.code, 'package');
    setHost({});
    assert.equal(new TypeRegistry(loadSettings).get('motion')?.blocked?.reason, 'My App was packaged without motion artifacts.');
    // Naming a type in host.json does not bring it.
    setHost({ types: { builtins: ['slides', 'motion'] } });
    assert.deepEqual(builtinsHere(), ['slides']);
    assert.equal(new TypeRegistry(loadSettings).get('motion')?.blocked?.code, 'package');
  });

  test('a template based on one of them only is refused; one with another base keeps that', () => {
    packagedWith(['docs']);
    assert.equal(refusalHere({ id: 'motion', scope: 'builtin', base: [] })?.code, 'package');
    assert.equal(refusalHere({ id: 'my-film', scope: 'installed', base: ['motion'] })?.reason, 'my-film makes motion artifacts, which this copy of Open Artifacts does not offer.');
    assert.equal(refusalHere({ id: 'my-text', scope: 'installed', base: ['docs'] }), null);
    assert.deepEqual(templateHere({ base: ['motion', 'docs'], templates: [] }).base, ['docs']);
  });
});

describe('a daemon of such a runtime', () => {
  test('says its types in daemon.json, and which types host.json offers that it does not have', async () => {
    packagedWith(['design-system', 'slides']);
    setHost({ types: { builtins: ['slides', 'sheets', 'motion'] } });
    assert.match(packagedNotes().join('\n'), /packaged with design-system, slides\n.*offers sheets, motion, which this copy does not have: add them with open-artifacts runtime pack/);
    const daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
    try {
      const state = (await readDaemon())!;
      assert.deepEqual(state.types, ['design-system', 'slides']);
      const refused = await fetch(`${state.url}/api/open-artifacts.artifacts.create`, { method: 'POST', headers: { 'content-type': 'application/json', origin: state.url }, body: JSON.stringify({ type: 'motion', title: 'Film' }) });
      assert.ok(refused.status >= 400, String(refused.status));
      assert.match(await refused.text(), /My App was packaged without motion artifacts/);
    } finally {
      await daemon.close();
    }
  });

  test('does not start in the home the agent apps share', async () => {
    const user = tempDir('open-artifacts-user-');
    process.env.HOME = user;
    process.env.USERPROFILE = user;
    process.env.OPEN_ARTIFACTS_HOME = join(homedir(), '.agents', 'open-artifacts');
    mkdirSync(process.env.OPEN_ARTIFACTS_HOME, { recursive: true });
    packagedWith(['slides']);
    await assert.rejects(startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: user }), (error: Error & { code?: string }) => {
      assert.equal(error.code, 'unsupported');
      assert.match(error.message, /packaged with slides only, for one app/);
      return true;
    });
    assert.equal(existsSync(join(process.env.OPEN_ARTIFACTS_HOME, 'daemon.json')), false);
    delete process.env.OPEN_ARTIFACTS_BUILTIN_TYPES;
    assert.deepEqual(packagedNotes(), []);
  });
});

describe('copies in the shared folder', () => {
  const P1 = { min: 1, max: 1 };
  const managerOf = (dir: string, version: string, lines: string[] = [], switchTo: (next: { version: string; types?: string[] }) => void = () => undefined): RuntimeManager =>
    new RuntimeManager({ version, own: { dir, version, protocols: P1 }, log: (line) => lines.push(line), broadcast: () => undefined, idle: () => true, connected: () => ['app'], switchTo });
  const shared = (version: string, types?: string[]): string => makeRuntime(join(SHARED, runtimeFolderName(version, types)), version, P1, types);
  const names = (): string[] => readdirSync(SHARED).sort();
  const age = (dir: string): void => utimesSync(dir, new Date(Date.now() - 2 * HOUR), new Date(Date.now() - 2 * HOUR));

  test('in one app’s home a copy of the same version with other types goes, once it is not new', async () => {
    const old = shared('1.0.0', ['slides']);
    shared('1.0.0', ['slides', 'docs']);
    const runningName = runtimeFolderName('1.0.0', ['slides', 'docs']);
    assert.deepEqual(await pruneShared({ running: '1.0.0', runningName, oneApp: true }), [], 'just made: a daemon may be about to start from it');
    age(old);
    age(join(SHARED, runningName));
    assert.deepEqual(await pruneShared({ running: '1.0.0', runningName, oneApp: false }), [], 'not where several apps start theirs');
    assert.deepEqual(await pruneShared({ running: '1.0.0', runningName, oneApp: true }), ['1.0.0']);
    assert.deepEqual(names(), [runningName]);
  });

  test('a copy is kept of what an app brings with more types, also when its version is there with fewer', async () => {
    const few = shared('2.0.0', ['slides']);
    const more = makeRuntime(tempDir('open-artifacts-host-'), '2.0.0', P1, ['slides', 'docs']);
    const manager = managerOf(few, '2.0.0');
    manager.hello('app', { protocols: P1, runtime: { dir: more, version: '2.0.0', update: 'bundled' } });
    await manager.settled();
    assert.deepEqual(names(), [runtimeFolderName('2.0.0', ['slides']), runtimeFolderName('2.0.0', ['slides', 'docs'])].sort());
    // The whole runtime has them all: one with fewer types adds nothing.
    shared('2.1.0');
    const less = makeRuntime(tempDir('open-artifacts-host-'), '2.1.0', P1, ['docs']);
    manager.hello('app', { protocols: P1, runtime: { dir: less, version: '2.1.0', update: 'bundled' } });
    await manager.settled();
    assert.equal(existsSync(join(SHARED, runtimeFolderName('2.1.0', ['docs']))), false);
    manager.close();
  });

  test('a daemon does not switch to a newer runtime without a type it has', async () => {
    const own = shared('3.0.0', ['slides', 'docs']);
    shared('3.1.0', ['slides']);
    const switched: string[] = [];
    const manager = managerOf(own, '3.0.0', [], (next) => switched.push(`${next.version} ${next.types?.join(',') ?? 'all'}`));
    manager.hello('app', { protocols: P1 });
    manager.tick();
    assert.deepEqual(switched, []);
    shared('3.2.0', ['slides', 'docs', 'motion']);
    manager.tick();
    assert.deepEqual(switched, ['3.2.0 slides,docs,motion']);
    manager.close();
  });

  test('the home the agent apps share records none', async () => {
    const user = tempDir('open-artifacts-user-');
    process.env.HOME = user;
    process.env.USERPROFILE = user;
    const home = join(user, '.agents', 'open-artifacts');
    process.env.OPEN_ARTIFACTS_HOME = home;
    mkdirSync(home, { recursive: true });
    const lines: string[] = [];
    const manager = managerOf(makeRuntime(tempDir('open-artifacts-own-'), '1.0.0'), '1.0.0', lines);
    manager.hello('app', { protocols: P1, runtime: { dir: makeRuntime(tempDir('open-artifacts-host-'), '4.0.0', P1, ['slides']), version: '4.0.0', update: 'bundled' } });
    await manager.settled();
    assert.match(lines.join('\n'), /app's runtime .* was packaged with slides only, and this home is for every agent app here; not recorded/);
    assert.deepEqual(readRuntimesFile(home).runtimes, []);
    assert.equal(existsSync(join(home, 'runtime')), false);
    manager.close();
  });

  test('installing a version puts the whole runtime there, whatever is under its name', async () => {
    const registry = await startRegistry([{ version: '99.1.0', tarball: runtimeTarball('99.1.0') }]);
    process.env.OPEN_ARTIFACTS_REGISTRY = registry.url;
    try {
      makeRuntime(join(SHARED, '99.1.0'), '99.1.0', P1, ['slides']);
      shared('99.0.0', ['slides']);
      await updateRuntime({ version: '99.1.0' });
      assert.equal(runtimeInfo(join(SHARED, '99.1.0'))?.types, undefined);
      assert.deepEqual(names(), [runtimeFolderName('99.0.0', ['slides']), '99.1.0'].sort());
      assert.match(runtimeStatusText(runtimeStatus({ running: null })), /99\.0\.0.*only slides/);
    } finally {
      await registry.close();
    }
  });
});

describe('open-artifacts runtime pack', () => {
  /** A stand-in of the npm package with every built-in type's manifest. */
  function whole(): string {
    const dir = makeRuntime(tempDir('open-artifacts-cli-'), '1.2.3');
    const put = (path: string, text: string): void => {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    put('vendor/runtime.json', JSON.stringify({ version: '1.2.3' }));
    put('vendor/type-server/files.json', JSON.stringify({ moved: {}, types: {} }));
    for (const id of ALL) {
      put(`vendor/artifact-types/${id}/artifact-type.json`, readFileSync(join(REPO_TYPES, id, 'artifact-type.json'), 'utf8'));
      put(`vendor/type-server/editors/${id}/index.html`, id.repeat(1000));
    }
    return dir;
  }

  test('makes a runtime with the listed types, says what went in and what is left out, and adds more later', async () => {
    const from = whole();
    const to = join(tempDir('open-artifacts-app-'), 'runtime');
    const made = await runTestCli(['runtime', 'pack', to, '--types', 'slides, docs', '--from', from]);
    assert.equal(made.code, 0, made.stderr);
    assert.match(made.stdout, /^Packed Open Artifacts 1\.2\.3 in .* with .*slides.*\.\ndesign-system went in too: a type you listed uses it\.\n\d+\.\d MB \(the whole runtime: \d+\.\d MB\)\. Left out: .*motion/);
    assert.deepEqual(runtimeInfo(to)?.types?.slice().sort(), ['design-system', 'docs', 'slides']);
    const added = await runTestCli(['runtime', 'pack', to, '--add', 'sheets', '--from', from, '--json']);
    assert.equal(added.code, 0, added.stderr);
    assert.deepEqual((JSON.parse(added.stdout) as { types: string[] }).types.slice().sort(), ['design-system', 'docs', 'sheets', 'slides']);
    assert.equal(await readDaemon(), null, 'it starts no daemon');
  });

  test('says what is missing', async () => {
    const to = join(tempDir('open-artifacts-app-'), 'runtime');
    const from = whole();
    for (const [args, says] of [
      [[to], /runtime pack <folder> --types/],
      [['--types', 'docs'], /runtime pack <folder> --types/],
      [[to, '--types', 'docs', '--add', 'slides'], /runtime pack <folder> --types/],
      [[to, '--types', 'film', '--from', from], /has no film.*\n.*It has .*motion/],
      [[to, '--add', 'docs', '--from', from], /holds no runtime that runtime pack made/],
      [[to, '--types', 'docs', '--from', tempDir()], /is not the folder of an @openartifactsai\/cli/],
      // From source this command is no runtime.
      ...(ownRuntime().dir ? [] : [[[to, '--types', 'docs'], /runs from its source/] as const]),
    ] as const) {
      const out = await runTestCli(['runtime', 'pack', ...args]);
      assert.notEqual(out.code, 0, args.join(' '));
      assert.match(out.stderr, says);
      assert.equal(existsSync(to), false);
    }
  });
});
