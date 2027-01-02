import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileSlide, createSourceDeck, patchSourceSlide, readSourceSlide, serializeSlide } from '../src/index.ts';
import { formatPartMark, parsePartMark } from '../src/diagram/part-mark.ts';
import type { BoxNode, SlideNode } from '../src/model.ts';

const slideOf = (inside: string): string =>
  `<section id="s"><div data-group data-diagram="row" style="position:absolute;left:0;top:0;width:900px;height:300px">${inside}</div></section>`;
const partsOf = (html: string): SlideNode[] => (compileSlide(html, { id: 's', lints: false }).slide.children[0] as BoxNode).children;

describe('the step an element of a diagram belongs to', () => {
  it('is read and written the same', () => {
    for (const mark of ['1', '1.2', '12.3.1', '2@', '2+', '2*', '1~', '~1.2']) assert.equal(formatPartMark(parsePartMark(mark)!), mark);
    assert.deepEqual(parsePartMark(' 2.1@ '), { step: [1, 0], role: 'art' });
  });

  it('is nothing for a mark that names none', () => {
    for (const mark of [undefined, '', '0', '1.0', '*', '~', '~1~', '1.', 'a', '1 2', '1.1.1.1.1.1.1']) assert.equal(parsePartMark(mark), null, String(mark));
  });

  it('is kept by every kind of element through a save', () => {
    const html = slideOf(
      '<x-shape data-item="1" kind="rect" style="position:absolute;left:0;top:0;width:200px;height:100px;background:#246">One</x-shape>' +
        '<p data-item="1.1" style="position:absolute;left:0;top:120px;width:200px">Under</p>' +
        '<svg data-item="2@" aria-label="Dot" viewBox="0 0 10 10" style="position:absolute;left:300px;top:0;width:50px;height:50px"><circle r="4"/></svg>' +
        '<x-connector data-item="1~" x1="0" y1="0" x2="9" y2="9" style="position:absolute;left:0;top:0;width:100%;height:100%"></x-connector>',
    );
    const read = (source: string): Array<string | undefined> => partsOf(source).map((part) => part.diagramPart);
    assert.deepEqual(read(html), ['1', '1.1', '2@', '1~']);
    assert.deepEqual(read(serializeSlide(compileSlide(html, { id: 's', lints: false }).slide)), ['1', '1.1', '2@', '1~']);
    assert.doesNotMatch((partsOf(html)[2] as Extract<SlideNode, { kind: 'svg' }>).markup, /data-item/);
  });

  it('is dropped with a warning when it makes no sense', () => {
    const { slide, diagnostics } = compileSlide(slideOf('<p data-item="first" style="position:absolute;left:0;top:0;width:200px">One</p>'), { id: 's', lints: false });
    assert.equal((slide.children[0] as BoxNode).children[0]!.diagramPart, undefined);
    assert.match(diagnostics.map((d) => d.message).join('\n'), /data-item="first"/);
  });

  it('is written into the source file', () => {
    const deck = createSourceDeck('');
    const html = slideOf('<div class="card" style="position:absolute;left:0;top:0;width:200px;height:100px"><p>One</p></div>');
    const { slide } = readSourceSlide(html, deck, { id: 's', index: 0 });
    const box = slide.children[0] as BoxNode;
    const next = { ...slide, children: [{ ...box, children: box.children.map((child) => ({ ...child, diagramPart: '1' })) }] };
    assert.match(patchSourceSlide(html, slide, next, deck, { id: 's', index: 0 }) ?? '', /class="card"[^>]*data-item="1"|data-item="1"[^>]*class="card"/);
  });
});

describe('the lines of a shape label', () => {
  it('keep their looks, spaces and starter words through a save', () => {
    const html = slideOf(
      '<x-shape data-item="1+" kind="rect" style="position:absolute;left:0;top:0;width:200px;height:100px">' +
        '<p data-space="0 12" data-lines=" | type:disc;inside:true;shift:24">One<br>Under</p></x-shape>' +
        '<x-shape data-item="2" kind="rect" style="position:absolute;left:300px;top:0;width:200px;height:100px"><p data-starter="Text">Text</p></x-shape>',
    );
    const labels = (source: string): unknown[] => partsOf(source).map((part) => {
      const label = part.kind === 'shape' && part.label?.kind === 'text' ? part.label : undefined;
      return [label?.lineSpaces, label?.lineLooks, label?.starter];
    });
    const first = labels(html);
    assert.deepEqual(first[1], [undefined, undefined, 'Text']);
    assert.ok((first[0] as unknown[])[1]);
    assert.deepEqual(labels(serializeSlide(compileSlide(html, { id: 's', lints: false }).slide)), first);
  });
});
