import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ImageNode } from '@openartifactsai/slides-core';
import { clipRefusalWords, isClipKind, isVideoMedia, patchyPhotoFormat, playableQuickTimeHeader, replaceMediaWords } from '../src/lib/media-words.ts';

const picture = (extra: Partial<ImageNode>): ImageNode => ({ kind: 'image', style: {}, ...extra });
const SOUND = { src: 'project/sound/intro.mp3' };

describe('media words', () => {
  it('takes clips and hosted videos for video, not sounds', () => {
    assert.equal(isVideoMedia(picture({ video: { src: '/_blob/v' } })), true);
    assert.equal(isVideoMedia(picture({ video: { link: { provider: 'youtube', id: 'abc' } } })), true);
    assert.equal(isVideoMedia(picture({ video: SOUND })), false);
    assert.equal(isVideoMedia(picture({ src: '/_blob/p' })), false);
  });

  it('names the way to choose another file by what is there', () => {
    const notShown = '<img src="photo.tiff">';
    assert.equal(replaceMediaWords(picture({ src: '/_blob/p' })), 'Replace image');
    assert.equal(replaceMediaWords(picture({})), 'Replace image');
    assert.equal(replaceMediaWords(picture({ notShown })), 'Replace with an image');
    assert.equal(replaceMediaWords(picture({ src: '/_blob/p', notShown })), 'Replace image');
    assert.equal(replaceMediaWords(picture({ video: SOUND, notShown })), 'Replace image');
    assert.equal(replaceMediaWords(picture({ video: { src: '/_blob/v' } })), 'Replace video');
  });

  it('words a refused clip for adding and for replacing', () => {
    assert.equal(clipRefusalWords('too_large', false, 32), 'Videos over 32 MB can’t be added. Trim or compress this one first.');
    assert.equal(clipRefusalWords('too_large', true, 32), 'Videos over 32 MB can’t be used. Trim or compress this one first.');
    assert.equal(clipRefusalWords('unavailable', true, 32), 'Uploads aren’t available in this view, so the video can’t be replaced.');
  });

  it('tells a playable QuickTime movie from an older one by its first box', () => {
    const head = (atom: string): Uint8Array => new Uint8Array([0, 0, 0, 20, ...[...atom].map((c) => c.charCodeAt(0)), 0, 0, 0, 0]);
    assert.equal(playableQuickTimeHeader(head('ftyp')), true);
    assert.equal(playableQuickTimeHeader(head('moov')), false);
    assert.equal(playableQuickTimeHeader(new Uint8Array(4)), false);
  });

  it('names HEIC and TIFF photos by type or name, and takes clips by kind', () => {
    assert.equal(patchyPhotoFormat({ type: 'image/heic', name: 'a' }), 'HEIC');
    assert.equal(patchyPhotoFormat({ type: '', name: 'scan.TIF' }), 'TIFF');
    assert.equal(patchyPhotoFormat({ type: 'image/png', name: 'a.png' }), undefined);
    assert.equal(isClipKind({ type: 'video/webm', name: 'a.webm' }), true);
    assert.equal(isClipKind({ type: 'video/x-msvideo', name: 'a.avi' }), false);
    assert.equal(isClipKind({ type: '', name: 'clip.mov' }), true);
  });
});
