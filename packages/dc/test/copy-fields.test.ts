import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFields } from '../src/runtime/copy-fields.ts';

test('a copied layer can carry plain row data without references into the running page', () => {
  const rows = [{ a: 1, tap() {} }, { b: 2 }];
  const data = copyFields({ rows, title: 'May', secret: 'no', bad: [Infinity], big: [new Date()] }, ['rows', 'title', 'bad', 'big']);
  rows[1]!.b = 8;
  assert.deepEqual({ ...data }, { rows: [{ a: 1, tap: {} }, { b: 2 }], title: 'May' });
});

test('copy budgets apply per array and across fields, and omit unsafe or expensive values', () => {
  const fields = Object.fromEntries(Array.from({ length: 230 }, (_, i) => ['field' + i, i]));
  assert.equal(Object.keys(copyFields(fields, Object.keys(fields))).length, 200);
  const values = { first: ['x'.repeat(60000)], second: ['y'.repeat(60000)], nodes: Array(20000).fill(1), constructor: 1, label: 'x'.repeat(4001) };
  assert.deepEqual(Object.keys(copyFields(values, Object.keys(values))), ['first']);
  let clock = 0;
  assert.deepEqual(copyFields({ a: 1 }, ['a'], () => clock += 1500), {});
});
