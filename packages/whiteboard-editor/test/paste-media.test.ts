import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ImageElement, StickerElement } from '@openartifactsai/whiteboard-core';
import { inspectUploads, recoverableImage } from '../src/lib/paste-media.ts';

const poster = '/_blob/' + 'c'.repeat(32);
const video = '_blob/' + 'd'.repeat(32);
const print: ImageElement = { type: 'image', id: 'print', src: poster, x: 0, y: 10, w: 600, h: 400, alt: 'Elevation' };
const clip = { ...print, id: 'clip', video };
const flag: StickerElement = { type: 'sticker', id: 'flag', glyph: '\u{1f33b}', x: 5, y: 30, w: 24, h: 24 };

describe('pasting uploads', () => {
  it('tries a shared path first, then a path relative to the board', async () => {
    const log: string[] = [];
    const batch = await inspectUploads([print], async url => {
      log.push(url);
      return new Response(null, { status: log.length === 1 ? 404 : 204 });
    });
    assert.deepEqual(log, [poster, poster.slice(1)]);
    assert.deepEqual(batch.kept, [print]);
    assert.equal(batch.retry.length + batch.left.length, 0);
  });

  it('reports both an absent video and a picture that can still load later', async () => {
    const log: string[] = [];
    const batch = await inspectUploads([print, clip, flag], async url => {
      log.push(url);
      if (url.startsWith('/')) throw new Error('offline');
      return new Response(null, { status: url === video ? 404 : 503 });
    });
    assert.deepEqual(log.sort(), [poster, poster.slice(1), '/' + video, video].sort());
    assert.deepEqual(batch.kept, [print, flag]);
    assert.deepEqual(batch.retry, [print]);
    assert.deepEqual(batch.left, [clip]);
    assert.equal(recoverableImage(batch, []), undefined);
  });

  it('uses an image file for one missing picture, even with a sticker but never for video', async () => {
    const missing = async () => new Response(null, { status: 404 });
    const batch = await inspectUploads([print, flag], missing);
    assert.deepEqual(batch.left, [print]);
    assert.equal(recoverableImage(batch, [])?.alt, 'Elevation');
    assert.equal(recoverableImage(await inspectUploads([clip], missing), []), undefined);
    const offline = await inspectUploads([print], async () => { throw new Error(); });
    assert.equal(recoverableImage(offline, [print]), undefined);
    assert.equal(recoverableImage(offline, []), print);
  });
});
