/** The core's SQL and values as Postgres takes them (`postgres-sql.ts`), and the settings that choose it (`database-env.ts`). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError } from '../src/core/config.ts';
import { describeDatabase, parseDatabaseEnv } from '../src/node/database-env.ts';
import { fromPostgres, postgresSql, readsOnly, toPostgres } from '../src/node/postgres-sql.ts';

test('placeholders are numbered in order, and quoted text is left alone', () => {
  assert.equal(postgresSql("SELECT a FROM t WHERE b = ? AND c = 'why?' AND \"d?\" = ?"), "SELECT a FROM t WHERE b = $1 AND c = 'why?' AND \"d?\" = $2");
});

test('tables: text by its bytes, integers of 64 bits, and a rowid where the order of writing is read back', () => {
  assert.equal(postgresSql('CREATE TABLE t (id TEXT PRIMARY KEY, n INTEGER NOT NULL)'), 'CREATE TABLE t (id TEXT COLLATE "C" PRIMARY KEY, n BIGINT NOT NULL)');
  assert.equal(postgresSql('ALTER TABLE t ADD COLUMN note TEXT'), 'ALTER TABLE t ADD COLUMN note TEXT COLLATE "C"');
  assert.match(postgresSql('CREATE TABLE audit (\n  at TEXT NOT NULL,\n  detail TEXT\n)'), /detail TEXT COLLATE "C", rowid BIGINT GENERATED ALWAYS AS IDENTITY\)$/);
});

test('JSON lists, JSON rows and random ids', () => {
  assert.equal(
    postgresSql('SELECT id FROM t WHERE id IN (SELECT value FROM json_each(?)) AND n = ?'),
    'SELECT id FROM t WHERE id IN (SELECT value FROM (SELECT v COLLATE "C" AS value FROM jsonb_array_elements_text(CAST($1 AS JSONB)) AS e(v)) AS json_each) AND n = $2',
  );
  assert.equal(postgresSql("SELECT json_object('id', id, 'n', (SELECT COUNT(*) FROM u WHERE x = ')')) AS j FROM t"), "SELECT json_build_object('id', id, 'n', (SELECT COUNT(*) FROM u WHERE x = ')'))::text AS j FROM t");
  assert.equal(postgresSql("SELECT 'msg_' || lower(hex(randomblob(16)))"), "SELECT 'msg_' || replace(gen_random_uuid()::text, '-', '')");
});

test('only a statement that writes nothing may be read over another connection', () => {
  assert.equal(readsOnly('SELECT 1'), true);
  assert.equal(readsOnly("\n  WITH a AS (SELECT 1) SELECT * FROM a WHERE x = 'DELETE me'"), true);
  assert.equal(readsOnly('INSERT INTO t (a) VALUES (?) RETURNING a'), false);
  assert.equal(readsOnly('WITH gone AS (DELETE FROM t RETURNING id) SELECT id FROM gone'), false);
});

test('values: numbers and counts as numbers, true as 1, no NUL in text', () => {
  assert.equal(fromPostgres(20, '42'), 42);
  assert.equal(fromPostgres(16, 't'), 1);
  assert.equal(fromPostgres(16, 'f'), 0);
  assert.equal(fromPostgres(25, '42'), '42');
  assert.deepEqual(toPostgres(['a\0b', 1, null]), ['ab', 1, null]);
  assert.deepEqual(toPostgres(undefined), []);
});

test('OA_DATABASE_URL: unset is SQLite; TLS is checked except on a private name', () => {
  assert.equal(parseDatabaseEnv({}), null);
  const cloud = parseDatabaseEnv({ OA_DATABASE_URL: 'postgres://oa:p%40ss@db.example.com/site' })!;
  assert.deepEqual(cloud, { host: 'db.example.com', port: 5432, database: 'site', user: 'oa', password: 'p@ss', tls: { rejectUnauthorized: true }, azure: false });
  assert.equal(describeDatabase(cloud), 'postgres://db.example.com:5432/site', 'what is logged has no password');
  assert.equal(parseDatabaseEnv({ OA_DATABASE_URL: 'postgres://oa@localhost:6000/site' })!.tls, false);
  assert.deepEqual(parseDatabaseEnv({ OA_DATABASE_URL: 'postgres://oa@localhost/site?sslmode=require' })!.tls, { rejectUnauthorized: true });
  assert.deepEqual(parseDatabaseEnv({ OA_DATABASE_URL: 'postgres://oa@db.example.com/site?sslmode=no-verify' })!.tls, { rejectUnauthorized: false });
  assert.equal(parseDatabaseEnv({ OA_DATABASE_URL: 'postgres://oa@db.example.com/site?sslmode=disable' })!.tls, false);
});

test('OA_DATABASE_URL: what is refused, never with the password in the message', () => {
  const refused = (env: Record<string, string>, why: RegExp): void =>
    assert.throws(
      () => parseDatabaseEnv(env),
      (error: unknown) => error instanceof ConfigError && why.test(error.message) && !error.message.includes('hunter2'),
      JSON.stringify(env),
    );
  refused({ OA_DATABASE_URL: 'mysql://oa:hunter2@h/site' }, /postgres:\/\//);
  refused({ OA_DATABASE_URL: 'postgres://oa:hunter2@h' }, /names no database/);
  refused({ OA_DATABASE_URL: 'postgres://oa:hunter2%zz@h/site' }, /%25/);
  refused({ OA_DATABASE_URL: 'postgres://h/site' }, /names no user/);
  refused({ OA_DATABASE_URL: 'postgres://oa:hunter2@h/site?sslmode=prefer' }, /sslmode=prefer/);
  refused({ OA_DATABASE_AUTH: 'azure' }, /needs OA_DATABASE_URL/);
  refused({ OA_DATABASE_AUTH: 'kerberos', OA_DATABASE_URL: 'postgres://oa@h/site' }, /password or azure/);
  // A managed identity's token goes only over a checked connection.
  refused({ OA_DATABASE_AUTH: 'azure', OA_DATABASE_URL: 'postgres://oa:hunter2@db.example.com/site' }, /take the password out/);
  refused({ OA_DATABASE_AUTH: 'azure', OA_DATABASE_URL: 'postgres://oa@db.example.com/site?sslmode=no-verify' }, /verify-full/);
  assert.equal(parseDatabaseEnv({ OA_DATABASE_AUTH: 'azure', OA_DATABASE_URL: 'postgres://oa@db.example.com/site' })!.azure, true);
});
