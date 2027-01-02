import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Catalog, MIGRATIONS, MISSED_EDITS, migrate } from '@openartifactsai/host';
import { D1_MAX_PARAMS, D1LimitError, d1Driver, ensureMigrated } from '../src/d1.ts';
import { ensureTypeTables } from '../src/site-types.ts';
import { fakeD1 } from './d1-fake.ts';

const KEYS = ['k'.repeat(32)];

test('get answers undefined for no row; all, run and changes', async () => {
  const driver = d1Driver(fakeD1());
  await driver.run('CREATE TABLE t (id TEXT PRIMARY KEY, n INTEGER, b BLOB)');
  assert.equal(await driver.get('SELECT * FROM t WHERE id = ?', ['none']), undefined);
  assert.deepEqual(await driver.run('INSERT INTO t (id, n, b) VALUES (?, ?, ?)', ['a', 1, null]), { changes: 1 });
  await driver.run('INSERT INTO t (id, n, b) VALUES (?, ?, ?)', ['b', 2, new Uint8Array([1, 2, 3])]);
  assert.deepEqual(await driver.get('SELECT id, n, b FROM t WHERE id = ?', ['a']), { id: 'a', n: 1, b: null });
  const blob = await driver.get<{ b: Uint8Array }>('SELECT b FROM t WHERE id = ?', ['b']);
  assert.ok(blob?.b instanceof Uint8Array, 'a BLOB comes back as bytes, not an array of numbers');
  assert.deepEqual([...blob.b], [1, 2, 3]);
  assert.equal((await driver.all('SELECT * FROM t')).length, 2);
  assert.deepEqual(await driver.run('UPDATE t SET n = n + 1'), { changes: 2 });
});

test('refuses more than 100 parameters and undefined with a clear error, before D1', async () => {
  const d1 = fakeD1();
  const driver = d1Driver(d1);
  await driver.run('CREATE TABLE t (id INTEGER)');
  const many = Array.from({ length: D1_MAX_PARAMS + 1 }, (_, i) => i);
  await assert.rejects(driver.all(`SELECT * FROM t WHERE id IN (${many.map(() => '?').join(',')})`, many), D1LimitError);
  const ok = many.slice(0, D1_MAX_PARAMS);
  assert.deepEqual(await driver.all(`SELECT * FROM t WHERE id IN (${ok.map(() => '?').join(',')})`, ok), []);
  await assert.rejects(driver.run('INSERT INTO t (id) VALUES (?)', [undefined as unknown as number]), D1LimitError);
});

test('a batch is one transaction; an empty one is not sent', async () => {
  const d1 = fakeD1();
  const driver = d1Driver(d1);
  await driver.run('CREATE TABLE t (id TEXT PRIMARY KEY)');
  await assert.rejects(driver.batch([{ sql: 'INSERT INTO t (id) VALUES (?)', params: ['a'] }, { sql: 'INSERT INTO t (id) VALUES (?)', params: ['a'] }]));
  assert.deepEqual(await driver.all('SELECT * FROM t'), [], 'the first insert rolled back with the failing one');
  const before = d1.queries;
  await driver.batch([]);
  assert.equal(d1.queries, before);
});

test('counts queries, rows read and rows written', async () => {
  const driver = d1Driver(fakeD1());
  await driver.run('CREATE TABLE t (id INTEGER)');
  await driver.batch([1, 2, 3].map((id) => ({ sql: 'INSERT INTO t (id) VALUES (?)', params: [id] })));
  await driver.all('SELECT * FROM t');
  assert.deepEqual(driver.counters(), { queries: 5, rowsRead: 3, rowsWritten: 3 });
});

test('the catalog migrates over D1, once per isolate: the next call costs nothing', async () => {
  const d1 = fakeD1();
  const driver = d1Driver(d1);
  await ensureMigrated(driver, d1);
  const versions = await driver.all<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version');
  assert.deepEqual(versions.map((v) => v.version), MIGRATIONS.map((m) => m.version));
  const before = d1.queries;
  await ensureMigrated(driver, d1);
  assert.equal(d1.queries, before);
  // A new isolate on a migrated database: one query.
  const other = d1Driver(d1);
  await ensureMigrated(other, {});
  assert.equal(d1.queries, before + 1);
  const catalog = new Catalog(driver, { signingKeys: KEYS });
  const user = await catalog.createUser({ name: 'Ada', email: 'ada@example.com', emailVerified: true });
  assert.equal((await catalog.getUser(user.id))?.name, 'Ada');
});

// #237: `wrangler rollback` to a version from before change numbers, and a deploy of this one again.
test('what an older version edited has a new change number after the next deploy, given once however many isolates start', async () => {
  const d1 = fakeD1();
  const driver = d1Driver(d1);
  await ensureMigrated(driver, d1);
  const catalog = new Catalog(driver, { signingKeys: KEYS });
  const user = await catalog.createUser({ name: 'Ada' });
  const [edited, other] = [await catalog.createArtifact({ type: 'page', title: 'Brief', ownerUser: user.id }), await catalog.createArtifact({ type: 'page', title: 'Notes', ownerUser: user.id })];
  const { last } = await catalog.changeCounter();
  await driver.run('UPDATE artifacts SET updated_at = ? WHERE id = ?', [new Date(Date.now() + 1000).toISOString(), edited.id]);

  await Promise.all([ensureMigrated(d1Driver(d1), {}), ensureMigrated(d1Driver(d1), {})]);
  assert.deepEqual((await catalog.listChanges(user.id, last, 10)).map(({ id }) => id), [edited.id]);
  assert.equal((await catalog.getArtifact(other.id))?.change, other.change);
  // From then on a new isolate is back to its one query.
  const before = d1.queries;
  const { last: given } = await catalog.changeCounter();
  await ensureMigrated(d1Driver(d1), {});
  assert.equal(d1.queries, before + 2, 'the counter above, and the check');
  assert.equal((await catalog.changeCounter()).last, given);
});

test('the check for such edits reads none of the other artifacts', async () => {
  const d1 = fakeD1();
  const driver = d1Driver(d1);
  await ensureMigrated(driver, d1);
  const plan = await driver.all<{ detail: string }>(`EXPLAIN QUERY PLAN SELECT version, ${MISSED_EDITS} AS missed FROM schema_migrations`);
  assert.ok(plan.some(({ detail }) => /\bartifacts USING (COVERING )?INDEX artifacts_uncounted\b/.test(detail)), JSON.stringify(plan));
});

test('a request can open the catalog while an earlier request on the same D1 binding is stuck', async (t) => {
  const db = fakeD1();
  const stalled = d1Driver(db);
  stalled.all = () => new Promise<never>(() => {});
  void ensureMigrated(stalled, db);

  const next = d1Driver(db);
  const reads = t.mock.method(next, 'all');
  const ready = ensureMigrated(next, db);
  assert.equal(reads.mock.callCount(), 1, 'the second request starts its own schema check');
  await ready;
  assert.deepEqual(await migrate(next), []);
  const before = db.queries;
  await ensureMigrated(d1Driver(db), db);
  assert.equal(db.queries, before, 'a completed check is shared');
});

test('two isolates migrating one database at once both succeed, each migration applied once', async () => {
  for (let round = 0; round < 5; round++) {
    const d1 = fakeD1();
    const a = d1Driver(d1);
    const b = d1Driver(d1);
    await Promise.all([ensureMigrated(a, { a: round }), ensureMigrated(b, { b: round })]);
    const rows = await a.all<{ version: number }>('SELECT version FROM schema_migrations');
    assert.equal(rows.length, MIGRATIONS.length);
    assert.deepEqual(await migrate(a), []);
  }
});

test('a failed migration is tried again on the next call', async () => {
  const d1 = fakeD1();
  const driver = d1Driver(d1);
  const key = {};
  const broken = [{ version: 1, name: 'broken', statements: ['CREATE TABLE ('] }];
  await assert.rejects(ensureMigrated(driver, key, broken));
  await ensureMigrated(driver, key);
  assert.equal((await driver.all('SELECT version FROM schema_migrations')).length, MIGRATIONS.length);
});

test('many requests of one isolate migrating a new database at once all succeed', async () => {
  const d1 = fakeD1();
  d1.delayMs = 2;
  const driver = d1Driver(d1);
  await Promise.all(Array.from({ length: 20 }, () => ensureMigrated(driver, d1)));
  assert.equal((await driver.all('SELECT version FROM schema_migrations')).length, MIGRATIONS.length);
});

// On Workers a request whose client left is ended, and a promise it made never settles (workerd throws in whoever awaits it).
for (const [name, ensure] of [['ensureMigrated', ensureMigrated], ['ensureTypeTables', ensureTypeTables]] as const) {
  test(`${name}: a request that ended in the middle does not hold up the next one`, { timeout: 5000 }, async () => {
    const driver = d1Driver(fakeD1());
    await migrate(driver);
    const { all, batch } = driver;
    const never = new Promise<never>(() => {});
    Object.assign(driver, { all: () => never, batch: () => never });
    void ensure(driver);
    Object.assign(driver, { all, batch });
    await ensure(driver);
  });
}
