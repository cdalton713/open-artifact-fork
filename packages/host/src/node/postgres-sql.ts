/**
 * The catalog's SQL as Postgres takes it.
 *
 * The core writes one SQL (`core/catalog/driver.ts`), run as it is by SQLite and D1. {@link postgresSql} rewrites the few
 * things Postgres spells differently, so no query is kept twice:
 *
 * - `?` placeholders become `$1`, `$2`, …
 * - `INTEGER` becomes `BIGINT`: SQLite's holds 64 bits, Postgres's 32.
 * - `json_each(?)` (a JSON array as rows of `value`) becomes `jsonb_array_elements_text`; `json_object(…)` becomes
 *   `json_build_object(…)::text`; {@link RANDOM_HEX} (32 random hex digits) is made from `gen_random_uuid()`.
 * - Text sorts and compares by its bytes, as in SQLite: a `TEXT` column is made `COLLATE "C"` whatever the database's own
 *   collation. The catalog compares times and pages through ids as text, and finds an audit prefix by a range.
 * - {@link ROWID_TABLES} get a `rowid` column that counts up, for the two lists that keep the order rows were written in.
 *
 * Text in quotes is left alone. A statement that needs more than this belongs in the common subset instead.
 *
 * {@link fromPostgres} and {@link toPostgres} do the same for the values that come out and go in.
 */

import type { SqlValue } from '../core/types.ts';

/** Tables whose rows are read back in the order they were written (`ORDER BY … rowid`), which SQLite keeps by itself. */
const ROWID_TABLES: ReadonlySet<string> = new Set(['audit', 'request_states']);

/** What the core writes for 32 random hex digits, one value per row. */
const RANDOM_HEX = 'lower(hex(randomblob(16)))';

const BYTES = 'COLLATE "C"';

/** The index just past the parenthesis that closes the one at `open`; quoted text is skipped. */
function closing(sql: string, open: number): number {
  let depth = 0;
  for (let i = open; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'") {
      i = sql.indexOf("'", i + 1);
      if (i < 0) break;
    } else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i + 1;
  }
  throw new Error(`Unbalanced parentheses in SQL: ${sql.slice(0, 120)}`);
}

/** `json_object(…)` → `json_build_object(…)::text`, its arguments untouched. */
function jsonObjects(sql: string): string {
  const name = 'json_object(';
  let out = '';
  let from = 0;
  for (let at = sql.indexOf(name); at >= 0; at = sql.indexOf(name, from)) {
    const end = closing(sql, at + name.length - 1);
    out += `${sql.slice(from, at)}json_build_object(${sql.slice(at + name.length, end)}::text`;
    from = end;
  }
  return out + sql.slice(from);
}

/** Outside quotes: numbers the `?` placeholders, and widens `INTEGER`. */
function numbered(sql: string): string {
  let n = 0;
  return sql.replace(/'[^']*'|"[^"]*"|\?|\bINTEGER\b/g, (token) => (token === '?' ? `$${++n}` : token === 'INTEGER' ? 'BIGINT' : token));
}

/** A `CREATE TABLE`/`ALTER TABLE` statement's columns. */
function columns(sql: string): string {
  const typed = sql.replace(/\bTEXT\b/g, `TEXT ${BYTES}`);
  const table = /^\s*CREATE TABLE (?:IF NOT EXISTS )?(\w+)/i.exec(sql)?.[1];
  if (!table || !ROWID_TABLES.has(table)) return typed;
  const end = typed.lastIndexOf(')');
  return `${typed.slice(0, end).trimEnd()}, rowid BIGINT GENERATED ALWAYS AS IDENTITY${typed.slice(end)}`;
}

/** A statement of the core's SQL, for Postgres. */
export function postgresSql(sql: string): string {
  if (/^\s*(CREATE|ALTER) TABLE\b/i.test(sql)) return numbered(columns(sql));
  const lists = sql
    .replaceAll('json_each(?)', `(SELECT v ${BYTES} AS value FROM jsonb_array_elements_text(CAST(? AS JSONB)) AS e(v)) AS json_each`)
    .replaceAll(RANDOM_HEX, "replace(gen_random_uuid()::text, '-', '')")
    .replaceAll('CAST(? AS TEXT)', `CAST(? AS TEXT) ${BYTES}`);
  return numbered(jsonObjects(lists));
}

/** Whether a statement only reads. `INSERT … RETURNING` read through `get` writes. */
export function readsOnly(sql: string): boolean {
  return /^\s*(SELECT|WITH)\b/i.test(sql) && !/\b(INSERT|UPDATE|DELETE)\b/i.test(sql.replace(/'[^']*'/g, ''));
}

/** Type ids of Postgres (`pg_type.oid`): int8, int2, int4, oid, float4, float8, numeric. */
export const NUMBER_TYPES: readonly number[] = [20, 21, 23, 26, 700, 701, 1700];
export const BOOLEAN_TYPE = 16;
export const BYTES_TYPE = 17;

/** A value as the seam gives it, from Postgres's text: numbers (counts too) as numbers, true as 1, the rest as text. */
export function fromPostgres(type: number, text: string): string | number {
  if (type === BOOLEAN_TYPE) return text === 't' ? 1 : 0;
  return NUMBER_TYPES.includes(type) ? Number(text) : text;
}

/** Parameters as Postgres takes them. Its text holds no NUL character, which SQLite keeps: left out, in what is written and in what is looked for. */
export function toPostgres(params: readonly SqlValue[] | undefined): SqlValue[] {
  return (params ?? []).map((value) => (typeof value === 'string' && value.includes('\0') ? value.replaceAll('\0', '') : value));
}
