import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, readSourceSlide, serializeSlide, withSvgPictures, type SvgNode } from '../src/index.ts';

const UPLOAD = '/_blob/0123456789abcdef0123456789abcdef';

const read = (body: string) => compileSlide(`<section id="s">${body}</section>`, { id: 's', lints: false });
const errors = (result: ReturnType<typeof read>) => result.diagnostics.filter((d) => d.level === 'error').map((d) => d.message);

function rewritten(body: string): string {
  const first = serializeSlide(read(body).slide);
  const again = compileSlide(first, { id: 's', lints: false });
  assert.deepEqual(errors(again), []);
  assert.equal(serializeSlide(again.slide), first);
  return first;
}

describe('pictures inside a drawing', () => {
  for (const src of [UPLOAD, 'project/ds/acme/images/logo.png']) {
    it(`keeps an <image> that draws ${src}`, () => {
      const body = `<svg viewBox="0 0 10 10" style="width:100px;height:100px"><image href="${src}" width="10" height="10"/></svg>`;
      const result = read(body);
      assert.deepEqual(errors(result), []);
      assert.deepEqual(result.assets, [src]);
      assert.match(rewritten(body), new RegExp(`<image href="${src}" width="10" height="10"/>`));
    });
  }

  it('refuses any other address, and a deck picture on another element', () => {
    for (const inner of [
      '<image href="https://example.com/a.png"/>',
      '<image href="//example.com/a.png"/>',
      '<image href="data:image/svg+xml,&lt;svg/>"/>',
      '<image href="/_blob/../secret"/>',
      '<image href="project/ds/acme/../../deck.json"/>',
      `<image href="${UPLOAD}" xlink:href="https://example.com/a.png"/>`,
      `<use href="${UPLOAD}"/>`,
      `<a href="${UPLOAD}"/>`,
    ]) {
      const result = read(`<svg>${inner}</svg>`);
      assert.equal(result.held, true, inner);
      assert.equal((result.slide.children[0] as SvgNode).markup, '', inner);
    }
  });

  it('gives each picture its page address and leaves the rest as written', () => {
    const markup = `<svg><use href="#a"/><image x='1' href='${UPLOAD}' width="2"/><image xlink:href="project/ds/acme/a.png"/></svg>`;
    assert.equal(
      withSvgPictures(markup, (src) => `/at?x="1"&f=${src}`),
      `<svg><use href="#a"/><image x='1' href="/at?x=&quot;1&quot;&amp;f=${UPLOAD}" width="2"/><image xlink:href="/at?x=&quot;1&quot;&amp;f=project/ds/acme/a.png"/></svg>`,
    );
    assert.equal(withSvgPictures('<svg><rect/></svg>', () => 'x'), '<svg><rect/></svg>');
  });
});

describe('a self-closing drawing', () => {
  const body = '<svg viewBox="0 0 10 10" width="100" height="100"/>';

  it('reads as an empty drawing', () => {
    const result = read(body);
    assert.equal(result.held, false);
    assert.deepEqual(errors(result), []);
    assert.match(rewritten(body), /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 10 10" width="100" height="100"><\/svg>/);
  });

  it('reads the same in a slide with a stylesheet', () => {
    const result = readSourceSlide(`<section id="s">${body}</section>`, createSourceDeck(''), { id: 's', lints: false });
    assert.equal(result.held, false);
    assert.equal((result.slide.children[0] as SvgNode).kind, 'svg');
  });
});
