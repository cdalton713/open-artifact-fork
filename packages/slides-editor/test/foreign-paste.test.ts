import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BoxNode, ImageNode, TextNode } from '@openartifactsai/slides-core';
import { cleanForeign, holdsUploadedClip } from '../src/lib/foreign-paste.ts';

const long = 'data:image/png;base64,'.padEnd(71_681, 'A');
const clip: ImageNode = {
  kind: 'image',
  style: { width: '400px' },
  alt: 'Launch',
  src: '/_blob/poster',
  crop: { zoom: 2, x: 50, y: 50 },
  video: { src: '/_blob/clip', sound: true, startOnClick: true, loop: false, still: 'clip' },
};
const box = (children: BoxNode['children']): BoxNode => ({ kind: 'box', style: {}, children });

describe('objects from another deck', () => {
  it('lose an uploaded clip with everything set for it', () => {
    const { video: _video, ...picture } = clip;
    assert.deepEqual(cleanForeign(clip), picture);
    assert.deepEqual(cleanForeign(box([clip])), box([picture]));
    assert.equal(holdsUploadedClip([box([box([clip])])]), true);
  });
  it('keep a clip played from its site', () => {
    const linked: ImageNode = { kind: 'image', style: {}, video: { link: { provider: 'youtube', id: 'dQw4w9WgXcQ' } } };
    assert.deepEqual(cleanForeign(linked), linked);
    assert.equal(holdsUploadedClip([linked]), false);
  });
  it('lose a picture too long to carry, with its crop', () => {
    assert.deepEqual(cleanForeign({ ...clip, src: long }), { kind: 'image', style: { width: '400px' }, alt: 'Launch' });
  });
  it('lose a long picture painted in their letters and keep a short one', () => {
    const lettered = (src: string): TextNode => ({
      kind: 'text',
      tag: 'p',
      runs: [{ text: 'Hi', marks: {} }],
      style: { color: '#123456', background: `url("${src}") center / cover`, 'background-clip': 'text', '-webkit-text-fill-color': 'transparent' },
    });
    assert.deepEqual(cleanForeign(box([lettered(long)])), box([{ ...lettered(long), style: { color: '#123456' } }]));
    const short = lettered('data:image/png;base64,AAAA');
    assert.equal(cleanForeign(short), short);
  });
});
