import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileSlide, countEffects, countElements, effectCost, type SlideNode } from '../src/index.ts';

function nodes(html: string): SlideNode[] {
  const result = compileSlide(`<section id="s">${html}</section>`, { id: 's', lints: false });
  assert.deepEqual(result.diagnostics.filter((d) => d.level === 'error'), []);
  return result.slide.children;
}

describe('what elements use up', () => {
  it('charges one for a look with an effect and one for each further shadow layer', () => {
    assert.equal(effectCost({ color: '#111111', opacity: '0.5' }), 0);
    assert.equal(effectCost({ 'box-shadow': '0 1px 2px rgba(0,0,0,.2)' }), 1);
    assert.equal(effectCost({ 'box-shadow': '0 1px 2px rgba(0,0,0,.2), 0 4px 8px #000000, 0 0 1px #ffffff' }), 3);
    assert.equal(effectCost({ 'text-shadow': '0 1px 2px #000000, 0 2px 4px #000000', filter: 'blur(2px)' }), 2);
    assert.equal(effectCost({ 'box-shadow': '0 1px 2px #000000, 0 2px 4px #000000', 'text-shadow': '0 1px 2px #000000, 0 2px 4px #000000' }), 3);
    assert.equal(effectCost({ 'mix-blend-mode': 'multiply' }), 1);
    assert.equal(effectCost({ 'backdrop-filter': 'blur(4px)' }), 1);
  });

  it('counts the shadows given to words, neighbors with the same shadow once', () => {
    const [plain, shadowed] = [
      nodes('<p>one two</p>'),
      nodes('<p>one <span data-words style="text-shadow:0 1px 2px #000000">two <b>three</b></span> four <span data-words style="text-shadow:0 1px 2px #000000">five</span></p>'),
    ];
    assert.equal(countEffects(plain), 0);
    assert.equal(countEffects(shadowed), 2);
  });

  it('counts inside boxes', () => {
    const inside = nodes('<div style="box-shadow:0 1px 2px #000000;background:#ffffff"><p style="text-shadow:0 1px 2px #000000">a</p><div><p>b</p></div></div>');
    assert.equal(countEffects(inside), 2);
    assert.equal(countElements(inside), 4);
  });

  it('counts a shape with words and a text box as one element each', () => {
    assert.equal(countElements(nodes('<x-shape kind="rect" style="position:absolute;left:0;top:0;width:200px;height:100px;background:#ff0000"><p>In it</p></x-shape><p>a</p>')), 2);
    assert.equal(countElements([]), 0);
  });
});
