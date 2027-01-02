// What runs on DSH's executable ends with DSH (issue #181). The built DSH plugin runs in a process of its own standing
// in for DSH (lib/dsh-app.mjs), with a temporary OPEN_ARTIFACTS_HOME: it starts the daemon from the vendored runtime and
// opens a data dashboard, so a Data type server runs too. Both run on the app's executable, which Windows cannot
// replace while they do: DSH's update failed until the person ended them by hand.
//
//  (a) With `endWithApp` (the default in the desktop app on Windows) the app is killed outright, as a crash or the task
//      manager ends it: the daemon and its type server end within seconds, daemon.json and the lock are gone, and
//      daemon.log says which app quit.
//  (b) Without it (the default elsewhere) both stay for the other apps and the open pages.
//  (c) A daemon killed outright, which is how Windows stops one from outside, leaves no type server behind.
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, describe, it } from 'node:test';
import { alive, until } from './lib/http.mjs';
import { e2eRoot, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const built = path.join(repoRoot, 'plugins', 'dsh', 'vendor', 'open-artifacts.mjs');
const skip = fs.existsSync(built) ? false : 'plugins/dsh is not built (npm run build)';
if (skip) console.log(`# dsh-quit: skipped: ${skip}`);

describe('quitting DSH', { skip }, () => {
  const pids = [];
  afterEach(() => {
    for (const pid of pids.splice(0)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
  });
  after(removeTmp);

  /** Starts the app with the plugin's config; resolves once its dashboard is open. */
  async function start(config) {
    const root = tmpDir('dsh-quit');
    const home = path.join(root, 'home');
    const cwd = path.join(root, 'work');
    fs.mkdirSync(cwd, { recursive: true });
    const env = { ...process.env, OPEN_ARTIFACTS_HOME: home, OPEN_ARTIFACTS_BROWSER: 'none', OPEN_ARTIFACTS_IDLE_MS: '0', OPEN_ARTIFACTS_PORT: '0' };
    for (const name of Object.keys(env)) {
      if (/^OPEN_ARTIFACTS?_(DAEMON_BIN|SHELL_DIR|HOME_DIR|BUILTIN_TYPES|EXTRA_TYPES|HARNESS_PROFILES|REMOTE|REMOTE_TOKEN|HARNESS|SESSION|APP_PID)$/.test(name)) delete env[name];
    }
    const app = spawn(process.execPath, [path.join(e2eRoot, 'lib', 'dsh-app.mjs'), cwd, JSON.stringify(config)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    pids.push(app.pid);
    let out = '';
    let err = '';
    app.stdout.on('data', chunk => (out += chunk));
    app.stderr.on('data', chunk => (err += chunk));
    assert.ok(await until(() => out.includes('\n'), 60000), `the app did not come up:\n${err}`);
    const { daemon } = JSON.parse(out);
    pids.push(daemon);
    const server = JSON.parse(fs.readFileSync(path.join(home, 'servers', 'data.json'), 'utf8')).pid;
    pids.push(server);
    assert.ok(alive(daemon) && alive(server), 'the daemon and the Data type server run');
    return { home, app, daemon, server };
  }

  it('(a) with endWithApp, the daemon and its type server end when the app is gone', T, async t => {
    const { home, app, daemon, server } = await start({ endWithApp: true });
    const at = Date.now();
    app.kill('SIGKILL');
    assert.ok(await until(() => !alive(daemon) && !alive(server), 10000), `still running: ${[daemon, server].filter(alive)}`);
    t.diagnostic(`both ended ${Date.now() - at} ms after the app`);
    assert.equal(fs.existsSync(path.join(home, 'daemon.json')), false);
    assert.equal(fs.existsSync(path.join(home, 'daemon.lock')), false);
    assert.match(fs.readFileSync(path.join(home, 'logs', 'daemon.log'), 'utf8'), new RegExp(`stopped \\(the app that started it, pid ${app.pid}, has quit\\)`));
  });

  it('(b) without it, both outlive the app', T, async () => {
    const { app, daemon, server } = await start({ endWithApp: false });
    app.kill('SIGKILL');
    await new Promise(resolve => setTimeout(resolve, 3000));
    assert.ok(alive(daemon) && alive(server));
  });

  it('(c) a daemon killed outright leaves no type server behind', T, async () => {
    const { app, daemon, server } = await start({ endWithApp: false });
    // The app first, so it does not start another daemon.
    app.kill('SIGKILL');
    process.kill(daemon, 'SIGKILL');
    assert.ok(await until(() => !alive(server), 10000), `the Data type server ${server} still runs`);
  });
});
