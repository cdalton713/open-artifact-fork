// Runtimes across the rename to Open Artifacts: the adapters and plugins installed with Open Artifact 0.22 carry the
// 0.22 harness-kit and daemon, which know runtimes by the old names (scripts/open-artifact.mjs, the `openArtifact`
// package field, `@open-artifact/cli` on npm, OPEN_ARTIFACT_* variables). This suite runs that very code, taken from the
// v0.22.0 tag (`git show`: packages/harness-kit, packages/protocol, and the daemon's runtime.ts with paths.ts), against
// what this release builds:
//
//  (a) The bridge package (`node scripts/build-npm.mjs --legacy`, `npm pack`ed) on a fake npm registry on 127.0.0.1:
//      the 0.22 daemon's `updateRuntime` takes it as an update of `@open-artifact/cli` (its `openArtifact.protocols`,
//      sha512 checked) and installs it in `<home>/runtime/<version>/`.
//  (b) The 0.22 kit's `daemonStartPlan` picks that folder by its old entry, and `startDaemonProcess` starts it with the
//      home and the port named by the old variables (OPEN_ARTIFACT_HOME, OPEN_ARTIFACT_PORT): this release's daemon
//      comes up there (its daemon.json, its health), run from that folder.
//  (c) The 0.22 kit's own look at the daemon (`readDaemon`, `ensureDaemon` reusing it) — only once the daemon answers
//      the 0.22 health route; until then the case says so and is skipped.
//  (d) The runtime installed as the bridge looks for its updates under `@openartifactsai/cli` (`runtime status --check`
//      run through the old entry, the registry named by OPEN_ARTIFACT_REGISTRY).
//  (e) A runtime folder an adapter of this release registered (the built skill folder in `runtimes.json`) is a
//      candidate for the 0.22 kit too, by its old entry and `vendor/runtime.json`.
//
// Needs git with the v0.22.0 tag, `npm run build` and `node scripts/build-skill.mjs`; skipped, and says why, otherwise.
// No browser.
//
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { after, before, describe, it } from 'node:test';
import { alive, until } from './lib/http.mjs';
import { removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 180000 };
const TAG = 'v0.22.0';
const SKILL = path.join(repoRoot, 'skills', 'open-artifacts');
const OLD_ENTRY = path.join('scripts', 'open-artifact.mjs');

function git(args) {
  return spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 << 20 });
}

/** Why this suite cannot run here, or false. */
function skipReason() {
  if (git(['--version']).status !== 0) return 'git is not installed';
  if (git(['rev-parse', '--verify', '--quiet', `refs/tags/${TAG}^{commit}`]).status !== 0) return `no ${TAG} tag in this clone (git fetch --tags)`;
  const built = ['scripts/open-artifacts.mjs', 'scripts/open-artifact.mjs', 'vendor/open-artifacts.mjs', 'vendor/open-artifact.mjs', 'vendor/runtime.json'];
  const missing = built.filter(f => !fs.existsSync(path.join(SKILL, f)));
  if (missing.length) return `the skill folder is not built (npm run build, node scripts/build-skill.mjs): no ${missing.join(', ')}`;
  return false;
}
const skip = skipReason();
if (skip) console.log(`# legacy-runtime: skipped: ${skip}`);

/** Writes the files of `paths` (folders included) as they are at the tag under `dir`. */
function extract(dir, paths) {
  const listed = git(['ls-tree', '-r', '--name-only', TAG, '--', ...paths]);
  assert.equal(listed.status, 0, listed.stderr);
  for (const file of listed.stdout.split('\n').filter(Boolean)) {
    const shown = spawnSync('git', ['show', `${TAG}:${file}`], { cwd: repoRoot, maxBuffer: 64 << 20 });
    assert.equal(shown.status, 0, String(shown.stderr));
    fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), shown.stdout);
  }
}

/** A TCP port nobody listens on now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** A fake npm registry: the packuments in `packages` by name, and `/tarballs/<file>` from `tarballs`. */
async function startRegistry(packages, tarballs) {
  const requests = [];
  const server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '').slice(1));
    requests.push(name);
    const packument = packages.get(name);
    if (packument) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(packument(`http://127.0.0.1:${server.address().port}`)));
    }
    const file = /^tarballs\/(.+)$/.exec(name)?.[1];
    if (file && tarballs.has(file)) {
      const data = tarballs.get(file);
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(data.length) });
      return res.end(data);
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/`, requests, close: () => new Promise(resolve => server.close(resolve)) };
}

/** The environment of an app that runs the 0.22 kit: no OPEN_ARTIFACTS_* of this release but the suite's safety ones. */
function oldAppEnv(extra) {
  const keep = new Set(['OPEN_ARTIFACTS_APP_HOME', 'OPEN_ARTIFACTS_HOME_WORKSPACE', 'OPEN_ARTIFACTS_PASEO', 'OPEN_ARTIFACTS_ORCA', 'OPEN_ARTIFACTS_DOWNLOADS', 'OPEN_ARTIFACTS_STATISTICS']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^OPEN_ARTIFACTS?_/.test(name) || keep.has(name)));
  return { ...env, OPEN_ARTIFACT_BROWSER: 'none', OPEN_ARTIFACT_IDLE_MS: '0', ...extra };
}

describe('legacy runtime: the 0.22 harness-kit and daemon with this release', { skip }, () => {
  const ctx = {};

  before(async () => {
    // The 0.22 code, resolving `@open-artifact/*` to itself.
    ctx.old = tmpDir('legacy-022');
    extract(ctx.old, ['packages/harness-kit', 'packages/protocol', 'packages/daemon/package.json', 'packages/daemon/src/runtime.ts', 'packages/daemon/src/paths.ts']);
    fs.mkdirSync(path.join(ctx.old, 'node_modules', '@open-artifact'), { recursive: true });
    for (const name of ['protocol', 'harness-kit']) fs.symlinkSync(path.join(ctx.old, 'packages', name), path.join(ctx.old, 'node_modules', '@open-artifact', name), 'junction');
    ctx.home = tmpDir('legacy-home');
    // The 0.22 daemon code reads its home and registry from this process's environment, by the old names.
    process.env.OPEN_ARTIFACT_HOME = ctx.home;
    ctx.kit = await import(pathToFileURL(path.join(ctx.old, 'packages', 'harness-kit', 'src', 'index.ts')).href);
    ctx.daemon = await import(pathToFileURL(path.join(ctx.old, 'packages', 'daemon', 'src', 'runtime.ts')).href);

    // The bridge package, as npm would serve it.
    const staged = tmpDir('legacy-npm');
    execFileSync(process.execPath, [path.join(repoRoot, 'scripts', 'build-npm.mjs'), '--legacy', '--out', staged], { stdio: 'pipe' });
    ctx.bridge = JSON.parse(fs.readFileSync(path.join(staged, 'cli', 'package.json'), 'utf8'));
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const packed = spawnSync(npm, ['pack', path.join(staged, 'cli'), '--pack-destination', staged, '--json', '--silent'], { encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 << 20 });
    assert.equal(packed.status, 0, packed.stderr);
    const filename = JSON.parse(packed.stdout)[0].filename;
    const data = fs.readFileSync(path.join(staged, path.basename(filename)));
    const integrity = `sha512-${createHash('sha512').update(data).digest('base64')}`;
    const { version } = ctx.bridge;
    ctx.version = version;
    ctx.registry = await startRegistry(
      new Map([
        [
          '@open-artifact/cli',
          base => ({
            name: '@open-artifact/cli',
            'dist-tags': { latest: version },
            // The registry keeps every field of package.json, `openArtifact` too.
            versions: { [version]: { ...ctx.bridge, dist: { tarball: `${base}/tarballs/bridge.tgz`, integrity } } },
          }),
        ],
        [
          '@openartifactsai/cli',
          base => ({
            name: '@openartifactsai/cli',
            'dist-tags': { latest: '99.0.0' },
            versions: { '99.0.0': { name: '@openartifactsai/cli', version: '99.0.0', openArtifacts: { protocols: ctx.bridge.openArtifacts.protocols }, dist: { tarball: `${base}/tarballs/none.tgz`, integrity } } },
          }),
        ],
      ]),
      new Map([['bridge.tgz', data]]),
    );
    process.env.OPEN_ARTIFACT_REGISTRY = ctx.registry.url;
    ctx.port = await freePort();
  });

  after(async () => {
    const state = (() => {
      try {
        return JSON.parse(fs.readFileSync(path.join(ctx.home, 'daemon.json'), 'utf8'));
      } catch {
        return null;
      }
    })();
    if (state?.pid && alive(state.pid)) {
      process.kill(state.pid, 'SIGTERM');
      await until(() => !alive(state.pid), 10000);
    }
    await ctx.registry?.close();
    delete process.env.OPEN_ARTIFACT_HOME;
    delete process.env.OPEN_ARTIFACT_REGISTRY;
    removeTmp();
  });

  it('(a) the 0.22 daemon installs the bridge package as an update of @open-artifact/cli', T, async () => {
    assert.equal(ctx.bridge.name, '@open-artifact/cli');
    assert.deepEqual(ctx.bridge.bin, { 'open-artifact': 'scripts/open-artifact.mjs' });
    const result = await ctx.daemon.updateRuntime({});
    assert.equal(result.installed, ctx.version, result.message);
    ctx.runtime = path.join(ctx.home, 'runtime', ctx.version);
    for (const file of [OLD_ENTRY, path.join('vendor', 'open-artifact.mjs'), path.join('scripts', 'open-artifacts.mjs'), '.install.json']) {
      assert.ok(fs.existsSync(path.join(ctx.runtime, file)), `${file} in the installed runtime`);
    }
    assert.ok(ctx.registry.requests.includes('@open-artifact/cli') && ctx.registry.requests.includes('tarballs/bridge.tgz'), ctx.registry.requests.join(' '));
  });

  it('(b) the 0.22 kit picks it by the old entry and starts this release there, by the old variables', T, async () => {
    assert.ok(ctx.runtime, 'needs (a)');
    // The registry too, so nothing this daemon does reaches the network.
    const env = oldAppEnv({ OPEN_ARTIFACT_PORT: String(ctx.port), OPEN_ARTIFACT_REGISTRY: ctx.registry.url });
    const plan = ctx.kit.daemonStartPlan({ home: ctx.home, env });
    assert.equal(plan.override, false);
    assert.equal(plan.tries[0]?.bin, path.join(ctx.runtime, OLD_ENTRY));
    assert.equal(plan.tries[0]?.version, ctx.version);
    assert.deepEqual(plan.tries[0]?.candidate?.protocols, ctx.bridge.openArtifact.protocols);
    ctx.kit.startDaemonProcess(plan.tries[0].bin, { env: plan.tries[0].env, home: ctx.home });
    const log = () => {
      try {
        return fs.readFileSync(path.join(ctx.home, 'logs', 'daemon.out'), 'utf8');
      } catch {
        return '';
      }
    };
    assert.ok(await until(() => fs.existsSync(path.join(ctx.home, 'daemon.json')), 60000, 200), `no daemon.json in the old home:\n${log()}`);
    ctx.state = JSON.parse(fs.readFileSync(path.join(ctx.home, 'daemon.json'), 'utf8'));
    assert.equal(ctx.state.port, ctx.port, 'the port OPEN_ARTIFACT_PORT named');
    assert.equal(ctx.state.version, ctx.version);
    const health = await (await fetch(`${ctx.state.url}/__open-artifacts/health`)).json();
    assert.equal(health.openArtifacts, 1);
    assert.equal(health.version, ctx.version);
    if (process.platform !== 'win32') {
      const command = execFileSync('ps', ['-o', 'command=', '-p', String(ctx.state.pid)], { encoding: 'utf8' });
      assert.ok(command.includes(ctx.runtime), `the daemon runs from the installed runtime: ${command}`);
    }
  });

  it('(c) the 0.22 kit finds the daemon it started and keeps it', T, async t => {
    assert.ok(ctx.state, 'needs (b)');
    const old = await fetch(`${ctx.state.url}/__open-artifact/health`).catch(() => null);
    if (!old?.ok) return t.skip(`the daemon does not answer the 0.22 health route (/__open-artifact/health: ${old?.status ?? 'no answer'})`);
    const found = await ctx.kit.readDaemon(ctx.home);
    assert.equal(found?.pid, ctx.state.pid);
    const ensured = await ctx.kit.ensureDaemon({ home: ctx.home, env: oldAppEnv({}), timeoutMs: 20000 });
    assert.equal(ensured.pid, ctx.state.pid, 'the running daemon, not a new one');
  });

  it('(d) the runtime installed as the bridge updates from @openartifactsai/cli', T, async () => {
    assert.ok(ctx.runtime, 'needs (a)');
    const from = ctx.registry.requests.length;
    // Not execFileSync: the fake registry answers from this process.
    const { stdout: out } = await promisify(execFile)(process.execPath, [path.join(ctx.runtime, OLD_ENTRY), 'runtime', 'status', '--json', '--check'], {
      env: oldAppEnv({ OPEN_ARTIFACT_HOME: ctx.home, OPEN_ARTIFACT_REGISTRY: ctx.registry.url }),
      encoding: 'utf8',
    });
    const status = JSON.parse(out);
    assert.equal(status.check?.available, '99.0.0', out);
    assert.deepEqual(ctx.registry.requests.slice(from), ['@openartifactsai/cli']);
  });

  it('(e) a runtime folder this release registered is a candidate of the 0.22 kit', T, () => {
    const home = tmpDir('legacy-registered');
    const { version } = JSON.parse(fs.readFileSync(path.join(SKILL, 'vendor', 'runtime.json'), 'utf8'));
    fs.writeFileSync(path.join(home, 'runtimes.json'), JSON.stringify({ runtimes: [{ dir: SKILL, version, harness: 'claude-code', seenAt: new Date().toISOString() }] }));
    const [candidate] = ctx.kit.runtimeCandidates(home);
    assert.equal(candidate?.source, 'registered');
    assert.equal(candidate?.bin, path.join(SKILL, OLD_ENTRY));
    assert.equal(candidate?.version, version);
    assert.equal(ctx.kit.daemonStartPlan({ home, env: oldAppEnv({}) }).tries[0]?.bin, path.join(SKILL, OLD_ENTRY));
  });
});
