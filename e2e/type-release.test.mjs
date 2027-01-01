// An artifact carried between computers on different releases of Open Artifacts, as a synced or copied folder is. The
// built-in types have the version of every release, so what an artifact records is the release that last changed how its
// type writes its files (`formatVersion` in artifact-type.json), and only an older computer than that is kept from
// writing it.
//
//  (a) `types list` says the release's version for each built-in type; an artifact made here records the format.
//  (b) A computer on 0.43.4 or before, whose built-in types all say 0.1.0, goes on writing what this release wrote.
//  (c) What a later release with a new format wrote is read-only here: refused with `newer_release`, left as it was.
//
// The built runtime (skills/open-artifacts), its own command and daemon, one home per computer; the other releases are
// its built-in types with another artifact-type.json. Nothing reaches the network. No browser. Needs `npm run build` and
// `node scripts/build-skill.mjs`; skipped, and says why, otherwise.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { stopDaemon } from '@openartifactsai/harness-kit';
import { agentVariables } from '../packages/daemon/src/agent-session.ts';
import { run } from './lib/cli.mjs';
import { quietEnv } from './lib/no-browser.mjs';
import { removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const SKILL = path.join(repoRoot, 'skills', 'open-artifacts');
const VENDOR = path.join(SKILL, 'vendor');
const missing = ['scripts/open-artifacts.mjs', 'vendor/open-artifacts.mjs', 'vendor/runtime.json', 'vendor/artifact-types/page/artifact-type.json'].filter(f => !fs.existsSync(path.join(SKILL, f)));
const skip = missing.length ? `the skill folder is not built (npm run build, node scripts/build-skill.mjs): no ${missing.join(', ')}` : false;
if (skip) console.log(`# type-release: skipped: ${skip}`);

const agentVars = agentVariables([path.join(repoRoot, 'packages', 'daemon', 'harnesses')]);
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const page = text => `<!doctype html><title>Ferry times</title><p>${text}</p>\n`;

describe('an artifact on computers of different releases', { skip }, () => {
  const root = tmpDir('type-release');
  const homes = [];
  after(async () => {
    for (const home of homes) await stopDaemon({ home });
    removeTmp();
  });

  /** A computer whose built-in types have the manifests `change` makes of this build's (none: as they are). */
  function computer(name, change) {
    const home = path.join(root, name, 'home');
    const work = path.join(root, name, 'work');
    const vendor = path.join(root, name, 'vendor');
    fs.mkdirSync(work, { recursive: true });
    fs.cpSync(path.join(VENDOR, 'artifact-types'), path.join(vendor, 'artifact-types'), { recursive: true });
    for (const entry of fs.readdirSync(VENDOR)) if (entry !== 'artifact-types') fs.symlinkSync(path.join(VENDOR, entry), path.join(vendor, entry), fs.statSync(path.join(VENDOR, entry)).isDirectory() ? 'junction' : 'file');
    for (const type of change ? fs.readdirSync(path.join(vendor, 'artifact-types')) : []) {
      const file = path.join(vendor, 'artifact-types', type, 'artifact-type.json');
      fs.writeFileSync(file, JSON.stringify(change(readJson(file)), null, 2));
    }
    homes.push(home);
    // None of this shell's own: its home, remote or extra types, and no agent's session.
    const inherited = Object.entries(process.env).filter(([key]) => (!/^OPEN_ARTIFACTS?_/.test(key) || key in quietEnv) && !agentVars.has(key) && key !== 'NODE_TEST_CONTEXT' && key !== 'NODE_OPTIONS');
    const env = {
      ...Object.fromEntries(inherited),
      HOME: path.join(root, name),
      OPEN_ARTIFACTS_HOME: home,
      OPEN_ARTIFACTS_BUILTIN_TYPES: path.join(vendor, 'artifact-types'),
      OPEN_ARTIFACTS_PORT: '0',
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_REGISTRY: 'http://127.0.0.1:9/',
      OPEN_ARTIFACTS_RUNTIME_UPDATE: 'off',
    };
    const command = (...args) => run(path.join(SKILL, 'scripts', 'open-artifacts.mjs'), args, { cwd: work, env });
    const artifact = input => command('artifact', JSON.stringify(input));
    return {
      command,
      artifact,
      /** Makes a page here: its folder. */
      async make(text) {
        const folder = path.join(work, 'made');
        const said = await artifact({ action: 'publish', type_url: 'open-artifacts://type/page', folder, title: 'Ferry times', files: { 'index.html': page(text) }, open: 'never' });
        assert.equal(said.code, 0, said.stderr || said.stdout);
        return folder;
      },
      /** Takes a copy of `from` in, as a synced folder comes: its url and folder here. */
      async take(from) {
        const folder = path.join(work, 'taken');
        fs.cpSync(from, folder, { recursive: true });
        const said = await artifact({ action: 'adopt', folder, type_url: 'open-artifacts://type/page' });
        assert.equal(said.code, 0, said.stderr || said.stdout);
        return { folder, url: `open-artifacts://artifact/${/art_[0-9a-z]+/.exec(said.stdout)[0]}` };
      },
      write: (url, text) => artifact({ action: 'publish', url, files: { 'index.html': page(text) }, open: 'never' }),
    };
  }
  const releaseOf = folder => readJson(path.join(folder, '.artifact.json')).release;
  const textOf = folder => fs.readFileSync(path.join(folder, 'index.html'), 'utf8');

  const release = readJson(path.join(VENDOR, 'runtime.json')).version;
  const { formatVersion } = readJson(path.join(VENDOR, 'artifact-types', 'page', 'artifact-type.json'));
  const here = computer('here');
  let made;

  it('the built-in types have the release’s version, and an artifact records its format', T, async () => {
    const listed = await here.command('types', 'list', '--json');
    assert.equal(listed.code, 0, listed.stderr);
    const builtin = (Array.isArray(listed.json) ? listed.json : listed.json.types).filter(type => type.scope === 'builtin');
    assert.equal(builtin.length, fs.readdirSync(path.join(VENDOR, 'artifact-types')).length);
    for (const type of builtin) assert.equal(type.version, release, type.id);
    made = await here.make('Every hour');
    assert.equal(releaseOf(made), formatVersion);
  });

  it('a computer on 0.43.4 goes on writing what this release wrote', T, async () => {
    const before = computer('before', ({ formatVersion: _none, ...manifest }) => ({ ...manifest, version: '0.1.0' }));
    const { folder, url } = await before.take(made);
    const read = await before.artifact({ action: 'read', url });
    assert.doesNotMatch(read.stdout, /read_only|Read-only here/);
    const wrote = await before.write(url, 'Every half hour');
    assert.equal(wrote.code, 0, wrote.stderr || wrote.stdout);
    assert.match(textOf(folder), /Every half hour/);
  });

  it('what a later release with a new format wrote is read-only here', T, async () => {
    const later = computer('later', manifest => ({ ...manifest, version: '99.1.0', formatVersion: '99.0.0' }));
    const theirs = await later.take(made);
    const wrote = await later.write(theirs.url, 'Twice a day');
    assert.equal(wrote.code, 0, wrote.stderr || wrote.stdout);
    assert.equal(releaseOf(theirs.folder), '99.0.0', 'the release that brought the format, not the one that wrote');

    const { folder, url } = await here.take(theirs.folder);
    const read = await here.artifact({ action: 'read', url });
    assert.match(read.stdout, /Read-only here: page 99\.0\.0 wrote this artifact/);
    const refused = await here.write(url, 'Never');
    assert.notEqual(refused.code, 0);
    assert.match(refused.stdout + refused.stderr, /newer_release|written by page 99\.0\.0/);
    assert.match(textOf(folder), /Twice a day/);
    assert.equal(releaseOf(folder), '99.0.0');
  });
});
