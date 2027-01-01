// An update of the runtime, from the build of a release to the daemon that starts from it: the folder Open Artifacts
// Desktop carries (`apps/desktop/scripts/build-runtime.ts`) runs the daemon, this build's packages are staged, packed
// and "published" on a fake npm registry on 127.0.0.1, once as they are and once as the next version, with the delta
// `scripts/build-deltas.mjs` makes between the two. No test reaches the network.
//
//  (a) A check says the delta's size, not the package's.
//  (b) The update downloads the delta alone, and what it puts in the shared folder is the published package, file by
//      file: Desktop's folder has another package.json, no README.md, and icons of its own.
//  (c) The media providers Desktop carries are there for the new version too, before anyone asks for a picture.
//  (d) "Restart now" starts the daemon of the new version, from the shared folder.
//  (e) In another home, with the delta gone from the registry, the same update downloads the whole package and ends with
//      the same files.
//
// The next version is this build with its version number replaced, so the delta is small; what real releases differ by is
// measured by the release's own build. Needs `npm run build` and `node scripts/build-skill.mjs`; skipped, and says why,
// otherwise. No browser.
//
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { api, readDaemon } from '../packages/daemon/src/client.ts';
import { readTarball } from '../packages/daemon/src/runtime-download.ts';
import { describePackage, stagedPackage } from '../scripts/cli-metadata.mjs';
import { npmPack } from '../scripts/npm-package.mjs';
import { alive, until } from './lib/http.mjs';
import { startPublishing } from './lib/npm-registry.mjs';
import { removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 300000 };
const CLI = '@openartifactsai/cli';
const DELTA = '@openartifactsai/cli-delta';
const MEDIA = '@openartifactsai/media-providers';
const SKILL = path.join(repoRoot, 'skills', 'open-artifacts');

/** Why this suite cannot run here, or false. */
function skipReason() {
  const missing = ['skills/open-artifacts/vendor/open-artifacts.mjs', 'skills/open-artifacts/vendor/runtime.json', 'dist/media-providers/media.mjs'].filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `not built (npm run build, node scripts/build-skill.mjs): no ${missing.join(', ')}` : false;
}
const skip = skipReason();
if (skip) console.log(`# runtime-update: skipped: ${skip}`);

/** Every file under `dir`, with `/`. */
const filesIn = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')).sort();

describe('a runtime update: this build as Desktop carries it, to the next version', { skip }, () => {
  const ctx = { pids: new Set() };

  /** A script of this checkout. Not execFileSync: the registry answers from this process. */
  const script = (file, args, env = {}) => promisify(execFile)(process.execPath, [path.join(repoRoot, file), ...args], { env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 64 << 20 });

  /** Starts the daemon of Desktop's folder in a home of its own. */
  async function start(label) {
    const home = tmpDir(`runtime-update-${label}`);
    const env = { ...process.env, OPEN_ARTIFACTS_HOME: home, OPEN_ARTIFACTS_PORT: '0', OPEN_ARTIFACTS_BROWSER: 'none', OPEN_ARTIFACTS_IDLE_MS: '0', OPEN_ARTIFACTS_REGISTRY: ctx.registry.url, XDG_CACHE_HOME: path.join(home, 'cache') };
    for (const name of Object.keys(env)) if (/^OPEN_ARTIFACTS_(DAEMON_BIN|SHELL_DIR|HOME_DIR|BUILTIN_TYPES|EXTRA_TYPES|HARNESS_PROFILES|HARNESS|SESSION|APP_PID|MEDIA_PROVIDERS|RUNTIME_UPDATE)$/.test(name)) delete env[name];
    await promisify(execFile)(process.execPath, [path.join(ctx.carried, 'scripts', 'open-artifacts.mjs'), 'daemon', 'ensure'], { env, encoding: 'utf8' });
    const state = await readDaemon(home);
    assert.ok(state, `the daemon did not start: ${fs.existsSync(path.join(home, 'logs')) ? fs.readdirSync(path.join(home, 'logs')) : 'no logs'}`);
    ctx.pids.add(state.pid);
    assert.equal(state.version, ctx.version);
    return { home, state, log: () => fs.readFileSync(path.join(home, 'logs', 'daemon.log'), 'utf8') };
  }

  /** The shared folder holds the published package of the next version, file by file. */
  function isPublished(home) {
    const dir = path.join(home, 'runtime', ctx.next);
    assert.deepEqual(filesIn(dir).filter(file => file !== '.install.json'), [...ctx.files.keys()].sort());
    for (const [file, data] of ctx.files) assert.ok(fs.readFileSync(path.join(dir, file)).equals(data), file);
    return JSON.parse(fs.readFileSync(path.join(dir, '.install.json'), 'utf8'));
  }

  before(async () => {
    ctx.version = JSON.parse(fs.readFileSync(path.join(SKILL, 'vendor', 'runtime.json'), 'utf8')).version;
    const [major, minor, patch] = ctx.version.split('-')[0].split('.').map(Number);
    ctx.next = `${major}.${minor}.${patch + 1}`;
    const work = tmpDir('runtime-release');
    ctx.registry = await startPublishing();

    // The runtime Desktop carries, by its own build; the icons as another computer's zlib packs them.
    ctx.carried = path.join(work, 'Open Artifacts.app', 'runtime');
    await script('apps/desktop/scripts/build-runtime.ts', ['--out', ctx.carried]);
    const icons = path.join(ctx.carried, 'vendor', 'shell', 'pwa');
    for (const icon of fs.readdirSync(icons).filter(name => name.endsWith('.png'))) fs.appendFileSync(path.join(icons, icon), 'packed elsewhere');

    // This version as npm has it, then the next one: staged, its deltas built, and published in the workflow's order.
    const npm = path.join(work, 'npm');
    await script('scripts/build-npm.mjs', ['--only', 'cli,media-providers', '--out', npm]);
    ctx.registry.publish(npmPack(path.join(npm, 'cli')));
    for (const file of filesIn(npm)) {
      if (!/\.(mjs|js|json|html)$/.test(file)) continue;
      const text = fs.readFileSync(path.join(npm, file), 'utf8');
      if (text.includes(ctx.version)) fs.writeFileSync(path.join(npm, file), text.replaceAll(ctx.version, ctx.next));
    }
    const { tree, size } = stagedPackage(path.join(npm, 'cli'));
    describePackage(path.join(npm, 'cli'), tree, { size });
    // Deltas are made once npm has their package: a maintainer claims it with some version.
    const claim = path.join(work, 'claim');
    fs.mkdirSync(claim);
    fs.writeFileSync(path.join(claim, 'package.json'), JSON.stringify({ name: DELTA, version: '0.0.2-from.0.0.1' }));
    ctx.registry.publish(npmPack(claim));
    const { stdout: built } = await script('scripts/build-deltas.mjs', ['--npm', npm], { npm_config_registry: ctx.registry.url });
    assert.ok(fs.existsSync(path.join(`${npm}-deltas`, ctx.version)), `no delta was made:\n${built}`);
    const whole = npmPack(path.join(npm, 'cli'));
    ctx.whole = whole.length;
    ctx.files = new Map(readTarball(whole).filter(entry => entry.type === 'file').map(entry => [entry.path, entry.data]));
    ctx.published = ctx.registry.publish(whole);
    ctx.registry.publish(npmPack(path.join(npm, 'media-providers')));
    const delta = npmPack(path.join(`${npm}-deltas`, ctx.version));
    ctx.delta = delta.length;
    ctx.registry.publish(delta);
  }, { timeout: 300000 });

  after(async () => {
    for (const pid of ctx.pids) if (alive(pid)) process.kill(pid, 'SIGTERM');
    await until(() => ![...ctx.pids].some(alive), 15000);
    await ctx.registry?.close();
    removeTmp();
  });

  it('(a) a check says how much is downloaded: the delta', T, async t => {
    ctx.desktop = await start('desktop');
    ctx.registry.forget();
    const { check } = await api(ctx.desktop.state, 'runtime.check', {});
    assert.equal(check?.available, ctx.next, JSON.stringify(check));
    assert.equal(check.size, ctx.published.openArtifacts.deltas[ctx.version]);
    assert.ok(Math.abs(check.size - ctx.delta) < 1000, `${check.size} is about ${ctx.delta}`);
    assert.ok(ctx.delta * 10 < ctx.whole, `${ctx.delta} of ${ctx.whole} bytes`);
    assert.equal(ctx.registry.sent, 0);
    t.diagnostic(`the delta is ${ctx.delta} bytes, the whole package ${ctx.whole}`);
  });

  it('(b) the update downloads the delta alone, and installs the published package', T, async t => {
    assert.ok(ctx.desktop, 'needs (a)');
    ctx.registry.forget();
    const at = Date.now();
    const result = await api(ctx.desktop.state, 'runtime.update', {});
    t.diagnostic(`updated in ${Date.now() - at} ms`);
    assert.equal(result.installed, ctx.next, JSON.stringify(result));
    assert.equal(result.pending, true);
    const { integrity, delta } = isPublished(ctx.desktop.home);
    assert.ok(integrity.startsWith('sha512-'));
    assert.deepEqual([delta.from, delta.version, delta.bytes], [ctx.version, `${ctx.next}-from.${ctx.version}`, ctx.delta]);
    assert.deepEqual(ctx.registry.asked.filter(asked => asked.startsWith('tarballs/') && !asked.includes(MEDIA)), [`tarballs/${DELTA}@${ctx.next}-from.${ctx.version}.tgz`], ctx.desktop.log());
    assert.equal((await api(ctx.desktop.state, 'runtime.status')).download, undefined);
  });

  it('(c) the media providers of the new version are there already', T, async () => {
    assert.ok(ctx.desktop, 'needs (a)');
    const file = path.join(ctx.desktop.home, 'cache', 'open-artifacts', 'media', ctx.next, 'media.mjs');
    assert.ok(await until(() => fs.existsSync(file), 20000), ctx.desktop.log());
  });

  it('(d) a restart runs the new version, from the shared folder', T, async () => {
    assert.ok(ctx.desktop, 'needs (a)');
    const { home, state, log } = ctx.desktop;
    const answer = await api(state, 'runtime.restart', {});
    assert.equal(answer.restarting, true, JSON.stringify(answer));
    assert.equal(answer.to, ctx.next);
    let now;
    assert.ok(await until(async () => (now = await readDaemon(home)) && now.pid !== state.pid, 60000, 200), log());
    ctx.pids.add(now.pid);
    assert.equal(now.version, ctx.next);
    const health = await (await fetch(`${now.url}/__open-artifacts/health`)).json();
    assert.equal(health.version, ctx.next);
    const status = await api(now, 'runtime.status');
    assert.equal(status.running, ctx.next, JSON.stringify(status));
    assert.equal(status.selected.dir, path.join(home, 'runtime', ctx.next));
    assert.equal(status.pending, null);
  });

  it('(e) without the delta the same update downloads the whole package, and installs the same', T, async () => {
    ctx.registry.unpublish(DELTA, `${ctx.next}-from.${ctx.version}`);
    const other = await start('whole');
    ctx.registry.forget();
    const result = await api(other.state, 'runtime.update', {});
    assert.equal(result.installed, ctx.next, JSON.stringify(result));
    assert.equal(isPublished(other.home).delta, undefined);
    assert.deepEqual(ctx.registry.asked.filter(asked => asked.startsWith('tarballs/') && !asked.includes(MEDIA)), [`tarballs/${CLI}@${ctx.next}.tgz`]);
    assert.match(other.log(), new RegExp(`no update to ${ctx.next.replaceAll('.', '\\.')} by a delta from ${ctx.version.replaceAll('.', '\\.')}, downloading the whole package: .*404`));
  });
});
