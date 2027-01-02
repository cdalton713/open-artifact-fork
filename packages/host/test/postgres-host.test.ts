/**
 * The host on a real Postgres: the driver's promises, one active host at a time, and handing the site over. Needs
 * `OA_TEST_DATABASE_URL`, a server where databases may be made and dropped (CI has one); skipped without it.
 */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { HOME_BOOT_PLACEHOLDER, SHELL_BOOT_PLACEHOLDER } from '../src/core/app/pages.ts';
import { ConfigError, parseConfig } from '../src/core/config.ts';
import { parseDatabaseEnv } from '../src/node/database-env.ts';
import { parseNodeEnv } from '../src/node/env.ts';
import { HEALTH_PATH } from '../src/node/front.ts';
import { openCatalog, startHost, type RunningHost } from '../src/node/host.ts';
import { openPostgres, type PostgresDriver, type PostgresOptions } from '../src/node/postgres.ts';
import { realDatabase } from './postgres-shim.ts';

const server = process.env.OA_TEST_DATABASE_URL;
const QUICK = { pollMs: 30, pingMs: 50, lostMs: 400 };

/** Resolves when `check` holds; fails after `ms`. */
async function until(what: string, check: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) assert.fail(`${what}: not within ${ms} ms`);
    await sleep(20);
  }
}

describe('the host on Postgres', { skip: !server && 'OA_TEST_DATABASE_URL names no server' }, () => {
  let url: string;
  const drivers: PostgresDriver[] = [];
  const open = (options: PostgresOptions = {}, at = url): PostgresDriver => {
    const driver = openPostgres(parseDatabaseEnv({ OA_DATABASE_URL: at })!, { times: QUICK, ...options });
    drivers.push(driver);
    return driver;
  };
  /** Ends every other connection to this database, as a restart of the server does. */
  const endSessions = (by: PostgresDriver): Promise<unknown> => by.all('SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()').catch(() => undefined);

  before(async () => {
    url = await realDatabase(server!);
  });
  afterEach(async () => {
    await Promise.all(drivers.splice(0).map((driver) => driver.close()));
  });

  it('a batch is all or nothing, and no other write lands inside it', async () => {
    const driver = open();
    await driver.run('CREATE TABLE marks (n INTEGER PRIMARY KEY, who TEXT)');
    await assert.rejects(driver.batch([{ sql: 'INSERT INTO marks (n, who) VALUES (?, ?)', params: [1, 'a'] }, { sql: 'INSERT INTO marks (n, who) VALUES (?, ?)', params: [1, 'b'] }]));
    assert.equal((await driver.get<{ n: number }>('SELECT COUNT(*) AS n FROM marks'))!.n, 0);
    const failing = driver.batch([{ sql: 'INSERT INTO marks (n, who) VALUES (?, ?)', params: [2, 'a'] }, { sql: 'SELECT 1 / 0' }]);
    const beside = driver.run('INSERT INTO marks (n, who) VALUES (?, ?)', [3, 'beside']);
    await assert.rejects(failing);
    assert.equal((await beside).changes, 1);
    assert.deepEqual(await driver.all('SELECT n, who FROM marks'), [{ n: 3, who: 'beside' }], 'the write beside the failed batch stays');
  });

  it('several processes may open an empty database at once: one of them migrates it', async () => {
    const empty = await realDatabase(server!);
    const database = parseDatabaseEnv({ OA_DATABASE_URL: empty });
    const dir = await mkdtemp(join(tmpdir(), 'open-artifacts-pg-'));
    try {
      const opened = await Promise.all([1, 2, 3].map(() => openCatalog(dir, { signingKeys: ['k'.repeat(40)] }, database)));
      const user = await opened[0]!.catalog.createUser({ name: 'Ada' });
      assert.equal((await opened[2]!.catalog.getUser(user.id))?.name, 'Ada');
      await Promise.all(opened.map(({ driver }) => driver.close()));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('a second host waits, and is active once the first let go', async () => {
    const first = await open().acquire();
    let waited = 0;
    const second = open().acquire({ onWaiting: () => waited++ });
    await until('the second asks', () => waited > 1);
    await first.confirm();
    assert.equal(first.held, true);
    await first.release();
    const lease = await second;
    assert.equal(lease.held, true);
    await assert.rejects(first.confirm());
  });

  it('a write asked for after the site was let go does not land; one asked for before does', async () => {
    const driver = open();
    await driver.run('CREATE TABLE last (n INTEGER)');
    const lease = await driver.acquire();
    const before = driver.run('INSERT INTO last (n) VALUES (1)');
    const release = lease.release();
    await assert.rejects(driver.run('INSERT INTO last (n) VALUES (2)'), /let the site go/);
    await assert.rejects(driver.batch([{ sql: 'INSERT INTO last (n) VALUES (3)' }]), /let the site go/);
    await Promise.all([before, release]);
    assert.deepEqual(await open().all('SELECT n FROM last'), [{ n: 1 }]);
  });

  it('a wait ends when it is told to', async () => {
    await open().acquire();
    const stop = new AbortController();
    const waiting = open().acquire({ signal: stop.signal, onWaiting: () => stop.abort() });
    await assert.rejects(waiting, { name: 'AbortError' });
  });

  it('a host whose session ends has lost the site: it is told once, and writes nothing more', async () => {
    const driver = open();
    await driver.run('CREATE TABLE kept (n INTEGER)');
    const lost: Error[] = [];
    const lease = await driver.acquire({ onLost: (error) => lost.push(error) });
    await endSessions(open());
    await until('it is told', () => lost.length > 0);
    assert.equal(lease.held, false);
    await assert.rejects(lease.confirm(), /no longer the site's active one/);
    await assert.rejects(driver.run('INSERT INTO kept (n) VALUES (1)'), /no longer the site's active one/);
    await assert.rejects(driver.batch([{ sql: 'INSERT INTO kept (n) VALUES (1)' }]), /no longer the site's active one/);
    const other = open();
    assert.equal((await other.acquire()).held, true);
    assert.equal((await other.get<{ n: number }>('SELECT COUNT(*) AS n FROM kept'))!.n, 0);
    assert.equal(lost.length, 1);
  });

  it('a database that goes silent is lost before it lets the lock go', async () => {
    // Passes bytes on until it is told to stop, and then keeps the connections open.
    let silent = false;
    const sockets: Socket[] = [];
    const target = new URL(url);
    const relay = createServer((client) => {
      const upstream = connect(Number(target.port || 5432), target.hostname);
      sockets.push(client, upstream);
      for (const [from, to] of [[client, upstream], [upstream, client]] as const) {
        from.on('data', (chunk) => void (silent || to.write(chunk)));
        from.on('error', () => undefined);
        from.on('close', () => void (silent || to.destroy()));
      }
    });
    await new Promise<void>((done) => relay.listen(0, '127.0.0.1', done));
    const through = new URL(url);
    through.hostname = '127.0.0.1';
    through.port = String((relay.address() as AddressInfo).port);
    try {
      let lost: Error | undefined;
      const lease = await open({}, through.href).acquire({ onLost: (error) => (lost = error) });
      silent = true;
      await until('it gives up', () => !!lost);
      assert.match(lost!.message, /has not answered/);
      assert.equal(lease.held, false);
      let waiting = 0;
      const next = open();
      const stop = new AbortController();
      const wait = next.acquire({ signal: stop.signal, onWaiting: () => waiting++ });
      await until('the lock is still taken then', () => waiting > 0);
      stop.abort();
      await assert.rejects(wait);
    } finally {
      for (const socket of sockets) socket.destroy();
      relay.close();
    }
  });

  it('notices a session that no longer has the lock, as behind a transaction pooler', async () => {
    const driver = open();
    let lost: Error | undefined;
    await driver.acquire({ onLost: (error) => (lost = error) });
    await driver.batch([{ sql: 'SELECT pg_advisory_unlock_all()' }]);
    await until('it is noticed', () => !!lost);
    assert.match(lost!.message, /pooler/);
  });

  it('wrong settings end the start; a server that is not there yet is waited for', async () => {
    const nowhere = new URL(url);
    nowhere.pathname = '/no_such_database';
    await assert.rejects(open({}, nowhere.href).acquire(), (error: unknown) => error instanceof ConfigError && /OA_DATABASE_URL/.test(error.message));
    const down = new URL(url);
    down.port = '1';
    const lines: string[] = [];
    const stop = new AbortController();
    const waiting = open({ log: (line) => lines.push(line) }, down.href).acquire({ signal: stop.signal });
    waiting.catch(() => undefined);
    await until('it says so', () => lines.length > 0).finally(() => stop.abort());
    assert.match(lines[0]!, /does not answer yet/);
    await assert.rejects(waiting);
  });

  describe('two hosts', () => {
    let dir: string;
    const hosts: RunningHost[] = [];
    const options = (name: string, port: number, database: string) => ({
      config: parseConfig({ OA_APP_ORIGIN: 'http://localhost:4900', OA_CONTENT_ORIGIN: 'http://{id}.content.localhost:4900', OA_SIGNING_KEYS: 'h'.repeat(40), OA_OWNER_KEY: 'o'.repeat(40) }),
      env: parseNodeEnv({ OA_DATA_DIR: join(dir, name), OA_PORT: String(port), OA_ASSETS_DIR: join(dir, 'assets'), OA_DATABASE_URL: database }),
      uiDir: join(dir, 'ui'),
      log: () => undefined,
    });
    const freePort = async (): Promise<number> => {
      const probe = createServer();
      await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
      const { port } = probe.address() as AddressInfo;
      await new Promise<void>((done) => probe.close(() => done()));
      return port;
    };
    const health = async (port: number): Promise<{ status: number; body: { standby?: boolean; code?: string } } | null> => {
      try {
        const got = await fetch(`http://127.0.0.1:${port}${HEALTH_PATH}`);
        return { status: got.status, body: (await got.json()) as { standby?: boolean; code?: string } };
      } catch {
        return null;
      }
    };

    before(async () => {
      dir = await mkdtemp(join(tmpdir(), 'open-artifacts-pg-hosts-'));
      await mkdir(join(dir, 'assets', 'editors'), { recursive: true });
      for (const page of [['shell', SHELL_BOOT_PLACEHOLDER], ['home', HOME_BOOT_PLACEHOLDER]] as const) {
        await mkdir(join(dir, 'ui', page[0]), { recursive: true });
        await writeFile(join(dir, 'ui', page[0], 'index.html'), page[1]);
      }
    });
    afterEach(() => Promise.all(hosts.splice(0).map((host) => host.stop())));
    after(() => rm(dir, { recursive: true, force: true }));

    it('the new one is healthy while it waits, holds what comes in, and goes on where the old one stopped', async () => {
      const database = await realDatabase(server!);
      const old = await startHost(options('old', 0, database));
      hosts.push(old);
      const user = await old.catalog.createUser({ name: 'Ada' });
      const port = await freePort();
      const lines: string[] = [];
      const starting = startHost({ ...options('new', port, database), log: (line) => lines.push(line) });
      await until('the new one stands by', async () => (await health(port))?.body.standby === true);
      assert.equal((await health(port))!.status, 200);
      assert.equal((await health(old.port))!.body.standby, undefined);
      const early = fetch(`http://127.0.0.1:${port}/api/open-artifacts.site`, { headers: { host: 'localhost:4900' } });
      await old.stop();
      const next = await starting;
      hosts.push(next);
      assert.notEqual((await early).status, 503, 'the held request is answered by the host');
      assert.equal((await next.catalog.getUser(user.id))?.name, 'Ada');
      assert.deepEqual((await health(port))!.body.standby, undefined);
      assert.equal(lines.filter((line) => /Another host is active/.test(line)).length, 1, 'said once');
    });

    it('one that loses its database answers 503 and says so', async () => {
      const database = await realDatabase(server!);
      let lost: Error | undefined;
      const host = await startHost({ ...options('losing', 0, database), onLost: (error) => (lost = error) });
      hosts.push(host);
      await endSessions(open({}, database));
      await until('it is told', () => !!lost);
      assert.equal((await fetch(host.listening)).status, 503);
      assert.equal((await health(host.port))!.status, 503);
    });
  });
});
