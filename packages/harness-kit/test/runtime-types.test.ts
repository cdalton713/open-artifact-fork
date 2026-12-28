/**
 * Runtimes an app packaged with some of the built-in types (`runtime pack`; `types` of `vendor/runtime.json`): which one
 * starts, how copies are named, and when a running daemon makes room for one that has the types a caller needs.
 *
 * Each runtime's entry is a stand-in daemon that answers health and says its version and types in `daemon.json`.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { PROTOCOL_MAX, PROTOCOL_MIN, type DaemonState } from '@openartifactsai/protocol';
import { coversTypes, declareHost, ensureDaemon, keepRuntimeCopy, publishFolder, rankRuntimes, runtimeCandidates, runtimeFolderName, runtimeInfo, sharedCopyOf, sharedRuntimes, stagingFolder } from '../src/index.ts';

const PROTOCOLS = { min: PROTOCOL_MIN, max: PROTOCOL_MAX };
const dirs: string[] = [];
const pids = new Set<number>();
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

afterEach(async () => {
  for (const pid of pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
  for (let waited = 0; waited < 5_000 && [...pids].some(alive); waited += 50) await new Promise((r) => setTimeout(r, 50));
  pids.clear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'oa-kit-types-'));
  dirs.push(dir);
  return dir;
}

function runtime(dir: string, version: string, types?: string[]): string {
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'vendor'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@openartifactsai/cli', version, openArtifacts: { protocols: PROTOCOLS } }));
  writeFileSync(join(dir, 'vendor', 'runtime.json'), JSON.stringify({ version, ...(types ? { packed: true, types } : {}) }));
  writeFileSync(join(dir, 'vendor', 'open-artifacts.mjs'), '');
  writeFileSync(
    join(dir, 'scripts', 'open-artifacts.mjs'),
    `import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const home = process.env.OPEN_ARTIFACTS_HOME;
const file = join(home, 'host.json');
const server = createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ openArtifacts: 1, version: ${JSON.stringify(version)} })); });
server.listen(0, '127.0.0.1', () => {
  writeFileSync(join(home, 'daemon.json'), JSON.stringify({ url: 'http://127.0.0.1:' + server.address().port, pid: process.pid, token: 't', version: ${JSON.stringify(version)},
    ...(existsSync(file) ? { host: createHash('sha256').update(readFileSync(file)).digest('hex') } : {}), ...${JSON.stringify(types ? { types } : {})} }));
});
`,
  );
  return dir;
}

const register = (home: string, ...runtimes: Array<{ dir: string; version: string }>): void => writeFileSync(join(home, 'runtimes.json'), JSON.stringify({ runtimes }));
const chosen = (home: string, own?: Parameters<typeof runtimeCandidates>[1]): string[] => rankRuntimes(runtimeCandidates(home, own), { protocols: PROTOCOLS }).map((c) => `${c.source} ${c.version}${c.types ? ` ${c.types.join('+')}` : ''}`);

/** Runs `run` with `home` as the person's home folder, and gives the shared Open Artifacts home in it. */
async function inPersonsHome(run: (shared: string) => void | Promise<void>): Promise<void> {
  const user = temp();
  const shared = join(user, '.agents', 'open-artifacts');
  mkdirSync(shared, { recursive: true });
  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  Object.assign(process.env, { HOME: user, USERPROFILE: user });
  try {
    await run(shared);
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

describe('which runtime starts', () => {
  it('covers: every type is more than any list, and a list never covers every type', () => {
    assert.equal(coversTypes(undefined, undefined), true);
    assert.equal(coversTypes(undefined, ['docs']), true);
    assert.equal(coversTypes(['docs'], undefined), false);
    assert.equal(coversTypes(['docs', 'slides'], ['slides']), true);
    assert.equal(coversTypes(['docs'], ['docs', 'slides']), false);
    assert.equal(coversTypes(['docs'], []), true);
  });

  it('a newer runtime starts in place of the app\'s only when it has the app\'s types', () => {
    const home = temp();
    const own = { dir: runtime(join(home, 'app'), '1.0.0', ['docs', 'slides']), version: '1.0.0' };
    register(
      home,
      { dir: runtime(join(home, 'less'), '3.0.0', ['docs']), version: '3.0.0' },
      { dir: runtime(join(home, 'more'), '2.0.0', ['docs', 'slides', 'motion']), version: '2.0.0' },
      { dir: runtime(join(home, 'whole'), '1.5.0'), version: '1.5.0' },
    );
    assert.deepEqual(chosen(home, own), ['registered 2.0.0 docs+slides+motion', 'registered 1.5.0', 'own 1.0.0 docs+slides']);
    // A caller with a whole runtime takes no less; one that brings none takes any.
    assert.deepEqual(chosen(home, { dir: runtime(join(home, 'cli'), '1.2.0'), version: '1.2.0' }), ['registered 1.5.0', 'own 1.2.0']);
    assert.equal(chosen(home).length, 3);
  });

  it('of the same version only the same types count: what the app packaged is what runs', () => {
    const home = temp();
    const own = { dir: runtime(join(home, 'app'), '1.0.0', ['docs']), version: '1.0.0', copy: true };
    runtime(join(home, 'runtime', '1.0.0'), '1.0.0');
    runtime(join(home, 'runtime', runtimeFolderName('1.0.0', ['docs', 'slides'])), '1.0.0', ['docs', 'slides']);
    assert.deepEqual(chosen(home, own), ['own 1.0.0 docs']);
    runtime(join(home, 'runtime', runtimeFolderName('1.0.0', ['docs'])), '1.0.0', ['docs']);
    assert.deepEqual(chosen(home, own), ['shared 1.0.0 docs', 'own 1.0.0 docs']);
  });

  it('the home the person\'s agent apps share takes whole runtimes only', () =>
    inPersonsHome(async (shared) => {
      const own = { dir: runtime(join(temp(), 'app'), '2.0.0', ['docs']), version: '2.0.0' };
      assert.deepEqual(chosen(shared, own), []);
      await assert.rejects(ensureDaemon({ own, home: shared }), (error: { code?: string; message: string }) => error.code === 'no_daemon' && /packaged with docs only/.test(error.message));
      register(shared, { dir: runtime(join(temp(), 'other'), '3.0.0', ['docs']), version: '3.0.0' });
      runtime(join(shared, 'runtime', '1.0.0'), '1.0.0');
      assert.deepEqual(chosen(shared, own), ['shared 1.0.0']);
    }));
});

describe('copies in the shared folder', () => {
  it('one with some types has a name of its own, whatever order they come in', () => {
    assert.equal(runtimeFolderName('1.0.0'), '1.0.0');
    assert.match(runtimeFolderName('1.0.0', ['docs', 'slides']), /^1\.0\.0\+types\.[0-9a-f]{12}$/);
    assert.equal(runtimeFolderName('1.0.0', ['slides', 'docs']), runtimeFolderName('1.0.0', ['docs', 'slides']));
    assert.notEqual(runtimeFolderName('1.0.0', ['docs']), runtimeFolderName('1.0.0', ['slides']));
  });

  it('is kept beside the whole one of the same version, and each is found as what it is', async () => {
    const home = temp();
    const some = await keepRuntimeCopy(home, runtime(join(home, 'app'), '1.0.0', ['docs']), '1.0.0');
    const whole = await keepRuntimeCopy(home, runtime(join(home, 'cli'), '1.0.0'), '1.0.0');
    assert.equal(some, join(home, 'runtime', runtimeFolderName('1.0.0', ['docs'])));
    assert.equal(whole, join(home, 'runtime', '1.0.0'));
    assert.equal(sharedCopyOf(home, '1.0.0', ['docs']), some);
    assert.equal(sharedCopyOf(home, '1.0.0'), whole);
    assert.equal(sharedCopyOf(home, '1.0.0', ['slides']), null);
    assert.deepEqual(sharedRuntimes(home).map((c) => c.types ?? 'all').sort(), ['all', ['docs']].sort());
  });

  it('one an older daemon kept under the version alone is not taken for a whole one, and makes room for it', async () => {
    const home = temp();
    const mistaken = runtime(join(home, 'runtime', '1.0.0'), '1.0.0', ['docs']);
    assert.deepEqual(sharedRuntimes(home), []);
    assert.equal(sharedCopyOf(home, '1.0.0'), null);
    assert.equal(await keepRuntimeCopy(home, runtime(join(home, 'cli'), '1.0.0'), '1.0.0'), mistaken);
    assert.equal(runtimeInfo(mistaken)?.types, undefined);
    assert.deepEqual(readdirSync(join(home, 'runtime')), ['1.0.0']);
    // The same runtime there already stays.
    writeFileSync(join(mistaken, 'mark'), '');
    const staging = stagingFolder(home, '1.0.0');
    assert.equal(publishFolder(home, runtime(staging, '1.0.0'), '1.0.0'), mistaken);
    assert.ok(existsSync(join(mistaken, 'mark')) && !existsSync(staging));
  });
});

describe('a running daemon', () => {
  const start = async (home: string, dir: string, version: string): Promise<DaemonState> => {
    const env: NodeJS.ProcessEnv = { ...process.env, OPEN_ARTIFACTS_HOME: home };
    delete env.OPEN_ARTIFACTS_DAEMON_BIN;
    const state = await ensureDaemon({ own: { dir, version }, home, env, timeoutMs: 10_000 });
    pids.add(state.pid);
    return state;
  };

  it('makes room for one with a type more, and stays for a caller whose types it has', async () => {
    const home = temp();
    const docs = await start(home, runtime(join(home, 'v1'), '1.0.0', ['docs']), '1.0.0');
    assert.deepEqual(docs.types, ['docs']);
    // The app's next version offers a type more, on the same Open Artifacts.
    const both = await start(home, runtime(join(home, 'v2'), '1.0.0', ['docs', 'slides']), '1.0.0');
    assert.deepEqual(both.types, ['docs', 'slides']);
    assert.ok(!alive(docs.pid));
    assert.equal((await start(home, join(home, 'v1'), '1.0.0')).pid, both.pid);
    // A whole one (the command line of a plugin, say) needs every type.
    const whole = await start(home, runtime(join(home, 'cli'), '1.0.0'), '1.0.0');
    assert.equal(whole.types, undefined);
    assert.equal((await start(home, join(home, 'v2'), '1.0.0')).pid, whole.pid);
  });

  it('stays when nothing newer or as new has the types: a type less is no reason to go back', async () => {
    const home = temp();
    const app = await start(home, runtime(join(home, 'app'), '2.0.0', ['docs']), '2.0.0');
    assert.equal((await start(home, runtime(join(home, 'cli'), '1.0.0'), '1.0.0')).pid, app.pid);
  });

  it('stays when what it lacks is nothing the home\'s app offers', async () => {
    const home = temp();
    declareHost(home, 'my-app', { types: { builtins: ['docs'] } });
    const app = await start(home, runtime(join(home, 'app'), '1.0.0', ['docs']), '1.0.0');
    assert.equal((await start(home, runtime(join(home, 'cli'), '1.0.0'), '1.0.0')).pid, app.pid);
    assert.ok(readFileSync(join(home, 'host.json'), 'utf8').includes('docs'));
  });
});
