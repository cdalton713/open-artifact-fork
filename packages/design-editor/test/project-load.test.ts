import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ArtifactError, type FileListing } from '@openartifactsai/runtime';
import { openDesign, projectListing, withAccessRetry } from '../src/lib/project-load.ts';

const board = 'project/Card.dc.html';
const index = 'project/canvas.json';
const file = { size: 4, sha256: '1'.repeat(64) };
const host = (files: FileListing) => ({
  list: async () => files,
  title: async () => 'Cards',
  readText: async (path: string) => path === index ? '{}' : 'Card',
});

it('requires an index unless opening a single view explicitly allows a missing one', async () => {
  const source = host({ [board]: file, 'assets/Other.dc.html': file });
  await assert.rejects(openDesign(source), { code: 'no_index' });
  const project = await openDesign(source, { allowMissingIndex: true });
  assert.equal(project.files[index], null);
  assert.deepEqual(project.items, { 'Card.dc.html': { text: 'Card', hash: file.sha256 } });
  assert.equal((await openDesign(host({ [index]: file }))).files[index]?.text, '{}');
});

it('a partial or malformed listing cannot stand for deleted files', async () => {
  for (const files of [[], null, { [index]: { ...file, size: -3 } }, { [index]: { ...file, size: NaN } }, { narrowed: true }, { [board]: null }, { [board]: { sha256: 34 } }, { [board]: { ...file, sha256: '12' } }]) {
    await assert.rejects(projectListing({ list: async () => files }), { code: 'invalid_listing' });
  }
});

it('waits through an access change and permits a policy based on the failure', async () => {
  const waits: number[] = [];
  const wait = async (ms: number) => { waits.push(ms); };
  let attempts = 0;
  const value = await withAccessRetry(async () => {
    if (++attempts < 3) throw new ArtifactError('not_writer', 'HTTP 403');
    return 'ok';
  }, { delays: [100, 300], wait });
  assert.equal(value, 'ok');
  assert.deepEqual(waits, [100, 300]);
  attempts = 0;
  const again = await withAccessRetry(async () => {
    if (++attempts < 3) throw new ArtifactError('unavailable', 'HTTP 502');
    return true;
  }, { wait, delays: (n, e) => e instanceof Error && e.message === 'HTTP 502' ? [0, 100][n] : undefined });
  assert.ok(again);
  assert.deepEqual(waits, [100, 300, 0, 100]);
  await assert.rejects(withAccessRetry(async () => { throw Error('bad'); }, { wait }), /bad/);
  assert.equal(waits.length, 4);
});

it('limits the whole listing request to 30 seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reading = projectListing({ list: () => new Promise(() => {}) });
  t.mock.timers.tick(30_000);
  await assert.rejects(reading, { name: 'TimeoutError' });
});
