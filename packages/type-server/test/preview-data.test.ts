import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { DbHost } from '../src/db-host.ts';
import { previewData } from '../src/preview-data.ts';
import { ArtifactStore } from '../src/store.ts';

async function dashboard(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'oa-preview-data-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const host = new DbHost({ root, viewerName: 'Ana', emit: () => undefined });
  const store = new ArtifactStore(root);
  async function file(text: string, format = 'csv') {
    const blob = await store.putBlob(Buffer.from(text), format === 'json' ? 'application/json' : 'text/csv');
    return { kind: 'file', format, url: `/_blob/${blob.id}` };
  }
  return { root, host, db: host.db, file, preview: () => previewData(host, store) };
}

test('Data previews project local files into labeled metrics, retaining zero, gaps and negative values', async (t) => {
  const { db, file, preview } = await dashboard(t);
  const source = await file('\ufeffregion;count;ratio\n"West; coast";0;-1.2\nEast;;2e2\nNorth;4;N/A\n');
  db.set('datasets/a', { title: 'Sales', source });
  db.set('datasets/b', { title: 'Duplicate', source });
  db.set('datasets/c', { source: await file('month\tsignups\nJuly\t41\n', 'tsv') });
  db.set('datasets/d', { source: await file(JSON.stringify({
    columns: ['region', 'target'], results: [{ manager: 'Ana', region: 'North', target: { value: 900 } }],
  }), 'json') });
  assert.deepEqual(await preview(), [
    { name: 'Sales', labels: ['West; coast', 'East', 'North'], total: 3,
      series: [{ name: 'count', values: [0, null, 4] }, { name: 'ratio', values: [-1.2, 200, null] }] },
    { name: 'c', labels: ['July'], total: 1, series: [{ name: 'signups', values: [41] }] },
    { name: 'd', labels: ['North'], total: 1, series: [{ name: 'target', values: [900] }] },
  ]);
});

test('Data previews use only shared saved documents, ordered by document ID', async (t) => {
  const { db, preview } = await dashboard(t);
  db.set('datasets/a', { source: { kind: 'store', path: 'data/goals' } });
  db.set('datasets/b', { source: { kind: 'store', path: 'data/team/week' } });
  db.set('data/goals', { amount: 17 });
  db.set('data/team/week/b', { day: 'Tuesday', value: 3 });
  db.set('data/team/week/a', { day: 'Monday', value: 2 });
  db.set('data/unlisted', { amount: 999 });
  assert.deepEqual(await preview(), [
    { name: 'a', labels: ['goals'], total: 1, series: [{ name: 'amount', values: [17] }] },
    { name: 'b', labels: ['Monday', 'Tuesday'], total: 2, series: [{ name: 'value', values: [2, 3] }] },
  ]);
});

test('Data previews never read private rows, live answers, drafts, queries, opted-out or external files', async (t) => {
  const { db, host, file, preview } = await dashboard(t);
  const source = await file('name,amount\nSecret,123');
  db.set('datasets/optedOut', { source, snapshot: false });
  db.set('drafts/abc/datasets/draft', { source });
  db.set('files/index.html', { content: '<script>throw new Error()</script>' });
  for (const [i, path] of ['data/users/me/items', 'data/users/ana/items', 'data/live', 'data/live/answers',
    'data/USERS/ana/items', 'data/../users/ana/items'].entries()) {
    db.set(`datasets/store${i}`, { source: { kind: 'store', path } });
  }
  db.set('data/users/ana/items', { secret: 99 });
  db.set('data/live/answers/count', { secret: 12 });
  db.set('datasets/external', { source: { ...source, url: 'https://example.org/private.csv' } });
  db.set('datasets/browser', { source: { ...source, url: 'blob:local' } });
  db.set('datasets/query', { source: { kind: 'query', tool: 'external', url: source.url } });
  db.set('datasets/call', { source: { kind: 'call', tool: 'external' } });
  const reads = t.mock.method(host, 'get');
  assert.deepEqual(await preview(), []);
  assert.ok(reads.mock.calls.length > 0);
  for (const call of reads.mock.calls) assert.match(call.arguments[0], /^datasets\//);
});

test('A link from a shared collection into a private folder cannot expose its rows', async (t) => {
  const { root, db, preview } = await dashboard(t);
  db.set('datasets/a', { source: { kind: 'store', path: 'data/team/items' } });
  db.set('data/users/ana/notes/items/row', { secret: 29 });
  await symlink(join(root, 'db/data/users/ana/notes'), join(root, 'db/data/team'), 'junction');
  assert.deepEqual(await preview(), []);
});

test('Data preview bounds dataset, series and row counts while preserving the total before truncation', async (t) => {
  const { db, file, preview } = await dashboard(t);
  for (let i = 0; i < 7; i++) {
    const rows = Array.from({ length: 55 + i }, (_, j) => ({ a: j, b: 0, c: 0, d: 0, e: 0, f: 0, g: 0 }));
    db.set(`datasets/d${i}`, { source: await file(JSON.stringify(rows), 'json') });
  }
  const charts = await preview();
  assert.equal(charts.length, 6);
  for (const [i, item] of charts.entries()) {
    assert.equal(item.total, 55 + i);
    assert.equal(item.labels.length, 50);
    assert.equal(item.labels[49], '50');
    assert.equal(item.series.length, 6);
    assert.ok(item.series.every(({ values }) => values.length === 50));
    assert.equal(item.series[0].values[49], 49);
  }
});

test('Broken, oversized and non-numeric datasets leave later charts usable', async (t) => {
  const { db, file, preview } = await dashboard(t);
  assert.deepEqual(await preview(), []);
  db.set('datasets/a', { source: await file('not json', 'json') });
  db.set('datasets/b', { source: await file('name,count\nA,39\n' + ' '.repeat(256 * 1024)) });
  db.set('datasets/c', { source: { kind: 'file', url: '/_blob/' + 'f'.repeat(32), format: 'csv' } });
  db.set('datasets/d', { source: await file('name,detail\nA,unknown\n') });
  db.set('datasets/e', { source: await file('name,count\nA,3\n') });
  assert.deepEqual(await preview(), [{ name: 'e', labels: ['A'], total: 1, series: [{ name: 'count', values: [3] }] }]);
});
