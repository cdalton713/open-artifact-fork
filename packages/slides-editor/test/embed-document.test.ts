import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EmbedNode } from '@openartifactsai/slides-core';
import { keepsCodeFrame } from '../src/components/present/leaving.ts';
import { EMBED_CSP, embedDocument } from '../src/render/embed-still.ts';

describe('embedded pages', () => {
  it('tell the page to hold still for someone who asks for less motion', () => {
    const live = embedDocument('<p>x</p>', { live: true });
    assert.match(live, /@layer\{@media \(prefers-reduced-motion:reduce\)\{\*,::before,::after\{animation-timing-function:step-start!important;animation-iteration-count:1!important\}\}\}/);
    assert.match(live, /data-reduced-motion/);
    assert.ok(live.indexOf('data-reduced-motion') < live.indexOf('<body>'));
  });

  it('are photographed as they are written', () => {
    const page = embedDocument('<p>x</p>');
    assert.ok(page.includes(EMBED_CSP));
    assert.doesNotMatch(page, /reduced-motion/);
  });
});

describe('a code frame on a slide that leaves', () => {
  const frame = (width: number, height: number): EmbedNode => ({ kind: 'embed', html: '', scene: true, style: { width: `${width}px`, height: `${height}px` } });

  it('keeps its picture when it fills the slide, or when the slide stays whole and had finished', () => {
    const each = (node: EmbedNode) => [true, false].flatMap((magic) => [true, false].map((finished) => keepsCodeFrame(node, { magic, finished })));
    assert.deepEqual(each(frame(1920, 1080)), [true, true, true, true]);
    assert.deepEqual(each(frame(1919, 1080)), [false, false, true, false]);
  });
});
