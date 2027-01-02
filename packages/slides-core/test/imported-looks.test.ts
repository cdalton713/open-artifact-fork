import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide } from '../src/compile.ts';
import { createSourceDeck, patchSourceSlide, readSourceSlide } from '../src/source.ts';
import { serializeSlide } from '../src/serialize.ts';
import { parseRadius } from '../src/css/values.ts';
import type { SlideNode } from '../src/model.ts';

const PLACE = 'position:absolute;left:0;top:0;width:400px;height:200px';

function read(body: string): { node: SlideNode; html: string; said: string[] } {
  const { slide, diagnostics } = compileSlide(`<section id="s">${body}</section>`);
  const html = serializeSlide(slide);
  assert.equal(serializeSlide(compileSlide(html).slide), html, 'writing it back settles');
  return { node: slide.children[0]!, html, said: diagnostics.map((d) => `${d.level}: ${d.message}`) };
}

describe('corner radii', () => {
  const radius = (raw: string, picture?: boolean): string => {
    const parsed = parseRadius(raw, picture);
    assert.ok(parsed.ok, raw);
    return parsed.value;
  };

  it('reads half way round and more as fully round', () => {
    assert.equal(radius('50%'), '2048px');
    assert.equal(radius('100%'), '2048px');
    assert.equal(radius('3000px'), '2048px');
    assert.equal(radius('100% 0 0 0'), '256px 0 0');
    assert.equal(radius('60% 55% 0 0'), '256px 256px 0 0');
  });

  it('reads a smaller share as px', () => {
    assert.equal(radius('20%'), '51px');
    assert.equal(radius('49.9%'), '128px');
    assert.equal(radius('40% 0 0 0'), '102px 0 0');
    assert.equal(radius('0%'), '0');
  });

  it('lets a corner of a picture go past the limit of a box', () => {
    assert.equal(radius('10px 600px 10px 10px'), '10px 256px 10px 10px');
    assert.equal(radius('10px 600px 10px 10px', true), '10px 600px 10px 10px');
    assert.equal(radius('60% 0 0 0', true), '256px 0 0');
    const { html, said } = read(`<img src="/_blob/${'0'.repeat(32)}" alt="a" style="${PLACE};border-radius:10px 600px 10px 10px">`);
    assert.match(html, /border-radius:10px 600px 10px 10px/);
    assert.deepEqual(said, []);
  });
});

describe('the name of an icon', () => {
  it('is kept trimmed, and an empty one is none', () => {
    const { html, said } = read(`<x-icon name="Check" aria-label="  Done  " style="${PLACE}"></x-icon>`);
    assert.match(html, /<x-icon name="Check" aria-label="Done" style=/);
    assert.deepEqual(said, []);
    assert.doesNotMatch(read(`<x-icon name="Check" aria-label="  " style="${PLACE}"></x-icon>`).html, /aria-label/);
  });
});

describe('the root of a drawing', () => {
  it('writes its link, its timing and its build once each', () => {
    const { html, said } = read(`<svg data-build-in="fade" data-href="https://a.b" data-keep-ratio viewBox="0 0 10 10" aria-label="x" style="${PLACE}"><path d="M0 0h9"/></svg>`);
    for (const written of ['data-build-in="fade"', 'data-href="https://a.b"', 'data-keep-ratio']) assert.equal(html.split(written).length, 2, written);
    assert.deepEqual(said, []);
    assert.equal(read(`<svg data-timing="none" viewBox="0 0 10 10" aria-label="x" style="${PLACE}"><path d="M0 0h9"/></svg>`).html.split('data-timing="none"').length, 2);
  });
});

describe('the gap of a list laid out as a column', () => {
  const list = (style: string, items = '<li>a</li><li>b</li>', attrs = ''): ReturnType<typeof read> => read(`<ul${attrs} style="${PLACE};${style}">${items}</ul>`);

  it('is kept as written', () => {
    const { html, said } = list('display:flex;flex-direction:column;gap:20px');
    assert.match(html, /display:flex;flex-direction:column;gap:20px/);
    assert.deepEqual(said, []);
    assert.match(list('display:flex;flex-direction:column;gap:20px 40px').html, /;gap:20px["; ]/);
    assert.match(list('display:flex;flex-direction:column;gap:256px').html, /;gap:256px/);
  });

  it('gives way to margins its items set themselves', () => {
    const { html, said } = list('display:flex;flex-direction:column;gap:20px', '<li style="margin-bottom:8px">a</li><li style="margin-bottom:8px">b</li>');
    assert.match(html, /<li style="margin:0 0 8px">/);
    assert.doesNotMatch(html, /gap:/);
    assert.equal(said.length, 1);
  });

  it('is quiet about a column without a gap, and reports any other layout', () => {
    assert.deepEqual(list('display:flex;flex-direction:column').said, []);
    assert.equal(list('display:flex;gap:20px').said.length, 2);
    assert.equal(list('display:flex;flex-direction:column;gap:257px').said.length, 3);
  });

  it('stays in the style sheet when the words of a slide written with classes change', () => {
    const deck = createSourceDeck('.points{display:flex;flex-direction:column;gap:24px}');
    const source = '<section id="s">\n<ul class="points">\n  <li>a</li>\n  <li>b</li>\n</ul>\n</section>';
    const { slide, diagnostics } = readSourceSlide(source, deck, { id: 's', lints: false });
    const node = slide.children[0]!;
    assert.ok(node.kind === 'list');
    assert.equal(node.style.gap, '24px');
    assert.deepEqual(diagnostics, []);
    const edited = { ...slide, children: [{ ...node, items: [node.items[0]!, { runs: [{ text: 'c' }] }] }] };
    assert.equal(patchSourceSlide(source, slide, edited, deck, { id: 's' }), source.replace('<li>b</li>', '<li>c</li>'));
  });
});

it('says nothing about the notes other tools leave on an element', () => {
  assert.deepEqual(read(`<ul data-was-table="x" style="${PLACE}"><li>a</li></ul>`).said, []);
  assert.deepEqual(read(`<p data-s-ink="x" style="${PLACE}">a</p>`).said, []);
});
