import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type SlideNode } from '@openartifactsai/slides-core';
import { placePasted } from '../src/lib/paste-place.ts';

const read = (html: string): SlideNode => compileSlide(`<section id="a">${html}</section>`, { faces: new Set(), lints: false }).slide.children[0]!;
const box = (style: Record<string, string | undefined>): (string | undefined)[] => [style.left, style.top, style.width, style.height];

describe('placing a pasted object', () => {
  it('keeps the size a group taken out of a layout was drawn at, and so its layers', () => {
    const group = read(
      '<div style="position:relative"><img src="/_blob/0123456789abcdef0123456789abcdef" style="width:100%;height:100%"><div style="position:absolute;right:20px;top:60px;width:50px;height:50px;background:#c00"></div></div>',
    );
    const placed = placePasted(group, { w: 400, h: 300 }, false);
    assert.deepEqual(box(placed.style), ['760px', '390px', '400px', '300px']);
    assert.ok(placed.kind === 'box' && group.kind === 'box');
    assert.deepEqual(placed.children, group.children);
  });
  it('gives words the width they had and leaves the height to them', () => {
    assert.deepEqual(box(placePasted(read('<p>Hi</p>'), { w: 420.4, h: 60 }, false).style), ['749.8px', '510px', '421px', undefined]);
  });
  it('falls back to its own size, then to 800 by 200', () => {
    assert.deepEqual(box(placePasted(read('<p>Hi</p>'), null, false).style), ['560px', '440px', '800px', '200px']);
    assert.deepEqual(box(placePasted(read('<div style="width:300px;height:100px;background:#c00"></div>'), null, true).style), ['810px', '490px', '300px', '100px']);
  });
  it('steps aside on the slide it came from and keeps its place on another', () => {
    const pinned = read('<div style="position:absolute;left:100px;top:0;width:300px;height:100px;background:#c00"></div>');
    assert.deepEqual(box(placePasted(pinned, null, true).style), ['124px', '24px', '300px', '100px']);
    assert.equal(placePasted(pinned, { w: 1, h: 1 }, false), pinned);
  });
  it('does not size words that size themselves when it steps aside', () => {
    const words = read('<p style="position:absolute;left:100px;top:80px">Hi</p>');
    assert.deepEqual(box(placePasted(words, { w: 200, h: 40 }, true).style), ['124px', '104px', undefined, undefined]);
  });
});
