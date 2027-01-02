/**
 * `scripts/build-deltas.mjs` and `scripts/cli-metadata.mjs`: what a release's package.json says of its deltas, and that
 * those make the package npm would publish. A small package stands for the cli, and the registry is a fake one on
 * 127.0.0.1; npm itself packs.
 *
 * Run: node --test scripts/build-deltas.test.mjs
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { contentOf, proveDelta } from '../packages/daemon/src/runtime-delta-build.ts';
import { readDelta } from '../packages/daemon/src/runtime-delta.ts';
import { carry, listed, pair, release } from '../packages/daemon/test/runtime-delta-fixtures.ts';
import { startRegistry, tarball } from '../packages/daemon/test/runtime-fixtures.ts';
import { buildDeltas, buildPublishedDelta, releasesOf } from './build-deltas.mjs';
import { describePackage, stagedPackage } from './cli-metadata.mjs';
import { npmPack } from './npm-package.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), 'build-deltas.mjs');
const dirs = [];
let registry;

afterEach(async () => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  await registry?.close();
  registry = undefined;
});

/** Runs the script as the workflow does. Not execFileSync: the registry answers from this process. */
const run = (npm, env) =>
  new Promise((done) => execFile(process.execPath, [SCRIPT, '--npm', npm], { env: { ...process.env, ...env }, encoding: 'utf8' }, (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr })));

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** A staged release as build-npm.mjs leaves it: its digest and its size, no deltas. Returns the folder of the packages. */
function staged(version) {
  const root = mkdtempSync(join(tmpdir(), 'oa deltas-'));
  dirs.push(root);
  const npm = join(root, 'npm');
  const cli = carry(release(version, { newer: true }), join(npm, 'cli'), 'npm');
  const { tree, size } = stagedPackage(cli);
  describePackage(cli, tree, { size });
  return npm;
}

/** The package of the deltas as a maintainer claimed it: with one version, of two old releases. */
const CLAIMED = { name: '@openartifactsai/cli-delta', version: '97.1.0-from.97.0.0', tarball: tarball([{ name: 'package/package.json', data: '{}' }]) };
const serve = async (...versions) => (registry = await startRegistry(versions, [CLAIMED]));
const old = (version, more = {}) => ({ ...listed(release(version)), says: {}, ...more });

test('deltas from the last five releases, listed in the package they make', async () => {
  await serve(
    ...['97.9.0', '98.0.0', '98.0.1', '98.0.2', '98.0.10', '98.1.0'].map((version) => old(version)),
    old('98.1.1', { deprecated: 'broken' }),
    old('98.2.0-rc.0'),
    old('99.0.0'),
  );
  const npm = staged('98.2.0');
  const sizes = await buildDeltas(npm, { registry: registry.url });
  const from = ['98.1.0', '98.0.10', '98.0.2', '98.0.1', '98.0.0'];
  assert.deepEqual(Object.keys(sizes).sort(), [...from].sort(), 'stable, not withdrawn, older; the newest five');
  assert.deepEqual(readdirSync(`${npm}-deltas`).sort(), [...from].sort());
  assert.equal(registry.requests.filter(({ path }) => path.startsWith('/tarballs/')).length, 5, 'nothing else is downloaded');
  assert.equal(existsSync(`${npm}-deltas-draft`), false);

  const pkg = readJson(join(npm, 'cli', 'package.json'));
  assert.deepEqual(pkg.openArtifacts.deltas, sizes);
  const { tree, size } = stagedPackage(join(npm, 'cli'));
  assert.equal(pkg.openArtifacts.content, contentOf(tree), 'the digest of what npm publishes, sizes included');
  assert.ok(Math.abs(pkg.openArtifacts.size - size) < 400, `${pkg.openArtifacts.size} is about ${size}`);
  for (const version of from) {
    const dir = join(`${npm}-deltas`, version);
    const packed = npmPack(dir);
    const own = readJson(join(dir, 'package.json'));
    assert.equal(own.name, '@openartifactsai/cli-delta');
    assert.equal(own.version, `98.2.0-from.${version}`);
    assert.deepEqual(own.publishConfig, { access: 'public', tag: 'delta' });
    assert.match(own.repository.url, /github\.com\/openartifactsai\/open-artifacts/);
    assert.equal(own.dependencies ?? own.scripts ?? own.bin, undefined);
    assert.ok(Math.abs(sizes[version] - packed.length) < 400, `${version}: ${sizes[version]} is about ${packed.length}`);
    // What an update does with it, to the release npm has.
    await proveDelta(readDelta(packed, { from: version, to: '98.2.0' }), release(version).tree, pkg.openArtifacts.content);
  }
  await assert.rejects(buildDeltas(npm, { registry: registry.url }), /lists its deltas already/);
});

test('a release that cannot be downloaded as npm has it is left out, and the others are made', async () => {
  await serve(old('98.0.0', { integrity: 'sha512-AAAA' }), old('98.0.1', { interrupt: true }), old('98.1.0', { interrupt: 1 }));
  const npm = staged('98.2.0');
  assert.deepEqual(Object.keys(await buildDeltas(npm, { registry: registry.url })), ['98.1.0']);
  const tries = (version) => registry.requests.filter(({ path }) => path === `/tarballs/${version}.tgz`).length;
  assert.deepEqual(['98.0.0', '98.0.1', '98.1.0'].map(tries), [1, 2, 2], 'one that broke off is tried once more, one with other bytes is not');
  assert.deepEqual(readdirSync(`${npm}-deltas`), ['98.1.0']);
  assert.deepEqual(Object.keys(readJson(join(npm, 'cli', 'package.json')).openArtifacts.deltas), ['98.1.0']);
});

test('the releases are downloaded before the staged package is packed', () => {
  // npm packs the real one in some seconds, in which nothing else runs here and a registry closes its idle connection.
  const source = readFileSync(SCRIPT, 'utf8');
  const body = source.slice(source.indexOf('export async function buildDeltas'));
  assert.ok(body.indexOf('publishedPackage(packument') > 0 && body.indexOf('publishedPackage(packument') < body.indexOf('stagedPackage(cli)'));
});

test('a delta that saves little is left out', async () => {
  // Nothing of it is in the release: the delta would be the whole package.
  await serve({ version: '98.1.0', tarball: tarball([{ name: 'package/package.json', data: '{}' }]) });
  const npm = staged('98.2.0');
  assert.deepEqual(await buildDeltas(npm, { registry: registry.url }), {});
  assert.equal(existsSync(`${npm}-deltas`), false);
  assert.deepEqual(readJson(join(npm, 'cli', 'package.json')).openArtifacts.deltas, {});
});

test('no deltas to a pre-release, nor to a first release', async () => {
  await serve(old('98.1.0'));
  const npm = staged('98.2.0-rc.0');
  const before = readFileSync(join(npm, 'cli', 'package.json'), 'utf8');
  assert.deepEqual(await buildDeltas(npm, { registry: registry.url }), {});
  assert.equal(registry.requests.length, 0);
  const first = staged('98.0.0');
  assert.deepEqual(await buildDeltas(first, { registry: registry.url }), {});
  assert.equal(readFileSync(join(npm, 'cli', 'package.json'), 'utf8'), before);
});

test('until the package of the deltas is claimed, none are made or listed, and a warning says how', async () => {
  registry = await startRegistry([old('98.1.0')]);
  const npm = staged('98.2.0');
  const file = join(npm, 'cli', 'package.json');
  const before = readFileSync(file, 'utf8');
  const { code, stdout, stderr } = await run(npm, { npm_config_registry: registry.url, GITHUB_ACTIONS: 'true' });
  assert.equal(code, 0, stderr);
  assert.match(stdout, /^::warning::npm deltas: @openartifactsai\/cli-delta is not on npm yet, .*node scripts\/publish-npm\.mjs --claim$/m);
  assert.equal(readFileSync(file, 'utf8'), before, 'the digest and the size stay as they were staged');
  const { openArtifacts } = JSON.parse(before);
  assert.ok(openArtifacts.content && openArtifacts.size && !('deltas' in openArtifacts));
  assert.equal(existsSync(`${npm}-deltas`), false);
  assert.deepEqual(registry.requests.map(({ path }) => path), ['/@openartifactsai%2fcli-delta'], 'no release is downloaded for nothing');
});

test('a registry that does not say whether it has the package is trouble, not a no', async () => {
  for (const status of [403, 429, 500]) {
    registry = await startRegistry([old('98.1.0')], [{ ...CLAIMED, status }]);
    const npm = staged('98.2.0');
    const before = readFileSync(join(npm, 'cli', 'package.json'), 'utf8');
    await assert.rejects(buildDeltas(npm, { registry: registry.url }), new RegExp(`answered ${status}`));
    assert.equal(readFileSync(join(npm, 'cli', 'package.json'), 'utf8'), before);
    assert.equal(existsSync(`${npm}-deltas`), false);
    await registry.close();
  }
  registry = undefined;
});

test('a release npm has already: the deltas it lists, to the package npm has, and this build is left as it is', async () => {
  const { older, newer } = await pair('98.1.0', '98.2.0');
  await serve(old('98.0.0'), listed(older), listed(newer));
  const npm = staged('98.2.0');
  // This build is not the same, byte by byte, as the one that was published.
  writeFileSync(join(npm, 'cli', 'vendor', 'new.txt'), 'built on another day\n');
  const before = readFileSync(join(npm, 'cli', 'package.json'), 'utf8');
  assert.deepEqual(Object.keys(await buildDeltas(npm, { registry: registry.url })), ['98.1.0']);
  assert.equal(readFileSync(join(npm, 'cli', 'package.json'), 'utf8'), before);
  const delta = readDelta(npmPack(join(`${npm}-deltas`, '98.1.0')), { from: '98.1.0', to: '98.2.0' });
  await proveDelta(delta, older.tree, newer.says.content);
});

test('when it fails, the package is as it was and the run says so', async () => {
  const npm = staged('98.2.0');
  const before = readFileSync(join(npm, 'cli', 'package.json'), 'utf8');
  const failed = await run(npm, { npm_config_registry: 'http://127.0.0.1:9/' });
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /^npm deltas: /);
  assert.equal(readFileSync(join(npm, 'cli', 'package.json'), 'utf8'), before);
  assert.equal(existsSync(`${npm}-deltas`), false);
  // The same package, once the registry answers.
  await serve(old('98.1.0'));
  const done = await run(npm, { npm_config_registry: registry.url });
  assert.equal(done.code, 0, done.stderr);
  assert.match(done.stdout, /98\.2\.0-from\.98\.1\.0 {2}0\.0\d MB \(the whole package: 0\.\d\d MB\)/);
});

test('the first version of the package is a delta between two releases npm has, made before npm has the package', async () => {
  registry = await startRegistry([old('98.0.0'), old('98.1.0'), { version: '98.2.0', tarball: release('98.2.0', { newer: true }).tarball }, old('98.3.0-rc.1')]);
  const root = mkdtempSync(join(tmpdir(), 'oa-deltas-'));
  dirs.push(root);
  await buildPublishedDelta(join(root, 'claim'), { registry: registry.url });
  const pkg = readJson(join(root, 'claim', 'package.json'));
  assert.equal(pkg.version, '98.2.0-from.98.1.0');
  readDelta(npmPack(join(root, 'claim')), { from: '98.1.0', to: '98.2.0' });
});

test('releases in order of their versions, not their text', () => {
  const versions = Object.fromEntries(['0.9.0', '0.10.0', '0.10.0-rc.1', 'x', '0.2.0'].map((version) => [version, { version }]));
  assert.deepEqual(releasesOf({ versions }), ['0.10.0', '0.9.0', '0.2.0']);
  assert.deepEqual(releasesOf({}), []);
});
