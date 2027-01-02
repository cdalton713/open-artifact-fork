/** One active host per site: the lock on a data folder (`lease.ts`), and the listener of a host that waits (`front.ts`). */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it, test } from 'node:test';
import { HOME_BOOT_PLACEHOLDER, SHELL_BOOT_PLACEHOLDER } from '../src/core/app/pages.ts';
import { ConfigError, parseConfig } from '../src/core/config.ts';
import { parseNodeEnv } from '../src/node/env.ts';
import { createFront, HEALTH_PATH, type Front, type FrontHandlers } from '../src/node/front.ts';
import { openCatalog, startHost } from '../src/node/host.ts';
import { lockDataDir } from '../src/node/lease.ts';

describe('a data folder has one host', () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-lock-'));
  });
  after(() => rm(dir, { recursive: true, force: true }));

  const inUse = (error: unknown): boolean => error instanceof ConfigError && /OA_DATA_DIR/.test(error.message) && /in use by another host/.test(error.message);

  it('refuses a second one, and takes it once the first let go', async () => {
    const first = await lockDataDir(dir, 0);
    await assert.rejects(lockDataDir(dir, 100), inUse);
    await assert.rejects(lockDataDir(dir, 0), inUse, 'being refused did not end the first one\'s lock');
    assert.equal(first.held, true);
    await first.release();
    assert.equal(first.held, false);
    const second = await lockDataDir(dir, 0);
    await second.release();
  });

  it('waits for one that is about to end', async () => {
    const first = await lockDataDir(dir, 0);
    const second = lockDataDir(dir, 5_000);
    setTimeout(() => void first.release(), 100);
    await (await second).release();
  });

  it('is held against another process, and gone with it however it ends', async () => {
    const lease = new URL('../src/node/lease.ts', import.meta.url).href;
    const child = spawn(process.execPath, ['--input-type=module', '-e', `const { lockDataDir } = await import(${JSON.stringify(lease)}); await lockDataDir(${JSON.stringify(dir)}); console.log('locked'); setInterval(() => {}, 1000);`], { stdio: ['ignore', 'pipe', 'inherit'] });
    await once(child.stdout, 'data');
    await assert.rejects(lockDataDir(dir, 0), inUse);
    const ended = once(child, 'exit');
    child.kill('SIGKILL');
    await ended;
    await (await lockDataDir(dir, 5_000)).release();
  });

  it('a second startHost is refused; a command beside the host is not', async () => {
    const assets = join(dir, 'assets');
    const ui = join(dir, 'ui');
    await mkdir(join(assets, 'editors'), { recursive: true });
    await mkdir(join(ui, 'shell'), { recursive: true });
    await mkdir(join(ui, 'home'), { recursive: true });
    await writeFile(join(ui, 'shell', 'index.html'), SHELL_BOOT_PLACEHOLDER);
    await writeFile(join(ui, 'home', 'index.html'), HOME_BOOT_PLACEHOLDER);
    const config = parseConfig({ OA_APP_ORIGIN: 'http://localhost:4900', OA_CONTENT_ORIGIN: 'http://{id}.content.localhost:4900', OA_SIGNING_KEYS: 'l'.repeat(40), OA_OWNER_KEY: 'o'.repeat(40) });
    const env = parseNodeEnv({ OA_DATA_DIR: join(dir, 'data'), OA_PORT: '0', OA_ASSETS_DIR: assets });
    const options = { config, env, uiDir: ui, log: () => undefined };
    const host = await startHost(options);
    try {
      await assert.rejects(startHost(options), inUse);
      const { catalog, driver } = await openCatalog(env.dataDir, config);
      await catalog.createUser({ name: 'Ada' });
      await driver.close();
      assert.equal((await fetch(host.listening + HEALTH_PATH)).status, 200, 'the first one goes on');
    } finally {
      await host.stop();
    }
    await (await startHost(options)).stop();
  });
});

describe('the listener of a host that waits', () => {
  const answer: FrontHandlers = { request: (_req, res) => void res.end('served'), upgrade: (_req, socket) => void socket.end('HTTP/1.1 101 Switching Protocols\r\n\r\n'), check: async () => undefined };
  const fronts: Front[] = [];
  const front = async (options: { holdMs?: number; standbyMs?: number } = {}): Promise<{ front: Front; at: string; port: number }> => {
    const made = createFront({ version: '1.2.3', ...options });
    fronts.push(made);
    const port = await made.listen(0, '127.0.0.1');
    return { front: made, at: `http://127.0.0.1:${port}`, port };
  };
  after(() => {
    for (const { server } of fronts) {
      server.close();
      server.closeAllConnections();
    }
  });
  const health = async (at: string): Promise<{ status: number; body: Record<string, unknown> }> => {
    const got = await fetch(at + HEALTH_PATH);
    return { status: got.status, body: (await got.json()) as Record<string, unknown> };
  };

  test('unhealthy until the database answered, then healthy while it stands by, then healthy as itself', async () => {
    const { front: f, at } = await front();
    assert.equal((await health(at)).status, 503);
    f.standby();
    const waiting = await health(at);
    assert.equal(waiting.status, 200, 'a platform stops the old host only when the new one is healthy');
    assert.equal(waiting.body.standby, true);
    assert.equal(waiting.body.version, '1.2.3');
    f.open(answer);
    assert.deepEqual((await health(at)).body, { openArtifacts: 1, openArtifact: 1, version: '1.2.3' });
  });

  test('a request that comes early is held, and answered once the host opens', async () => {
    const { front: f, at } = await front();
    f.standby();
    const early = fetch(`${at}/a/x`);
    assert.equal(await Promise.race([early, new Promise((done) => setTimeout(() => done('held'), 100))]), 'held');
    f.open(answer);
    assert.equal(await (await early).text(), 'served');
  });

  test('it is told to come back when the wait takes too long; a socket is told at once', async () => {
    const { front: f, at, port } = await front({ holdMs: 50 });
    f.standby();
    const refused = await fetch(at);
    assert.equal(refused.status, 503);
    assert.equal(refused.headers.get('retry-after'), '5');
    assert.equal(((await refused.json()) as { code: string }).code, 'unavailable');
    const socket = connect(port, '127.0.0.1');
    socket.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    const [first] = (await once(socket, 'data')) as [Buffer];
    assert.match(first.toString(), /^HTTP\/1\.1 503 /);
    socket.destroy();
  });

  test('one that stands by for long is a second copy, not a hand-over: no longer healthy, until its turn comes', async () => {
    const { front: f, at } = await front({ standbyMs: 50 });
    f.standby();
    await new Promise((done) => setTimeout(done, 80));
    f.standby();
    assert.equal((await health(at)).status, 503);
    f.open(answer);
    assert.equal((await health(at)).status, 200);
  });

  test('a host that is no longer the active one answers nothing more', async () => {
    const { front: f, at } = await front();
    f.open(answer);
    f.shut('Another host took over.');
    const got = await fetch(at);
    assert.equal(got.status, 503);
    assert.equal(((await got.json()) as { message: string }).message, 'Another host took over.');
    const after = await health(at);
    assert.equal(after.status, 503);
    assert.equal(after.body.message, 'Another host took over.');
    f.open(answer);
    assert.equal((await fetch(at)).status, 503, 'and does not open again');
  });
});
