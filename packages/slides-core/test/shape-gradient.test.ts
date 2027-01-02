import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, plainFill, serializeSlide } from '../src/index.ts';

const GRADIENT = 'linear-gradient(90deg, #f00, #00f)';
const read = (markup: string) => compileSlide(`<section id="s">${markup}</section>`, { id: 's' });
const shape = (style: string, kind = 'rect', rest = '') => {
  const { slide, diagnostics } = read(`<x-shape kind="${kind}"${rest} style="${style}"></x-shape>`);
  return { node: slide!.children[0]!, diagnostics, written: serializeSlide(slide!) };
};

describe('a gradient on a shape', () => {
  it('is read and written back on every shape that has an inside', () => {
    for (const kind of ['rect', 'rounded', 'ellipse', 'diamond', 'arrow-right']) {
      const { node, diagnostics, written } = shape(`width:100px;height:80px;background:${GRADIENT}`, kind);
      assert.deepEqual(diagnostics, [], kind);
      assert.equal(node.style.background, GRADIENT, kind);
      assert.match(written, new RegExp(`style="width:100px;height:80px;background:${GRADIENT.replace(/[()]/g, '\\$&')}"`), kind);
    }
  });

  it('keeps the color under it, and a radial one', () => {
    assert.equal(shape(`width:9px;height:9px;background:${GRADIENT}, #0f0`).node.style.background, `${GRADIENT}, #0f0`);
    assert.equal(shape('width:9px;height:9px;background:radial-gradient(circle at 20% 30%, #f00 10%, #00f)').node.style.background, 'radial-gradient(circle at 20% 30%, #f00 10%, #00f)');
  });

  it('becomes a color on a line, when it repeats, and on an icon', () => {
    const line = shape(`width:100px;height:4px;background:${GRADIENT}`, 'line');
    assert.equal(line.node.style.background, '#f00');
    assert.equal(line.diagnostics.length, 1);
    const repeated = shape('width:9px;height:9px;background:repeating-linear-gradient(90deg,#f00 0px,#00f 20px)');
    assert.equal(repeated.node.style.background, '#f00');
    assert.match(repeated.diagnostics[0]!.message, /does not repeat/);
    const icon = read(`<x-icon name="Star" style="width:48px;height:48px;background:${GRADIENT}"></x-icon>`);
    assert.equal(icon.slide!.children[0]!.style.background, undefined);
    assert.match(icon.diagnostics[0]!.message, /icon takes a color/);
  });

  it('is written with the 240px a rectangle in the flow is drawn at', () => {
    assert.match(shape(`background:${GRADIENT}`).written, /style="width:240px;height:240px;background/);
    assert.match(shape(`width:100px;background:${GRADIENT}`).written, /style="width:100px;height:240px;background/);
    assert.match(shape(`height:100px;background:${GRADIENT}`).written, /style="width:240px;height:100px;background/);
    for (const { written } of [
      shape(`position:absolute;left:0;top:0;background:${GRADIENT}`),
      shape(`background:${GRADIENT}`, 'ellipse'),
      shape(`background:${GRADIENT}`, 'rect', ' outline="M50 0 L100 100 L0 100 Z"'),
      shape('background:#f00'),
    ]) assert.doesNotMatch(written, /240px/);
    assert.doesNotMatch(serializeSlide(read(`<div style="background:${GRADIENT}"><p>Hi</p></div>`).slide!), /240px/);
  });

  it('sets the ink of its words by the middle stop', () => {
    assert.equal(plainFill('linear-gradient(#111, #222, #333)'), '#222');
    assert.equal(plainFill('linear-gradient(#111, #222)'), '#222');
    assert.equal(plainFill('linear-gradient(#111, #222 20% 40%, #333)'), '#222');
    assert.equal(plainFill('#abc'), '#abc');
    assert.equal(plainFill(undefined), undefined);
  });
});
