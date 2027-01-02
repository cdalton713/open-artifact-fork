/**
 * `--sandbox <dir>`: an instance of its own in one folder. The flag moves the home, the type servers' folder, the
 * workspace and the types, turns off the browser and the statistics, and wins over the environment.
 */
import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { sandboxDirs, sandboxEnv, useSandbox } from '../src/sandbox.ts';

const CLI = resolve(import.meta.dirname, '..', 'src', 'bin', 'open-artifacts.ts');

test('a sandbox keeps its home, type servers, workspace and types in one folder, with no browser and no statistics', () => {
  const dir = tempDir('open-artifacts-sandbox-');
  const own = join(dir, 'my-type-source');
  assert.deepEqual(sandboxEnv(dir), {
    OPEN_ARTIFACTS_HOME: join(dir, 'home'),
    OPEN_ARTIFACTS_TYPE_SERVER_HOME: join(dir, 'type-servers'),
    OPEN_ARTIFACTS_HOME_WORKSPACE: join(dir, 'workspace'),
    OPEN_ARTIFACTS_USER_TYPES: join(dir, 'types'),
    OPEN_ARTIFACTS_INSTALLED_TYPES: undefined,
    OPEN_ARTIFACTS_EXTRA_TYPES: undefined,
    OPEN_ARTIFACTS_BROWSER: 'none',
    OPEN_ARTIFACTS_DESKTOP_LAUNCH: 'off',
    OPEN_ARTIFACTS_STATISTICS: 'off',
  });
  // The flag wins over what the environment says, and other types' folders are taken out.
  const env: NodeJS.ProcessEnv = { OPEN_ARTIFACTS_HOME: '/elsewhere', OPEN_ARTIFACTS_EXTRA_TYPES: '/more', OPEN_ARTIFACTS_INSTALLED_TYPES: '/installed', OPEN_ARTIFACTS_BROWSER: 'default', KEPT: '1' };
  useSandbox(dir, own, env);
  assert.deepEqual(env, {
    KEPT: '1',
    OPEN_ARTIFACTS_HOME: join(dir, 'home'),
    OPEN_ARTIFACTS_TYPE_SERVER_HOME: join(dir, 'type-servers'),
    OPEN_ARTIFACTS_HOME_WORKSPACE: join(dir, 'workspace'),
    OPEN_ARTIFACTS_USER_TYPES: own,
    OPEN_ARTIFACTS_BROWSER: 'none',
    OPEN_ARTIFACTS_DESKTOP_LAUNCH: 'off',
    OPEN_ARTIFACTS_STATISTICS: 'off',
  });
  const at = sandboxDirs(dir);
  assert.deepEqual([existsSync(at.home), existsSync(at.typeServers), existsSync(at.workspace)], [true, true, true]);
  assert.equal(existsSync(at.types), false, 'the types are elsewhere: no empty folder is made for them');
  assert.equal(existsSync(own), false, 'a folder named with --types is the author\'s to make');
});

test('a daemon run with --sandbox is the sandbox\'s own, and other commands given the flag find it', async () => {
  const dir = tempDir('open-artifacts-sandbox-run-');
  const elsewhere = tempDir('open-artifacts-sandbox-other-home-');
  const types = join(dir, 'source');
  mkdirSync(join(types, 'ledger'), { recursive: true });
  writeFileSync(join(types, 'ledger', 'artifact-type.json'), JSON.stringify({ name: 'Ledger', description: 'A ledger of records.' }));
  writeFileSync(join(types, 'ledger', 'SKILL.md'), '---\nname: ledger\ndescription: A ledger of records.\n---\n# Ledger\n');
  writeFileSync(join(types, 'ledger', 'index.html'), '<!doctype html><title>Ledger</title><script>\n// artifact.json\nvar key = "ledger";\nvar capabilities = {};\n// end\n</script>');
  // The environment names another home: the flag wins, and nothing is written there.
  const env = { ...process.env, OPEN_ARTIFACTS_HOME: elsewhere, OPEN_ARTIFACTS_IDLE_MS: '0' };
  const child = spawn(process.execPath, [CLI, '--sandbox', dir, '--types', types, 'daemon', 'run', '--port', '0'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '';
  child.stderr.on('data', (chunk: Buffer) => (said += chunk.toString()));
  let ended = false;
  const exited = new Promise<void>((done) => child.once('exit', () => ((ended = true), done())));
  try {
    await until(() => existsSync(join(dir, 'home', 'daemon.json')), 30000);
    assert.equal(JSON.parse(readFileSync(join(dir, 'home', 'daemon.json'), 'utf8')).pid, child.pid);
    await until(() => /give other commands the same --sandbox/.test(said), 5000);
    assert.deepEqual(readdirSync(elsewhere), [], 'the home the environment named is untouched');

    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
    const status = run('--sandbox', dir, 'daemon', 'status');
    assert.equal(status.status, 0, status.stderr);
    const shown = JSON.parse(status.stdout) as { running: boolean; home: string; pid: number };
    assert.deepEqual([shown.running, shown.home, shown.pid], [true, join(dir, 'home'), child.pid]);
    // The type being tried is there, from the folder --types named.
    const listed = run('--sandbox', dir, '--types', types, 'artifact', JSON.stringify({ action: 'list', scope: 'types' }));
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /"ledger"/);
    // Without the flag, a command looks in the home the environment names, where no daemon runs.
    assert.equal((JSON.parse(run('daemon', 'status').stdout) as { running: boolean }).running, false);

    const bad = run('--sandbox');
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /--sandbox needs a folder/);

    // Stopped the way its author stops it: the same flag, and only this daemon.
    const stopped = run('--sandbox', dir, 'daemon', 'stop');
    assert.equal(stopped.status, 0, stopped.stderr);
    assert.equal((JSON.parse(stopped.stdout) as { stopped: number }).stopped, child.pid);
    await Promise.race([exited, new Promise((done) => setTimeout(done, 15000))]);
    assert.ok(ended, 'the daemon did not end');
  } finally {
    if (!ended) child.kill();
  }
  assert.deepEqual(readdirSync(elsewhere), []);
});
