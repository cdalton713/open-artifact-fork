import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createTypeServer, type TypeServer } from '../src/index.ts';

describe('type server byte ranges for project media', () => {
  let dir: string;
  let root: string;
  let server: TypeServer;
  let page: string;
  const payload = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ');

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-range-'));
    const assets = join(dir, 'assets');
    await mkdir(join(assets, 'editors', 'slides'), { recursive: true });
    await writeFile(join(assets, 'editors', 'slides', 'index.html'), '<!doctype html><title>Slides</title>');
    await mkdir(join(assets, 'shell'), { recursive: true });
    await writeFile(join(assets, 'shell/index.html'), '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    await writeFile(join(assets, 'support.js'), '/* runtime */');
    root = join(dir, 'Deck');
    await mkdir(join(root, 'project', 'sound'), { recursive: true });
    await writeFile(join(root, 'project', 'sound', 'theme.mp3'), payload);
    server = createTypeServer({ assetsDir: assets, secret: 'range-secret', idleMs: 0, downloadsDir: join(dir, 'downloads') });
    await server.listen();
    page = (await server.open({ root, type: 'slides', title: 'Deck' })).url;
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('advertises Accept-Ranges and serves full audio without a Range header', async () => {
    const res = await fetch(new URL('project/sound/theme.mp3', page));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('accept-ranges'), 'bytes');
    assert.equal(res.headers.get('content-type'), 'audio/mpeg');
    const body = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(body, payload);
  });

  it('serves 206 Partial Content for explicit, open-ended, and suffix byte ranges', async () => {
    const first = await fetch(new URL('project/sound/theme.mp3', page), { headers: { range: 'bytes=0-9' } });
    assert.equal(first.status, 206);
    assert.equal(first.headers.get('content-range'), `bytes 0-9/${payload.length}`);
    assert.equal(await first.text(), '0123456789');

    const tail = await fetch(new URL('project/sound/theme.mp3', page), { headers: { range: 'bytes=52-' } });
    assert.equal(tail.status, 206);
    assert.equal(tail.headers.get('content-range'), `bytes 52-${payload.length - 1}/${payload.length}`);
    assert.equal(await tail.text(), 'QRSTUVWXYZ');

    const suffix = await fetch(new URL('project/sound/theme.mp3', page), { headers: { range: 'bytes=-5' } });
    assert.equal(suffix.status, 206);
    assert.equal(suffix.headers.get('content-range'), `bytes ${payload.length - 5}-${payload.length - 1}/${payload.length}`);
    assert.equal(await suffix.text(), 'VWXYZ');
  });

  it('returns 416 when a byte range is out of bounds', async () => {
    const res = await fetch(new URL('project/sound/theme.mp3', page), { headers: { range: 'bytes=500-600' } });
    assert.equal(res.status, 416);
    assert.equal(res.headers.get('content-range'), `bytes */${payload.length}`);
  });
});
