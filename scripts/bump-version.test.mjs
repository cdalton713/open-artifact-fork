/**
 * `scripts/bump-version.mjs`: one version in every place that keeps it, in a small repository made here
 * (OPEN_ARTIFACTS_BUMP_ROOT), and in this one.
 *
 * Run: node --test scripts/bump-version.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareVersions, currentVersion, differences, places } from './bump-version.mjs';
import { readBuiltinTypeIds } from './vendor-types.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts', 'bump-version.mjs');
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

it('orders versions as semver does', () => {
  const ordered = ['0.9.9', '0.10.0-alpha', '0.10.0-rc.2', '0.10.0-rc.10', '0.10.0', '0.10.1', '1.0.0'];
  for (let i = 1; i < ordered.length; i++) {
    assert.ok(compareVersions(ordered[i - 1], ordered[i]) < 0, `${ordered[i - 1]} < ${ordered[i]}`);
    assert.ok(compareVersions(ordered[i], ordered[i - 1]) > 0);
  }
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
});

describe('this repository', { skip: !existsSync(join(ROOT, '.git')) && 'not a git checkout' }, () => {
  it('has one version everywhere', () => {
    assert.deepEqual(differences(ROOT), [], 'set it with node scripts/bump-version.mjs <x.y.z>');
  });

  it('has a place in every plugin, built-in type and lockfile', () => {
    const files = places(ROOT).map(({ file }) => file);
    for (const type of readBuiltinTypeIds(ROOT)) assert.ok(files.includes(`artifact-types/${type}/artifact-type.json`), type);
    for (const lock of ['package-lock.json', 'apps/desktop/package-lock.json', 'deploy/cloudflare/package-lock.json']) assert.ok(files.includes(lock), lock);
    // A plugin folder whose manifest this does not know would stay behind at the next release.
    const tracked = execFileSync('git', ['grep', '-lF', `"version": "${currentVersion(ROOT)}"`, '--', 'plugins', 'packages', 'apps', 'deploy', 'artifact-types', ':!:*/test/*'], { cwd: ROOT, encoding: 'utf8' });
    assert.deepEqual(tracked.split('\n').filter((file) => file && !files.includes(file)), [], 'add where it is to PLACES in scripts/bump-version.mjs');
  });
});

describe('a repository', () => {
  const root = mkdtempSync(join(tmpdir(), 'oa-bump-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const write = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, OPEN_ARTIFACTS_BUMP_ROOT: root } });
  const lock = (version) => ({
    name: 'workspace',
    lockfileVersion: 3,
    packages: {
      '': { name: 'workspace', devDependencies: { typescript: '1.2.0' } },
      'node_modules/@openartifactsai/daemon': { resolved: 'packages/daemon', link: true },
      'node_modules/other': { version: '1.2.0', dependencies: { another: '1.2.0' } },
      'packages/daemon': { name: '@openartifactsai/daemon', version, dependencies: { '@openartifactsai/protocol': version, other: '1.2.0' } },
      'packages/protocol': { name: '@openartifactsai/protocol', version },
    },
  });
  const daemon = (version) => `{\n  "name": "@openartifactsai/daemon",\n  "version": "${version}",\n  "files": ["src", "bin"],\n  "dependencies": {\n    "@openartifactsai/protocol": "${version}",\n    "other": "1.2.0"\n  }\n}\n`;
  const places = {
    'packages/daemon/package.json': daemon,
    'packages/protocol/package.json': (v) => json({ name: '@openartifactsai/protocol', version: v }),
    'plugins/one/.one-plugin/plugin.json': (v) => `{ "name": "open-artifacts",\n  "version": "${v}", "keywords": ["a", "b"] }\n`,
    'plugins/two/two.plugin.json': (v) => json({ version: v }),
    'plugins/orca/orca-plugin.json': (v) => json({ version: v }),
    'plugins/hermes/plugin.yaml': (v) => `name: open-artifacts\nversion: ${v}\nrequires: 1.2.0\n`,
    'plugins/omp/skills/open-artifacts/SKILL.md': (v) => `---\nname: open-artifacts\ngenerated-by: open-artifacts ${v}\n---\n\nSince 1.2.0.\n`,
    'artifact-types/slides/artifact-type.json': (v) => `{\n  "slug": "slides",\n  "version": "${v}",\n  "formatVersion": "0.1.0",\n  "intents": ["deck", "slides"]\n}\n`,
    'package-lock.json': (v) => json(lock(v)),
  };
  const others = {
    'CHANGELOG.md': '## [1.2.0]\n',
    'docs/guide.md': 'Since 1.2.0.\n',
    'plugins/one/vendor/plugin.json': json({ version: '1.2.0' }),
    'plugins/_marketplace/plugin.json': json({ version: '1.2.0' }),
  };
  for (const [file, text] of Object.entries(places)) write(file, text('1.2.0'));
  for (const [file, text] of Object.entries(others)) write(file, text);
  write('.gitignore', 'vendor/\n');
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });
  const all = (version) => {
    for (const [file, text] of Object.entries(places)) assert.equal(read(file), text(version), file);
    for (const [file, text] of Object.entries(others)) assert.equal(read(file), text, file);
  };

  it('says what a dry run would change, and changes nothing', () => {
    const said = run('1.3.0', '--dry-run');
    assert.equal(said.status, 0, said.stderr);
    assert.match(said.stdout, /1\.2\.0 -> 1\.3\.0, 9 files to change \(dry run\)/);
    all('1.2.0');
  });

  it('refuses what is no version, an older one and an unknown option, and changes nothing', () => {
    for (const [args, why] of [[['1.3'], /not a version: 1\.3/], [['1.1.9'], /1\.1\.9 is older than 1\.2\.0/], [['1.3.0', '--force'], /unknown option --force/], [[], /usage/]]) {
      const said = run(...args);
      assert.equal(said.status, 1, args.join(' '));
      assert.match(said.stderr, why);
    }
    all('1.2.0');
  });

  it('sets the version everywhere, leaves every other number and the formatting, and names what still says the old one', () => {
    const said = run('v1.3.0');
    assert.equal(said.status, 0, said.stderr);
    all('1.3.0');
    assert.match(said.stdout, /1\.2\.0 is still in these/);
    assert.match(said.stdout, /docs\/guide\.md/);
    assert.doesNotMatch(said.stdout.split('is still in these')[1], /CHANGELOG|package-lock/);
    assert.equal(run('--check').status, 0);
  });

  it('--check names the places that differ, a new package that was not added to git included; the version here again mends them', () => {
    write('packages/protocol/package.json', places['packages/protocol/package.json']('1.2.0'));
    write('packages/new/package.json', json({ name: '@openartifactsai/new', version: '0.0.1' }));
    const said = run('--check');
    assert.equal(said.status, 1);
    assert.match(said.stderr, /packages\/protocol\/package\.json: version is 1\.2\.0/);
    assert.match(said.stderr, /packages\/new\/package\.json: version is 0\.0\.1/);
    assert.equal(run('1.3.0').status, 0);
    assert.equal(run('--check', '1.3.0').status, 0);
    assert.equal(run('--check', '1.4.0').status, 1);
    rmSync(join(root, 'packages/new'), { recursive: true });
    all('1.3.0');
  });

  it('changes nothing when one file has no version', () => {
    write('plugins/two/two.plugin.json', '{}\n');
    const said = run('1.4.0');
    assert.equal(said.status, 1);
    assert.match(said.stderr, /plugins\/two\/two\.plugin\.json: no version in it/);
    assert.equal(read('packages/daemon/package.json'), daemon('1.3.0'));
  });
});
