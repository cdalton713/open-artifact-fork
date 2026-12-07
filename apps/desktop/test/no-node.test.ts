import { present } from './lib/assertions.ts';
import type { TestProfile } from './lib/env.ts';
/**
 * The no-Node chain (the exit condition of stage 1): with no `node` on PATH, Electron's own executable run as Node
 * starts the daemon detached, the daemon runs each type server with the same executable, and a blank Docs, Sheets,
 * Slides and Whiteboard each open to their editor. Needs `npm run build` in apps/desktop (the probe and the runtime).
 *
 * Every process here runs in a throwaway profile (HOME, OPEN_ARTIFACTS_HOME, TMPDIR) on a free port that is not 4800;
 * the daemon is stopped by the pid its own daemon.json names.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  APP,
  NO_NODE_PATH,
  RUNTIME,
  alive,
  cleanEnv,
  daemonState,
  electronBinary,
  freePort,
  leftovers,
  makeProfile,
  processes,
  stopDaemon,
  treeOf,
  windowsTool,
} from './lib/env.ts';

const TYPES = ['docs', 'sheets', 'slides', 'whiteboard'];
const PROBE = join(APP, 'out', 'test', 'chain-probe.mjs');

describe('no Node on PATH: Electron as Node runs the daemon and the type servers', () => {
  let profile: TestProfile;
  let port: number;
  let electron: string;
  let report: import('./probe/chain-probe.ts').ProbeReport;
  let tree: ReturnType<typeof treeOf> = [];

  before(async () => {
    assert.ok(existsSync(PROBE), 'out/test/chain-probe.mjs is missing: run npm run build in apps/desktop');
    assert.ok(existsSync(join(RUNTIME, 'scripts', 'open-artifacts.mjs')), 'resources/runtime is missing: run npm run build in apps/desktop');
    electron = electronBinary();
    profile = makeProfile('oa-desktop-no-node-');
    port = await freePort();
  });

  after(async () => {
    if (profile) {
      await stopDaemon(profile);
      const left = leftovers(profile);
      if (!process.env.OA_DESKTOP_KEEP) rmSync(profile.root, { recursive: true, force: true });
      assert.deepEqual(left, [], 'processes of the test profile still run');
    }
  });

  it('the PATH has no node', () => {
    let found: string | null | undefined = null;
    try {
      // Windows: `where`, with the extensions a bare name is tried with (node.exe, node.cmd).
      const [which, env] = process.platform === 'win32' ? [windowsTool('where.exe'), { PATHEXT: process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD' }] : ['/usr/bin/which', {}];
      found = execFileSync(which, ['node'], { env: { PATH: NO_NODE_PATH, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      // `which` (and `where`) exits 1: none
    }
    assert.equal(found, null, `node is on ${NO_NODE_PATH}: ${found}`);
  });

  it('Electron run as Node is Node 22.18 or later', () => {
    const version = execFileSync(electron, ['-e', 'process.stdout.write(process.version)'], {
      env: cleanEnv(profile, port, { ELECTRON_RUN_AS_NODE: '1' }),
      encoding: 'utf8',
    });
    const [major, minor] = version.replace(/^v/, '').split('.').map(Number);
    assert.ok(major > 22 || (major === 22 && minor >= 18), `Node ${version}`);
  });

  it('starts the daemon detached and opens a blank Docs, Sheets, Slides and Whiteboard', { timeout: 180_000 }, async () => {
    const env = cleanEnv(profile, port, { ELECTRON_RUN_AS_NODE: '1' });
    const child = spawn(electron, [PROBE, RUNTIME, profile.artifacts, ...TYPES], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk));
    const code = await new Promise((done) => child.on('exit', done));
    try {
      report = JSON.parse(present(stdout.trim().split('\n').pop()));
    } catch {
      assert.fail(`the probe printed no report (exit ${code}):\n${stdout}\n${stderr}`);
    }
    if (process.env.OA_DESKTOP_VERBOSE) console.log(JSON.stringify(report, null, 2));
    assert.equal(report.error, undefined, report.error);
    for (const type of TYPES) assert.equal(report.types[type]?.ok, true, `${type}: ${JSON.stringify(report.types[type])}`);
    assert.equal(code, 0, stderr);
    assert.equal(report.execPath, electron);
    assert.equal(report.processType, null, 'the probe ran as Node, not as an Electron app');
    assert.notEqual(new URL(present(report.daemon).url).port, '4800');
    assert.equal(new URL(present(report.daemon).url).port, String(port));
  });

  it("the daemon outlived the probe, and it and every type server run Electron's executable", () => {
    const state = daemonState(profile);
    assert.ok(state?.pid && alive(state.pid), 'no daemon runs');
    assert.equal(state.pid, present(report.daemon).pid);
    const all = processes();
    tree = treeOf(state.pid, all);
    const daemon = tree[0];
    // Detached: the probe has exited, so the daemon is no child of it (launchd took it). Windows gives an orphan no new
    // parent: there the pid it names is gone, or (reused) another program's.
    if (process.platform === 'win32') {
      const parent = all.find((p) => p.pid === daemon.ppid);
      assert.ok(!parent?.command.includes('chain-probe'), `the daemon's parent still runs: ${parent?.command}`);
    } else assert.equal(daemon.ppid, 1, `the daemon's parent is ${daemon.ppid}`);
    assert.ok(tree.length >= 2, `no type server runs under the daemon: ${JSON.stringify(tree)}`);
    // Windows quotes an executable whose path has a space, and may write its drive in another letter case.
    const runs = (command: string) =>
      process.platform === 'win32' ? command.replace(/^"/, '').toLowerCase().startsWith(electron.toLowerCase()) : command.startsWith(electron);
    for (const p of tree) assert.ok(runs(p.command), `not Electron: ${p.command}`);
    if (process.env.OA_DESKTOP_VERBOSE) console.log(tree.map((p) => `${p.pid} ${p.ppid} ${p.command.slice(0, 200)}`).join('\n'));
    // The daemon says how it runs Node scripts: as child processes of the same executable.
    assert.equal(report.health?.nodeChildren?.mode, 'process', JSON.stringify(report.health));
    assert.equal(report.health?.nodeChildren?.reason, 'electron', JSON.stringify(report.health));
  });

  it('the files of each blank artifact are in its folder', () => {
    for (const type of TYPES) {
      const folder = join(profile.artifacts, type);
      assert.ok(existsSync(join(folder, '.artifact.json')), `${type}: no .artifact.json in ${folder}`);
    }
  });
});
