/**
 * Old copies in the shared folder `<home>/runtime/<version>/` go, also when nothing was installed or copied by this
 * daemon: the kit copies an app's own runtime before it starts it, so each update of the app left a copy (134 MB of
 * them each time) that nobody removed.
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { compareVersions, readRuntimesFile } from '@openartifactsai/harness-kit';
import { RuntimeManager, pruneShared } from '../src/runtime.ts';
import { makeRuntime } from './runtime-fixtures.ts';

const SHARED = join(TEST_HOME, 'runtime');
const MINUTE = 60_000;

beforeEach(() => {
  for (const name of ['runtime', 'runtimes.json', 'settings.json', 'host.json']) rmSync(join(TEST_HOME, name), { recursive: true, force: true });
});

const there = (): string[] => readdirSync(SHARED).sort((a, b) => (a.startsWith('.') || b.startsWith('.') ? a.localeCompare(b) : compareVersions(a, b)));
const shared = (...versions: string[]): void => versions.forEach((v) => makeRuntime(join(SHARED, v), v));
const managerOf = (version: string, lines: string[] = []): RuntimeManager =>
  new RuntimeManager({ version, own: { dir: join(SHARED, version), version, protocols: { min: 1, max: 1 } }, log: (line) => lines.push(line), broadcast: () => undefined, idle: () => false, connected: () => [], switchTo: () => undefined });

test('a daemon started from a copy removes the old ones by itself: a shared home keeps three', async () => {
  shared('0.36.0', '0.37.0', '0.38.0', '0.39.0', '0.40.0');
  const lines: string[] = [];
  const manager = managerOf('0.40.0', lines);
  manager.start();
  // Not at once: the daemon it took over from may still run from its folder.
  manager.tick(Date.now());
  await manager.settled();
  assert.equal(there().length, 5);
  manager.tick(Date.now() + 2 * MINUTE);
  await manager.settled();
  assert.deepEqual(there(), ['0.38.0', '0.39.0', '0.40.0']);
  assert.match(lines.join('\n'), /removed the old runtimes 0\.37\.0, 0\.36\.0/);
  manager.close();
});

test('the home of one app keeps the version it runs, and what is newer', async () => {
  shared('0.38.0', '0.39.0', '0.40.0', '0.41.0');
  assert.deepEqual((await pruneShared({ running: '0.40.0', oneApp: true })).sort(), ['0.38.0', '0.39.0']);
  assert.deepEqual(there(), ['0.40.0', '0.41.0']);
  // One that runs from the app's own folder leaves no older copy.
  assert.deepEqual(await pruneShared({ running: '0.41.0', oneApp: true }), ['0.40.0']);
});

test('without a daemon that runs, one app\'s home is treated like any other', async () => {
  shared('0.37.0', '0.38.0', '0.39.0', '0.40.0');
  assert.deepEqual(await pruneShared({ keep: ['0.40.0'], oneApp: true }), ['0.37.0']);
});

test('the version the person pinned stays, as do the one running and what is named', async () => {
  shared('0.35.0', '0.36.0', '0.36.4', '0.37.0', '0.38.0', '0.39.0', '0.40.0');
  writeFileSync(join(TEST_HOME, 'settings.json'), JSON.stringify({ runtime: { pin: '~0.36' } }));
  assert.deepEqual((await pruneShared({ running: '0.36.4' })).sort(), ['0.35.0', '0.36.0']);
  assert.deepEqual(there(), ['0.36.4', '0.37.0', '0.38.0', '0.39.0', '0.40.0'], 'newer than the one running: kept');
  assert.deepEqual(await pruneShared({ running: '0.40.0', keep: ['0.38.0'], oneApp: true }), ['0.39.0', '0.37.0']);
  assert.deepEqual(there(), ['0.36.4', '0.38.0', '0.40.0']);
});

test('a folder that cannot be moved stays whole, and goes the next time; what was left half removed goes too', async () => {
  shared('0.39.0', '0.40.0');
  mkdirSync(join(SHARED, '.trash-0.38.0-aa', 'vendor'), { recursive: true });
  mkdirSync(join(SHARED, '.staging-0.40.0-1-new'));
  mkdirSync(join(SHARED, '.staging-0.40.0-1-old'));
  const old = new Date(Date.now() - 2 * 60 * MINUTE);
  utimesSync(join(SHARED, '.staging-0.40.0-1-old'), old, old);
  // Windows refuses to rename a folder a process works in.
  const rename = mock.method(fsp, 'rename', async () => {
    throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
  });
  assert.deepEqual(await pruneShared({ running: '0.40.0', oneApp: true }), []);
  assert.deepEqual(there(), ['.staging-0.40.0-1-new', '0.39.0', '0.40.0'].sort((a, b) => (a.startsWith('.') || b.startsWith('.') ? a.localeCompare(b) : compareVersions(a, b))));
  rename.mock.restore();
  assert.deepEqual(await pruneShared({ running: '0.40.0', oneApp: true }), ['0.39.0']);
});

test('the list of runtimes forgets a copy that was removed, and only that', async () => {
  shared('0.39.0', '0.40.0');
  const host = makeRuntime(tempDir('open-artifacts-host-'), '0.38.0');
  writeFileSync(
    join(TEST_HOME, 'runtimes.json'),
    JSON.stringify({ runtimes: [{ dir: join(SHARED, '0.39.0'), version: '0.39.0', harness: 'daemon' }, { dir: join(SHARED, '0.40.0'), version: '0.40.0', harness: 'daemon' }, { dir: host, version: '0.38.0', harness: 'app' }] }),
  );
  await pruneShared({ running: '0.40.0', oneApp: true });
  assert.deepEqual(readRuntimesFile(TEST_HOME).runtimes.map((r) => r.version), ['0.40.0', '0.38.0']);
});
