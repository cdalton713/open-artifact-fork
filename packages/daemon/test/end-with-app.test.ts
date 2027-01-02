/**
 * `daemon.endWithApp` with real processes: an app (a Node process of its own holding a kit harness) starts the daemon
 * from source, then is killed outright, which no disposer sees, as a crash or the task manager ends it. The daemon it
 * started closes by itself and says why; without the option it stays; another app connected to it starts one of its
 * own, which does not hang on the first app; and an app with the option that finds a daemon running leaves it alone.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createHarness, readDaemon, type Harness } from '@openartifactsai/harness-kit';
import { alive } from '../src/lifeline.ts';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));
const KIT = new URL('../../harness-kit/src/index.ts', import.meta.url).href;

function setup(): { home: string; env: NodeJS.ProcessEnv } {
  const home = tempDir('open-artifacts-end-with-app-');
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: join(home, 'user'), OPEN_ARTIFACTS_HOME: home, OPEN_ARTIFACTS_PORT: '0' };
  delete env.OPEN_ARTIFACTS_DAEMON_BIN;
  return { home, env };
}

/** An app: a process holding a connected harness. Resolves once it is connected, with the daemon's pid. */
async function startApp(home: string, env: NodeJS.ProcessEnv, endWithApp: boolean): Promise<{ app: ChildProcess; daemon: number }> {
  const script = join(home, `app-${endWithApp}-${Date.now()}.mjs`);
  writeFileSync(
    script,
    `import { createHarness } from ${JSON.stringify(KIT)};
const harness = await createHarness({ harness: 'quitting-app', home: ${JSON.stringify(home)}, daemon: { bin: ${JSON.stringify(BIN)}, timeoutMs: 30000, endWithApp: ${endWithApp} } });
await harness.ready();
process.stdout.write(harness.client.state.pid + '\\n');
setInterval(() => {}, 1000);
`,
  );
  const app = spawn(process.execPath, [script], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  app.stdout!.setEncoding('utf8');
  const [line] = (await once(app.stdout!, 'data')) as [string];
  return { app, daemon: Number(line) };
}

async function kill(app: ChildProcess): Promise<void> {
  if (app.exitCode !== null || app.signalCode !== null) return;
  const exited = once(app, 'exit');
  app.kill('SIGKILL');
  await exited;
}

async function until(check: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await check()) return true;
    if (Date.now() > deadline) return false;
    await new Promise((done) => setTimeout(done, 50));
  }
}

async function endDaemon(home: string): Promise<void> {
  const state = await readDaemon(home);
  if (!state) return;
  process.kill(state.pid, 'SIGKILL');
  await until(() => !alive(state.pid), 5_000);
}

test('a daemon started with endWithApp closes once the app is gone', { timeout: 90_000 }, async (t) => {
  const { home, env } = setup();
  let app: ChildProcess | undefined;
  try {
    const started = await startApp(home, env, true);
    app = started.app;
    // It is the app it waits for, not a moment: it stays while the app runs.
    await new Promise((done) => setTimeout(done, 1500));
    assert.ok(alive(started.daemon), 'the daemon runs while the app does');

    const at = Date.now();
    await kill(app);
    assert.ok(await until(() => !alive(started.daemon), 10_000), 'the daemon ended');
    t.diagnostic(`the daemon ended ${Date.now() - at} ms after the app`);
    assert.equal(existsSync(join(home, 'daemon.json')), false, 'it closed itself: daemon.json is gone');
    assert.match(readFileSync(join(home, 'logs', 'daemon.log'), 'utf8'), new RegExp(`stopped \\(the app that started it, pid ${app.pid}, has quit\\)`));
  } finally {
    if (app) await kill(app);
    await endDaemon(home);
  }
});

test('without endWithApp the daemon outlives the app', { timeout: 90_000 }, async () => {
  const { home, env } = setup();
  let app: ChildProcess | undefined;
  try {
    // A value the app itself inherited (it runs under a daemon of another app) is not handed on.
    const started = await startApp(home, { ...env, OPEN_ARTIFACTS_APP_PID: '999999999' }, false);
    app = started.app;
    await kill(app);
    await new Promise((done) => setTimeout(done, 2500));
    assert.equal((await readDaemon(home))?.pid, started.daemon);
  } finally {
    if (app) await kill(app);
    await endDaemon(home);
  }
});

test('another app connected to it starts a daemon of its own', { timeout: 90_000 }, async () => {
  const { home, env } = setup();
  let app: ChildProcess | undefined;
  let other: Harness | undefined;
  try {
    const started = await startApp(home, env, true);
    app = started.app;
    other = await createHarness({ harness: 'staying-app', home, daemon: { bin: BIN, env, timeoutMs: 30_000 }, reconnect: { minMs: 200, maxMs: 400 } });
    await other.ready();
    assert.equal(other.client.state?.pid, started.daemon, 'one daemon, shared');
    await kill(app);
    assert.ok(await until(() => !!other!.connected && other!.client.state?.pid !== started.daemon, 30_000), 'it reconnected to a new daemon');
    const next = other.client.state!.pid;
    await new Promise((done) => setTimeout(done, 1500));
    assert.equal((await readDaemon(home))?.pid, next, 'the new daemon does not hang on the app that quit');
  } finally {
    other?.close();
    if (app) await kill(app);
    await endDaemon(home);
  }
});

test('a daemon that already ran is not tied to the app', { timeout: 90_000 }, async () => {
  const { home, env } = setup();
  let app: ChildProcess | undefined;
  let first: Harness | undefined;
  try {
    first = await createHarness({ harness: 'first-app', home, daemon: { bin: BIN, env, timeoutMs: 30_000 } });
    await first.ready();
    const running = first.client.state!.pid;
    const started = await startApp(home, env, true);
    app = started.app;
    assert.equal(started.daemon, running);
    await kill(app);
    await new Promise((done) => setTimeout(done, 2500));
    assert.equal((await readDaemon(home))?.pid, running);
  } finally {
    first?.close();
    if (app) await kill(app);
    await endDaemon(home);
  }
});
