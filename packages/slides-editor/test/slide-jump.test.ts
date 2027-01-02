import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide } from '@openartifactsai/slides-core';
import { jumpName, jumpTarget, objectLinkAt } from '../src/lib/slide-jump.ts';

const slideOf = (html: string) => compileSlide(html, { id: 'a', lints: false }).slide;

describe('jumpTarget', () => {
  const order = ['intro', 'charts', 'end'];

  it('finds the slide a link names, and the ones around the current slide', () => {
    assert.equal(jumpTarget('#charts', order, 'intro'), 'charts');
    assert.equal(jumpTarget('next', order, 'intro'), 'charts');
    assert.equal(jumpTarget('previous', order, 'end'), 'charts');
    assert.equal(jumpTarget('first', order, 'end'), 'intro');
    assert.equal(jumpTarget('last', order, 'intro'), 'end');
  });

  it('is null past either end, for a slide that is gone and for an address', () => {
    assert.equal(jumpTarget('next', order, 'end'), null);
    assert.equal(jumpTarget('previous', order, 'intro'), null);
    assert.equal(jumpTarget('#gone', order, 'intro'), null);
    assert.equal(jumpTarget('https://example.com/#charts', order, 'intro'), null);
    assert.equal(jumpTarget('last', [], null), null);
  });
});

describe('jumpName', () => {
  it('says where the slide is and its title, and that the show skips it', () => {
    const titled = slideOf('<section id="a"><h1>Charts</h1></section>');
    const plain = slideOf('<section id="a"></section>');
    assert.equal(jumpName(titled, 0, 9), 'Slide 1 of 9: Charts');
    assert.equal(jumpName(plain, 2, 9), 'Slide 3 of 9');
    assert.equal(jumpName({ ...titled, hidden: true }, 3, 9), 'Slide 4 (skipped): Charts');
    assert.equal(jumpName({ ...plain, hidden: true }, 3, 9), 'Slide 4 (skipped)');
  });
});

describe('objectLinkAt', () => {
  it('takes the closest linked object around a point, and none outside one', () => {
    const slide = slideOf(`<section id="a">
      <div data-href="#charts" style="position:absolute;left:0;top:0;width:400px;height:200px"><p>In the box</p><p data-href="next">Own link</p></div>
      <p style="position:absolute;left:0;top:300px;width:400px">Plain</p>
    </section>`);
    assert.deepEqual(objectLinkAt(slide, [0]), { path: [0], href: '#charts' });
    assert.deepEqual(objectLinkAt(slide, [0, 0]), { path: [0], href: '#charts' });
    assert.deepEqual(objectLinkAt(slide, [0, 1]), { path: [0, 1], href: 'next' });
    assert.equal(objectLinkAt(slide, [1]), null);
  });
});
