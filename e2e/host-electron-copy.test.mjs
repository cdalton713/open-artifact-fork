// End-to-end test of publishing from a daemon that Electron's Node runs, as Open Artifacts Desktop and other apps built
// on Electron run it (ELECTRON_RUN_AS_NODE=1): what it publishes keeps its local copy (issue #230).
//
// Electron's Node makes Buffers of at most 2^35 - 1 bytes (V8's sandbox), Node of 2^53 - 1, and zlib refuses a
// `maxOutputLength` past that. Keeping the copy read the published zip with `Number.MAX_SAFE_INTEGER` as its limit, so
// under Electron every publish logged "could not keep what was published" and the artifact was left with no copy.
//
// The real Node host, and a daemon from source run by the Electron that apps/desktop installs (or the one `E2E_ELECTRON`
// names), which the owner links by approving it in Chrome (a remote linked with a token works live and keeps no copy).
//
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, useBrowserPool } from './lib/browser.mjs';
useBrowserPool();
import { until } from './lib/http.mjs';
import { startComputer, startSite } from './lib/linked-site.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 180000 };
const AS_NODE = { ELECTRON_RUN_AS_NODE: '1' };

/** The Electron binary: `E2E_ELECTRON`, else the one apps/desktop installs; null when there is none. */
function electron() {
  if (process.env.E2E_ELECTRON) return fs.existsSync(process.env.E2E_ELECTRON) ? process.env.E2E_ELECTRON : null;
  try {
    const binary = createRequire(path.join(repoRoot, 'apps', 'desktop', 'package.json'))('electron');
    return typeof binary === 'string' && fs.existsSync(binary) ? binary : null;
  } catch {
    return null;
  }
}

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!electron()) return 'no Electron (cd apps/desktop && npm ci, or E2E_ELECTRON=<its binary>)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/server/support.js'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `not built (npm run build): no ${missing.join(', ')}` : false;
}

/** Every file under `dir`, by its path there with forward slashes. */
function filesOf(dir, at = '') {
  const files = [];
  for (const entry of fs.readdirSync(path.join(dir, at), { withFileTypes: true })) {
    const rel = at ? `${at}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...filesOf(dir, rel));
    else files.push(rel);
  }
  return files;
}

describe('a daemon run by Electron keeps a local copy of what it publishes', { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    ctx.electron = electron();
    const root = tmpDir('host-electron-copy');
    ctx.site = await startSite({ root });
    ctx.owner = await launch({ width: 1280, height: 860 });
    await ctx.site.signIn(ctx.owner);
    ctx.computer = await startComputer({ root: path.join(root, 'computer'), session: 'e2e-electron', env: AS_NODE, program: ctx.electron });
    await ctx.computer.link(ctx.site, ctx.owner);
  });

  after(async () => {
    await ctx.owner?.close();
    await ctx.computer?.stop();
    await ctx.site?.stop();
    removeTmp();
  });

  it('runs where a Buffer is shorter than Number.MAX_SAFE_INTEGER', T, () => {
    const probe = spawnSync(ctx.electron, ['-e', "process.stdout.write(JSON.stringify([require('node:buffer').constants.MAX_LENGTH, process.versions.electron]))"], {
      env: { ...process.env, ...AS_NODE },
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.equal(probe.status, 0, probe.stderr);
    const [longest, version] = JSON.parse(probe.stdout);
    assert.ok(version, `${ctx.electron} is not Electron`);
    assert.ok(longest < Number.MAX_SAFE_INTEGER, `Electron ${version} makes Buffers as long as Node does (${longest}): this suite no longer runs where #230 was`);
  });

  it('publishes a deck and keeps every file of it', T, async () => {
    const { computer } = ctx;
    const { id, folder } = await computer.adopt(path.join(repoRoot, 'test-artifacts', 'slides', 'ferry'), 'slides', 'ferry');
    await computer.ok(['publish', folder]);
    const log = () => {
      const file = path.join(computer.home, 'logs', 'daemon.log');
      return computer.log() + (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
    };
    assert.ok(await until(() => log().includes(`link: published ${id} to`), 30000), `not published:\n${log().slice(-2000)}`);
    assert.doesNotMatch(log(), /could not keep what was published/, 'the copy was not kept');

    // What the copy keeps: its state, and the contents both sides agree on by their hash, one for each file published.
    const kept = path.join(computer.home, 'replicas', id);
    assert.ok(fs.existsSync(path.join(kept, 'state.json')), `no ${kept}/state.json`);
    const base = new Set(fs.existsSync(path.join(kept, 'base')) ? fs.readdirSync(path.join(kept, 'base')) : []);
    const project = filesOf(path.join(folder, 'project'));
    assert.ok(project.length >= 3, project.join(', '));
    for (const file of project) {
      const hash = createHash('sha256').update(fs.readFileSync(path.join(folder, 'project', file))).digest('hex');
      assert.ok(base.has(hash), `project/${file} is not kept (base has ${base.size} files)`);
    }

    // The artifact is a local copy, and nothing is left to sync.
    const synced = JSON.parse((await computer.cli(['sync', id, '--json'])).stdout).artifacts[0];
    assert.equal(synced.status?.state, 'synced', JSON.stringify(synced));
  });
});
