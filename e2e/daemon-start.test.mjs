// Several apps start the daemon of one home at the same moment. That is what happens when the daemon they share is
// killed: each of them starts another. One daemon runs, and everybody is told of that one. No browser.
//
//  (a) On a new home.
//  (b) After the daemon was killed outright: its lock and daemon.json are still there.
//
// The built command line (skills/open-artifacts/vendor), one process per app, each starting a daemon process of its own.
// Left to themselves these come up some milliseconds apart, which hides two that both take the lock. So each daemon
// waits right before it first writes the lock until all of them are there (GATE).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { alive, until } from './lib/http.mjs';
import { removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
const APPS = 5;
const built = path.join(repoRoot, 'skills', 'open-artifacts', 'vendor', 'open-artifacts.mjs');
const GATE = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
if (process.argv[2] === 'daemon' && process.argv[3] === 'run') {
  let waited = false;
  for (const name of ['openSync', 'writeFileSync']) {
    const real = fs[name];
    fs[name] = (file, ...rest) => {
      if (!waited && typeof file === 'string' && path.basename(file).startsWith('daemon.lock')) {
        waited = true;
        real(path.join(process.env.GATE_DIR, String(process.pid)), 'w');
        const end = Date.now() + 10000;
        while (fs.readdirSync(process.env.GATE_DIR).length < ${APPS} && Date.now() < end);
      }
      return real(file, ...rest);
    };
  }
  syncBuiltinESMExports();
}
`;
const skip = fs.existsSync(built) ? false : 'the skill is not built (npm run build, then node scripts/build-skill.mjs)';
if (skip) console.log(`# daemon-start: skipped: ${skip}`);

describe('several apps start the daemon at the same moment', { skip }, () => {
  const root = tmpDir('daemon-start');
  const home = path.join(root, 'home');
  const env = { ...process.env, HOME: root, OPEN_ARTIFACTS_HOME: home, OPEN_ARTIFACTS_BROWSER: 'none', OPEN_ARTIFACTS_IDLE_MS: '0', OPEN_ARTIFACTS_PORT: '0' };
  for (const name of Object.keys(env)) {
    if (/^OPEN_ARTIFACTS?_(DAEMON_BIN|SHELL_DIR|HOME_DIR|BUILTIN_TYPES|EXTRA_TYPES|HARNESS_PROFILES|REMOTE|REMOTE_TOKEN|HARNESS|SESSION|APP_PID)$/.test(name)) delete env[name];
  }
  const gate = path.join(root, 'gate.mjs');
  fs.writeFileSync(gate, GATE);
  const pids = new Set();
  after(() => {
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
    removeTmp();
  });

  /** Every app asks for the daemon; answers the one all of them were told of. `starts`: how many daemons ever listened. */
  async function together(starts) {
    const dir = path.join(root, `gate-${starts}`);
    fs.mkdirSync(dir);
    const gated = { ...env, GATE_DIR: dir, NODE_OPTIONS: `--import ${pathToFileURL(gate).href}` };
    const said = await Promise.all(Array.from({ length: APPS }, () => promisify(execFile)(process.execPath, [built, 'daemon', 'ensure'], { env: gated, cwd: root })));
    const started = fs.readdirSync(dir).map(Number);
    for (const pid of started) pids.add(pid);
    assert.equal(started.length, APPS, 'every app started a daemon');
    const told = said.map(({ stdout }) => JSON.parse(stdout).pid);
    const log = fs.readFileSync(path.join(home, 'logs', 'daemon.log'), 'utf8');
    assert.equal(new Set(told).size, 1, `told of several daemons: ${told.join(', ')}`);
    assert.equal(log.match(/ listening at /g)?.length, starts, log);
    assert.equal(Number(fs.readFileSync(path.join(home, 'daemon.lock'), 'utf8')), told[0]);
    assert.ok(await until(() => started.filter(alive).length === 1), 'the other daemons ended');
    assert.ok(alive(told[0]));
    return told[0];
  }

  it('(a) on a new home, one runs', T, async () => {
    await together(1);
  });

  it('(b) after it was killed, one runs again, three times over', T, async () => {
    for (let starts = 2; starts <= 4; starts++) {
      const { pid } = JSON.parse(fs.readFileSync(path.join(home, 'daemon.json'), 'utf8'));
      process.kill(pid, 'SIGKILL');
      assert.ok(await until(() => !alive(pid)));
      assert.notEqual(await together(starts), pid);
    }
  });
});
