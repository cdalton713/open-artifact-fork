/**
 * `stopChild`, `hasExited`, `endProcess` and `whenProcessGone` (src/child.ts), with real short-lived Node child processes: the signal
 * sent first, the kill after the grace period, a child that has exited never signalled, and timers that never keep a
 * process alive.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { describe, it } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { endProcess, hasExited, pidOf, processAlive, stopChild, whenProcessGone } from '../src/child.ts';

/** src/child.ts as the URL a script imports it by (a Windows path is not one). */
const CHILD_TS = new URL('../src/child.ts', import.meta.url).href;

// On Windows a signal is no request: any of them ends the process at once, so which one arrived cannot be told.
const posixOnly = process.platform === 'win32' ? 'Windows ends a process at once on any signal' : false;

/** Starts `node -e script`; resolves once it has written its first line (it is ready). */
async function node(script: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'inherit'] });
  child.stdout!.setEncoding('utf8');
  await once(child.stdout!, 'data');
  return child;
}

const WAITS = "process.stdout.write('ready\\n'); setInterval(() => {}, 1000);";
const IGNORES_SIGTERM = `process.on('SIGTERM', () => {}); ${WAITS}`;

describe('stopChild', () => {
  it('sends SIGTERM and resolves once a child that ends on it has exited, without a SIGKILL', { skip: posixOnly }, async () => {
    const child = await node(WAITS);
    const started = Date.now();
    assert.equal(await stopChild(child, { graceMs: 5000 }), true);
    assert.equal(child.signalCode, 'SIGTERM');
    assert.ok(Date.now() - started < 2000);
    assert.equal(hasExited(child), true);
  });

  it('kills a child that ignores SIGTERM after graceMs', { skip: posixOnly }, async () => {
    const child = await node(IGNORES_SIGTERM);
    const started = Date.now();
    assert.equal(await stopChild(child, { graceMs: 50 }), true);
    assert.equal(child.signalCode, 'SIGKILL');
    assert.ok(Date.now() - started >= 45);
  });

  it('does not signal a child that has exited, and resolves at once', async (t) => {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await once(child, 'exit');
    assert.equal(hasExited(child), true);
    const kill = t.mock.method(child, 'kill');
    const started = Date.now();
    assert.equal(await stopChild(child, { graceMs: 5000, endStdin: true }), true);
    assert.equal(kill.mock.callCount(), 0);
    assert.ok(Date.now() - started < 50);
  });

  it('graceMs 0 kills at once with SIGKILL', { skip: posixOnly }, async (t) => {
    const child = await node(IGNORES_SIGTERM);
    const kill = t.mock.method(child, 'kill');
    assert.equal(await stopChild(child, { graceMs: 0 }), true);
    assert.deepEqual(kill.mock.calls.map((call) => call.arguments), [['SIGKILL']]);
    assert.equal(child.signalCode, 'SIGKILL');
  });

  it('endStdin ends a child that stops at the end of its input', async () => {
    const child = await node("process.stdin.on('end', () => process.exit(0)); process.stdin.resume(); process.stdout.write('ready\\n');");
    assert.equal(await stopChild(child, { graceMs: 5000, signal: null, endStdin: true }), true);
    assert.equal(child.exitCode, 0);
    assert.equal(child.signalCode, null);
  });

  it('resolves every one of several concurrent stops', async () => {
    const child = await node(IGNORES_SIGTERM);
    const results = await Promise.all([stopChild(child, { graceMs: 30 }), stopChild(child, { graceMs: 60 })]);
    assert.deepEqual(results, [true, true]);
    assert.equal(hasExited(child), true);
  });

  it('gives up settleMs after the kill when the child does not exit, resolving false', async () => {
    // A child that takes no signal: what a process stuck in the kernel looks like from here.
    const stuck = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, stdin: null, kill: () => true }) as unknown as ChildProcess;
    const started = Date.now();
    assert.equal(await stopChild(stuck, { graceMs: 10, settleMs: 20 }), false);
    assert.ok(Date.now() - started >= 25);
    assert.equal(stuck.listenerCount('exit'), 0);
  });

  it('leaves no timer that keeps the process alive after the child exited', async () => {
    // A process that stops a child with a long grace period ends as soon as the child has gone.
    const script = `
      import { spawn } from 'node:child_process';
      import { stopChild } from ${JSON.stringify(CHILD_TS)};
      const child = spawn(process.execPath, ['-e', "process.stdin.on('end', () => process.exit(0)); process.stdin.resume();"], { stdio: ['pipe', 'ignore', 'inherit'] });
      await new Promise((ready) => child.once('spawn', ready));
      await stopChild(child, { graceMs: 30000, signal: null, endStdin: true, settleMs: 30000 });
    `;
    const started = Date.now();
    const outer = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'inherit' });
    const [code] = await once(outer, 'exit');
    assert.equal(code, 0);
    assert.ok(Date.now() - started < 5000, `the process took ${Date.now() - started} ms to end`);
  });
});

describe('endProcess', () => {
  it('ends the process with the code, even while something it opened still holds it', async () => {
    const script = `
      import { createServer } from 'node:net';
      import { endProcess } from ${JSON.stringify(CHILD_TS)};
      createServer().listen(0, '127.0.0.1', () => endProcess(3));
    `;
    const started = Date.now();
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'inherit' });
    const [code] = await once(child, 'exit');
    assert.equal(code, 3);
    assert.ok(Date.now() - started < 3000, `the process took ${Date.now() - started} ms to end`);
  });
});

describe('whenProcessGone', () => {
  it('calls back once the process has ended, and not before', async () => {
    const child = await node(WAITS);
    let calls = 0;
    const gone = new Promise<void>((done) => whenProcessGone(child.pid!, () => (calls++, done()), 50));
    // The timer does not hold this process; the child's pipe does.
    await new Promise((done) => setTimeout(done, 300));
    assert.equal(calls, 0);
    child.kill('SIGKILL');
    await gone;
    await new Promise((done) => setTimeout(done, 200));
    assert.equal(calls, 1);
    assert.equal(processAlive(child.pid!), false);
  });

  it('stops looking when told to', async () => {
    const child = await node(WAITS);
    let calls = 0;
    whenProcessGone(child.pid!, () => calls++, 50)();
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
    await new Promise((done) => setTimeout(done, 200));
    assert.equal(calls, 0);
  });

  it('reads a process id from a variable, and nothing else', () => {
    assert.equal(pidOf('4321'), 4321);
    for (const value of [undefined, '', '0', '1', '-5', '12.5', 'abc']) assert.equal(pidOf(value), null, String(value));
  });

  // On Windows a daemon stopped from outside ends at once and cannot stop its servers: they end by themselves.
  it('a type server ends once the daemon that started it is gone', async () => {
    const daemon = await node(WAITS);
    const type = mkdtempSync(join(tmpdir(), 'oa-sdk-child-'));
    try {
      writeFileSync(join(type, 'index.html'), '<script>\n// artifact.json\n({ "name": "gone", "title": "Gone" })\n</script>\n');
      const script = `import { serve } from ${JSON.stringify(new URL('../src/serve.ts', import.meta.url).href)}; await serve({ type: 'gone', mountSite: () => { throw new Error('none'); } });`;
      const server = spawn(process.execPath, ['--input-type=module', '-e', script], {
        env: { ...process.env, OPEN_ARTIFACTS_PORT: '0', OPEN_ARTIFACTS_TYPE_DIR: type, OPEN_ARTIFACTS_DAEMON_PID: String(daemon.pid) },
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      server.stdout!.setEncoding('utf8');
      const exited = once(server, 'exit');
      await once(server.stdout!, 'data');
      await new Promise((done) => setTimeout(done, 1200));
      assert.equal(hasExited(server), false, 'it runs while the daemon does');
      daemon.kill('SIGKILL');
      const [code] = (await Promise.race([exited, new Promise((_, fail) => setTimeout(() => fail(new Error('it still runs')), 10_000))])) as [number];
      assert.equal(code, 0);
    } finally {
      rmSync(type, { recursive: true, force: true });
    }
  });
});
