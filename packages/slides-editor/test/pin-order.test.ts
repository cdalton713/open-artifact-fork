import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide } from '@openartifactsai/slides-core';
import { pushedPlace } from '../src/lib/pin-order.ts';

const slide = (body: string) => compileSlide(`<section id="s">\n${body}\n</section>\n`, { id: 's', lints: false }).slide;

describe('where siblings pinned out of a flow stack', () => {
  const nested = slide('  <p>Above</p>\n  <div style="display:flex"><p>One</p><p>Two</p><p>Three</p></div>\n  <div style="position:absolute;left:0;top:0;width:10px;height:10px"></div>');

  it('puts them right above their container, leaving the dragged one for the top', () => {
    assert.equal(pushedPlace(nested, [[1, 1], [1, 2], [1, 0]], 2), 2);
  });

  it('puts everything on top for an overlay container, or with nothing pushed', () => {
    const overlay = slide('  <p>Above</p>\n  <div style="position:relative"><p>One</p><p>Two</p></div>');
    assert.equal(pushedPlace(overlay, [[1, 1], [1, 0]], 1), null);
    assert.equal(pushedPlace(nested, [[1, 0]], 0), null);
  });

  it('keeps them where they were in the slide’s own flow', () => {
    const flat = slide('  <p>One</p>\n  <p>Two</p>\n  <p>Three</p>\n  <p>Four</p>');
    assert.equal(pushedPlace(flat, [[2], [3], [1]], 2), 1);
    assert.equal(pushedPlace(flat, [[2], [3], [0]], 2), 1);
  });
});
