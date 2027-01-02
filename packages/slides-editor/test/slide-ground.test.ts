import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, parseGradient, patchSourceSlide, readSourceSlide, serializeSlide, type Gradient, type Slide } from '@openartifactsai/slides-core';
import { flatGround, groundOf, sameGround, withGroundColor, withGroundGradient } from '../src/lib/slide-ground.ts';
import { cardFace, followBackground, toneOn } from '../src/lib/card-face.ts';

const slide = (style: string, body = '<h1>Plan</h1>'): Slide => compileSlide(`<section id="s" style="${style}">${body}</section>`, { id: 's', lints: false }).slide;
const written = (edited: Slide): Slide => compileSlide(serializeSlide(edited), { id: 's', lints: false }).slide;
const gradient = (css: string): Gradient => {
  const parsed = parseGradient(css);
  assert.ok(parsed.ok);
  return parsed.value;
};
const WARM = 'linear-gradient(90deg, #d97757, #141413)';
const COOL = 'linear-gradient(45deg, #2563eb, #141413)';
const SEA = `/_blob/${'a'.repeat(32)}`;
const layer = (more = '', attributes = '') => `<div ${attributes} style="position:absolute;inset:0;background:${WARM};${more}"></div><h1>Plan</h1>`;

describe('the background of a slide', () => {
  it('is the section’s color or gradient, the gradient laid over it, or the picture that covers it', () => {
    assert.deepEqual(groundOf(slide('background:#eeebe2')), { color: '#eeebe2' });
    assert.deepEqual(groundOf(slide(`background:${WARM}`))?.gradient, gradient(WARM));
    assert.deepEqual(groundOf(slide('background:#eeebe2', layer()))?.gradient, gradient(WARM));
    const pictured = slide(`background:${WARM}`, `<img src="${SEA}" alt="Sea" style="position:absolute;left:0;top:0;width:1920px;height:1080px"><h1>Plan</h1>`);
    assert.deepEqual(groundOf(pictured), { image: { url: SEA, size: 'cover' } });
    assert.equal(groundOf(slide('')), null);
  });

  it('is not a box with a look, a name or a content of its own, one that leaves an edge free, or one over something', () => {
    const color = { color: '#eeebe2' };
    const bodies = [
      layer('opacity:0.5'),
      layer('', 'id="wash"'),
      layer('', 'data-locked'),
      layer().replace('inset:0', 'left:0;top:0;width:1920px;height:900px'),
      `<div style="position:absolute;inset:0;background:${WARM}"><p>Plan</p></div>`,
      `<h1>Plan</h1>${layer()}`,
    ];
    for (const body of bodies) assert.deepEqual(groundOf(slide('background:#eeebe2', body)), color, body);
  });

  it('becomes a plain color on the section, and the gradient laid over it goes', () => {
    for (const before of [slide(`background:${WARM}`), slide('background:#eeebe2', layer()), slide('background:#eeebe2')]) {
      const plain = written(withGroundColor(before, '#112233'));
      assert.equal(plain.style.background, '#112233');
      assert.deepEqual(plain.children.map((node) => node.kind), ['text']);
    }
    assert.equal(withGroundColor(slide('background:#eeebe2', layer()), null).style.background, undefined);
  });

  it('keeps a changed gradient where it was, with the color under it', () => {
    const own = written(withGroundGradient(slide(`background:${WARM}, #eeebe2`), gradient(COOL)));
    assert.equal(own.style.background, `${COOL}, #eeebe2`);
    const laid = written(withGroundGradient(slide('background:#eeebe2', layer()), gradient(COOL)));
    assert.equal(laid.style.background, '#eeebe2');
    assert.equal(laid.children[0]!.style.background, COOL);
    assert.equal(withGroundGradient(slide('background:#eeebe2'), gradient(COOL)).style.background, COOL);
  });

  it('takes the color under the layer along while it is the first of the gradient', () => {
    const matched = slide('background:#d97757', layer());
    assert.equal(withGroundGradient(matched, gradient(COOL)).style.background, '#2563eb');
    assert.equal(withGroundGradient(matched, gradient('linear-gradient(90deg, #2563eb80, #141413)')).style.background, '#d97757');
  });

  it('leaves the first color of the gradient, or the one seen through it', () => {
    assert.equal(flatGround(slide(`background:${WARM}`)), '#d97757');
    assert.equal(flatGround(slide('background:#eeebe2', layer())), '#d97757');
    assert.equal(flatGround(slide('background:#eeebe2', layer().replace('#d97757', '#d9775780'))), '#eeebe2');
    assert.equal(flatGround(slide('background:#112233')), '#112233');
  });

  it('is one for several slides only when it looks the same on each, wherever it is written', () => {
    assert.equal(sameGround([slide(`background:${WARM}`), slide('background:#eeebe2', layer())]), true);
    assert.equal(sameGround([slide('background:#eeebe2'), slide('background:#eeebe2', layer())]), false);
    assert.equal(sameGround([slide('background:#eeebe2'), slide('background:#112233')]), false);
  });

  it('takes the link cards still in the other tone along', () => {
    const card = (tone: 'light' | 'dark') => cardFace('https://example.com/a', 'row', tone);
    const light = { ...slide('background:#ffffff', layer()), children: [...slide('', layer()).children, card(toneOn('#ffffff'))] };
    const dark = withGroundColor(light, '#112233');
    assert.deepEqual(followBackground(light, dark).children.at(-1), card(toneOn('#112233')));
  });

  it('is written into the markup of a slide styled by the deck’s sheet', () => {
    const deck = createSourceDeck(`.page{background:#eeebe2} .wash{position:absolute;inset:0;background:${WARM}}`);
    const file = '<section class="page"><div class="wash"></div><h1>Plan</h1></section>';
    const options = { id: 's', index: 0, lints: false };
    const read = (html: string): Slide => readSourceSlide(html, deck, options).slide;
    const save = (next: Slide): string => patchSourceSlide(file, read(file), next, deck, options) ?? assert.fail('not written into the markup');
    assert.deepEqual(groundOf(read(file))?.gradient, gradient(WARM));
    const plain = save(withGroundColor(read(file), '#112233'));
    assert.doesNotMatch(plain, /wash/);
    assert.deepEqual(groundOf(read(plain)), { color: '#112233' });
    const graded = save(withGroundGradient(read(file), gradient(COOL)));
    assert.match(graded, /class="wash"/);
    assert.deepEqual(groundOf(read(graded))?.gradient, gradient(COOL));
  });
});
