import { TEST_HOME } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'node:test';
import type { DaemonState } from '@openartifactsai/protocol';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { files } from '../src/paths.ts';

// The lock of a daemon that is gone may name a process id the system has since given to another program (seen on
// Windows: PowerShell). That program is no daemon: the next daemon starts, and the program is left alone.

const running: Daemon[] = [];
const others: ChildProcess[] = [];

afterEach(() => {
  for (const daemon of running.splice(0)) daemon.close('test');
  for (const child of others.splice(0)) child.kill();
  rmSync(files.lock(), { force: true });
  rmSync(files.daemon(), { force: true });
});

/** Another program, alive until the test ends: with `listen`, it also listens on a port of its own. */
async function otherProcess(listen = false): Promise<{ pid: number; port: number }> {
  const script = listen
    ? "const s = require('node:net').createServer(() => {}); s.listen(0, '127.0.0.1', () => console.log(s.address().port));"
    : "console.log(0); setInterval(() => {}, 1000);";
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  others.push(child);
  const port = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.stdout!.once('data', (chunk) => resolve(Number(String(chunk).trim())));
  });
  return { pid: child.pid!, port };
}

/** A port nothing listens on. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** The files a daemon that ended without cleaning up leaves: its lock, and `daemon.json` unless `state` is false. */
function leftBehind(pid: number, port: number, state = true): void {
  mkdirSync(TEST_HOME, { recursive: true });
  writeFileSync(files.lock(), String(pid));
  if (state) {
    const left: DaemonState = { url: `http://127.0.0.1:${port}`, port, pid, token: 'gone', version: '0.0.0', startedAt: new Date().toISOString() };
    writeFileSync(files.daemon(), JSON.stringify(left));
  }
}

async function start(): Promise<Daemon> {
  const daemon = await startDaemon({ port: 0 });
  running.push(daemon);
  return daemon;
}

test('a daemon starts when its lock names a process that took over the id of a daemon that is gone', async () => {
  const other = await otherProcess();
  leftBehind(other.pid, await freePort());
  await start();
  assert.equal(readFileSync(files.lock(), 'utf8'), String(process.pid));
  assert.equal((JSON.parse(readFileSync(files.daemon(), 'utf8')) as DaemonState).pid, process.pid);
  assert.doesNotThrow(() => process.kill(other.pid, 0), 'the other program is left alone');
});

test('a daemon that listens where daemon.json says keeps its lock', async () => {
  const other = await otherProcess(true);
  leftBehind(other.pid, other.port);
  await assert.rejects(start(), /Another open-artifacts daemon \(pid \d+\) runs/);
  assert.equal(readFileSync(files.lock(), 'utf8'), String(other.pid));
});

test('a daemon starts when its lock names another program and the port in daemon.json is another home\'s daemon now', async () => {
  const other = await otherProcess();
  const elsewhere = createHttpServer((_req, res) => res.end(JSON.stringify({ openArtifacts: 1, version: '0.0.0', pid: process.ppid })));
  await new Promise<void>((resolve) => elsewhere.listen(0, '127.0.0.1', resolve));
  try {
    leftBehind(other.pid, (elsewhere.address() as { port: number }).port);
    await start();
    assert.equal(readFileSync(files.lock(), 'utf8'), String(process.pid));
    assert.doesNotThrow(() => process.kill(other.pid, 0), 'the other program is left alone');
  } finally {
    elsewhere.closeAllConnections();
    elsewhere.close();
  }
});

test('a daemon still starting (a fresh lock, no daemon.json yet) keeps its lock', async () => {
  const other = await otherProcess();
  leftBehind(other.pid, 0, false);
  await assert.rejects(start(), /Another open-artifacts daemon \(pid \d+\) runs/);
  assert.equal(readFileSync(files.lock(), 'utf8'), String(other.pid));
  assert.equal(existsSync(files.daemon()), false);
});

test('a lock long past any start, with no daemon.json of its process, is taken over', async () => {
  const other = await otherProcess();
  leftBehind(other.pid, 0, false);
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(files.lock(), old, old);
  await start();
  assert.equal(readFileSync(files.lock(), 'utf8'), String(process.pid));
});

test('a lock just made, whose process id is not written yet, is not taken for one left behind', async () => {
  const other = await otherProcess();
  mkdirSync(TEST_HOME, { recursive: true });
  writeFileSync(files.lock(), '');
  const starting = assert.rejects(start(), /Another open-artifacts daemon \(pid \d+\) runs/);
  await pause(300);
  writeFileSync(files.lock(), String(other.pid));
  await starting;
  assert.equal(readFileSync(files.lock(), 'utf8'), String(other.pid));
});

test('a lock that stays empty was left behind', async () => {
  mkdirSync(TEST_HOME, { recursive: true });
  writeFileSync(files.lock(), '');
  await start();
  assert.equal(readFileSync(files.lock(), 'utf8'), String(process.pid));
});

/**
 * Starts a daemon in each of `count` processes of its own, all at the same moment, on this test's home. Answers what
 * each said: the pid of one that listens, or why it does not.
 */
async function startTogether(count: number): Promise<Array<{ pid?: number; refused?: string }>> {
  const go = join(TEST_HOME, `go-${Date.now()}`);
  const script = `
    const { existsSync } = await import('node:fs');
    const { startDaemon } = await import(${JSON.stringify(new URL('../src/daemon.ts', import.meta.url).href)});
    console.log('here');
    while (!existsSync(${JSON.stringify(go)})) await new Promise((done) => setImmediate(done));
    await startDaemon({ port: 0 }).then(() => console.log(JSON.stringify({ pid: process.pid })), (error) => { console.log(JSON.stringify({ refused: String(error.message) })); process.exit(0); });
  `;
  const starters = Array.from({ length: count }, () => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: ['ignore', 'pipe', 'inherit'] });
    others.push(child);
    const lines: string[] = [];
    let rest = '';
    let wake = (): void => {};
    child.stdout!.on('data', (chunk) => {
      const parts = (rest + String(chunk)).split('\n');
      rest = parts.pop()!;
      lines.push(...parts);
      wake();
    });
    child.once('exit', () => wake());
    return async (at: number): Promise<string> => {
      while (lines.length <= at && child.exitCode === null) await new Promise<void>((resolve) => (wake = resolve));
      return lines[at] ?? '{"refused":"it ended without a word"}';
    };
  });
  for (const said of starters) assert.equal(await said(0), 'here');
  writeFileSync(go, '');
  try {
    return await Promise.all(starters.map(async (said) => JSON.parse(await said(1)) as { pid?: number; refused?: string }));
  } finally {
    rmSync(go, { force: true });
  }
}

for (const [what, prepare] of [
  ['no lock', () => {}],
  ['the lock of a daemon that was killed', () => leftBehind(2 ** 30, 1)],
] as const) {
  test(`of several daemons started at the same moment, one runs (${what})`, async () => {
    for (let round = 0; round < 3; round++) {
      mkdirSync(TEST_HOME, { recursive: true });
      prepare();
      const said = await startTogether(6);
      const running = said.flatMap((one) => one.pid ?? []);
      assert.equal(running.length, 1, JSON.stringify(said));
      for (const { refused } of said) if (refused) assert.match(refused, /Another open-artifacts daemon \(pid \d+\) runs/);
      assert.equal(readFileSync(files.lock(), 'utf8'), String(running[0]));
      assert.equal((JSON.parse(readFileSync(files.daemon(), 'utf8')) as DaemonState).pid, running[0]);
      const gone = others.splice(0).map((child) => child.exitCode !== null || new Promise((resolve) => (child.once('exit', resolve), child.kill('SIGKILL'))));
      await Promise.all(gone);
      rmSync(files.lock(), { force: true });
      rmSync(files.daemon(), { force: true });
    }
  });
}
