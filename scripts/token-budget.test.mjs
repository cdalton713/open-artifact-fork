/**
 * The texts an agent gets keep within their limits (`token-budget.mjs`), and the script says when one does not.
 *
 * Run: node --test scripts/token-budget.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { LIMITS, measure, overLimit, table } from './token-budget.mjs';

const rows = await measure();

test('every text is measured against its limit, and none is over', () => {
  assert.deepEqual(overLimit(rows).map(({ name, size, limit }) => `${name}: ${size} of ${limit}`), []);
  const limits = new Set(rows.map(({ limit }) => limit));
  for (const [name, limit] of Object.entries(LIMITS)) assert.ok(limits.has(limit), name);
  for (const { name, size } of rows) assert.ok(size > 100, `${name}: ${size}`);
});

test('a plugin with tools makes its first artifact with half of what the full skill takes', () => {
  const [plugin, full] = rows.filter(({ limit }) => limit === undefined);
  assert.ok(plugin.size <= LIMITS.entrySkill + LIMITS.steps + LIMITS.typeSkill, String(plugin.size));
  assert.ok(plugin.size < full.size * 0.6, `${plugin.size} of ${full.size}`);
});

test('a text over its limit is marked, and one at it is not', () => {
  const made = [{ group: 'G', name: 'at', size: 10, limit: 10 }, { group: 'G', name: 'past', size: 11, limit: 10 }];
  assert.deepEqual(overLimit(made).map(({ name }) => name), ['past']);
  assert.match(table(made), /^ {2}past .*OVER$/m);
  assert.doesNotMatch(table(made), /^ {2}at .*OVER$/m);
});

test('the command prints the table', () => {
  const run = spawnSync(process.execPath, [join(import.meta.dirname, 'token-budget.mjs')], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trimEnd(), table(rows));
});
