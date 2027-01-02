/**
 * What another host builds on: `createArtifactFiles` by its package path (`@openartifactsai/host/files`, the Cloudflare
 * room's import), and the Node rooms closing an idle artifact by default.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createArtifactFiles } from '@openartifactsai/host/files';
import { linkWriteRefusal } from '../src/node/files.ts';
import { ROOM_IDLE_CLOSE_MS } from '../src/node/rooms.ts';

test('`@openartifactsai/host/files` reads and writes an artifact folder by archive path', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-artifacts-files-export-'));
  try {
    const root = join(dir, 'art_a');
    await mkdir(join(root, 'db', 'elements'), { recursive: true });
    await writeFile(join(root, '.artifact.json'), JSON.stringify({ id: 'art_a', type: 'whiteboard', title: 'Retro' }));
    await writeFile(join(root, 'db', 'elements', 'n1.json'), '{"type":"note"}');
    const files = createArtifactFiles((id) => join(dir, id));
    const manifest = await files.manifest('art_a');
    assert.ok(manifest['db/elements/n1.json'], `listed: ${Object.keys(manifest).join(', ')}`);
    const text = '{"type":"note","text":"Hi"}';
    const [written] = await files.write('art_a', [{ path: 'db/elements/n2.json', content: Buffer.from(text).toString('base64'), if_match: null }], 'test');
    assert.ok(written && !('conflict' in written) && typeof written.etag === 'string', JSON.stringify(written));
    assert.equal(new TextDecoder().decode((await files.read('art_a', 'db/elements/n2.json'))?.bytes), text);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a file saved twice within one tick: the manifest has its etag now, and a push based on the first save is a conflict', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'open-artifacts-files-tick-'));
  const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
  try {
    const root = join(dir, 'art_t');
    await mkdir(root, { recursive: true });
    await writeFile(join(root, '.artifact.json'), JSON.stringify({ id: 'art_t', type: 'page', title: 'Tick' }));
    // Two saves within one tick of a file system's clock (NTFS's, ext4's) leave the same size and time behind them. The
    // time is put a minute ahead of the clock here, so it is not settled however slow this run is.
    const file = join(root, 'a.txt');
    const tick = new Date(Date.now() + 60_000);
    await writeFile(file, 'one');
    await utimes(file, tick, tick);
    const files = createArtifactFiles((id) => join(dir, id));
    const first = (await files.manifest('art_t'))['a.txt']?.etag;
    assert.equal(first, sha('one'));
    await writeFile(file, 'two');
    await utimes(file, tick, tick);
    assert.equal((await files.manifest('art_t'))['a.txt']?.etag, sha('two'));
    const [pushed] = await files.write('art_t', [{ path: 'a.txt', content: Buffer.from('six').toString('base64'), if_match: first! }], 'test');
    assert.deepEqual(pushed, { path: 'a.txt', conflict: true, etag: sha('two') });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the Node rooms close an idle artifact by default', () => {
  assert.ok(ROOM_IDLE_CLOSE_MS >= 60_000);
});

// A Link push carries every file in the working copy, and one refused path fails the whole batch: names that
// Artifact.publish refuses (quotes, control characters) must still sync, or the artifact stops syncing altogether.
test('a Link push writes a file whose name has quotes, with the rest of its batch', { skip: process.platform === 'win32' ? 'a Windows file name cannot hold a double quote' : false }, async () => {
  assert.equal(linkWriteRefusal('notes/say "hi".txt'), null);
  const dir = await mkdtemp(join(tmpdir(), 'open-artifacts-files-quoted-'));
  try {
    const root = join(dir, 'art_q');
    await mkdir(root, { recursive: true });
    await writeFile(join(root, '.artifact.json'), JSON.stringify({ id: 'art_q', type: 'page', title: 'Quoted' }));
    await mkdir(join(root, '"project'));
    await writeFile(join(root, '"project', 'screen.dc.html"'), 'stray');
    const files = createArtifactFiles((id) => join(dir, id));
    const b64 = (text: string): string => Buffer.from(text).toString('base64');
    const stray = (await files.read('art_q', '"project/screen.dc.html"'))?.etag ?? null;
    assert.ok(stray);
    const results = await files.write(
      'art_q',
      [
        { path: 'index.html', content: b64('<h1>Hi</h1>'), if_match: null },
        { path: 'notes/say "hi".txt', content: b64('hi'), if_match: null },
        { path: '"project/screen.dc.html"', content: null, if_match: stray },
      ],
      'test',
    );
    assert.deepEqual(
      results.map((r) => ({ path: r.path, conflict: 'conflict' in r })),
      ['index.html', 'notes/say "hi".txt', '"project/screen.dc.html"'].map((path) => ({ path, conflict: false })),
    );
    assert.equal(new TextDecoder().decode((await files.read('art_q', 'index.html'))?.bytes), '<h1>Hi</h1>');
    assert.equal(await files.read('art_q', '"project/screen.dc.html"'), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
