// Fork only (FORK.md): a D1 catalog that has the fork's old folders (migration 1001) takes upstream's folders.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MIGRATIONS, migrate } from '@openartifactsai/host';
import { d1Driver, ensureMigrated } from '../src/d1.ts';
import { fakeD1 } from './d1-fake.ts';

/** The fork's retired migration 1001, as it ran on the live catalog. */
const FORK_1001 = {
  version: 1001,
  name: 'fork-library-folders',
  statements: [
    'CREATE TABLE folders (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_by TEXT NOT NULL, created_at TEXT NOT NULL)',
    'ALTER TABLE artifacts ADD COLUMN folder_id TEXT',
    'CREATE INDEX artifacts_folder ON artifacts (folder_id)',
  ],
};

/** A catalog as the fork left it: upstream's migrations before 14, then 1001. */
async function forkCatalog() {
  const d1 = fakeD1();
  const driver = d1Driver(d1);
  await migrate(driver, [...MIGRATIONS.filter((m) => m.version < 14), FORK_1001]);
  return { d1, driver };
}

const versions = async (driver: ReturnType<typeof d1Driver>) =>
  (await driver.all<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version')).map((row) => Number(row.version));
const columns = async (driver: ReturnType<typeof d1Driver>, table: string) =>
  (await driver.all<{ name: string }>(`PRAGMA table_info(${table})`)).map((row) => row.name);

test('a catalog with the fork folders (1001) drops them and runs upstream migration 14 and later', async () => {
  const { d1, driver } = await forkCatalog();
  assert.ok((await versions(driver)).includes(1001));

  await ensureMigrated(driver, d1);

  assert.deepEqual(await versions(driver), MIGRATIONS.map((m) => m.version));
  assert.ok((await columns(driver, 'folders')).includes('owner_user'), "upstream's folders table");
  assert.equal((await columns(driver, 'artifacts')).filter((name) => name === 'folder_id').length, 1);
  assert.deepEqual(await migrate(driver), [], 'a second run does nothing');
});

test('a catalog without the fork folders is not touched by the bridge', async () => {
  const d1 = fakeD1();
  const driver = d1Driver(d1);
  await migrate(driver);
  const before = await versions(driver);
  assert.deepEqual(await migrate(driver), []);
  assert.deepEqual(await versions(driver), before);
});
