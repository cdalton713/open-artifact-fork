/**
 * The store's hash cache and a file saved twice within one tick of a file system's clock (NTFS's, ext4's): the same
 * size and time twice. The time is put a minute ahead of the clock here, so it is not settled however slow the run is.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ArtifactStore } from '../src/store.ts';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

test('a file saved twice from outside within one tick: its hash is the one now, and a write based on the first is a conflict', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'open-artifacts-store-hashes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'project'), { recursive: true });
  const store = new ArtifactStore(dir);
  const file = join(dir, 'project', 'a.json');
  const tick = new Date(Date.now() + 60_000);
  await writeFile(file, '1');
  await utimes(file, tick, tick);
  assert.equal((await store.hashOf('project/a.json'))?.sha256, sha('1'));
  assert.equal((await store.list())['project/a.json']?.sha256, sha('1'));
  await writeFile(file, '2');
  await utimes(file, tick, tick);
  assert.equal((await store.list())['project/a.json']?.sha256, sha('2'));
  // A page that read the first save writes over the second: refused, the file changed since.
  await assert.rejects(store.publish({ 'project/a.json': { content: '3', ifMatch: sha('1') } }), (error: { status?: number }) => error.status === 409);
  assert.deepEqual(await store.publish({ 'project/a.json': { content: '3', ifMatch: sha('2') } }), { 'project/a.json': sha('3') });
});
