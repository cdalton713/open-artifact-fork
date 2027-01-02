import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ADVISED_LIMITS, checkSlidesProject, compileSlide, createSourceDeck, FILE_LIMITS, markupBytes, readSourceSlide, serializeSlide, slideTooLarge } from '../src/index.ts';

const read = (body: string) => compileSlide(`<section id="s">${body}</section>`, { id: 's', lints: false });
const levels = (body: string) => read(body).diagnostics.map((found) => found.level);
const png = (length: number): string => `data:image/png;base64,${'A'.repeat(length)}`;

describe('what one slide may hold', () => {
  const marks = (count: number): string => `<p>${'<b>a</b> '.repeat(count)}</p>`;
  const boxes = (count: number): string => '<p style="position:absolute;left:0px;top:0px;width:10px">a</p>'.repeat(count);
  const nested = (depth: number): string => '<div>'.repeat(depth) + '<p>a</p>' + '</div>'.repeat(depth);
  const drawing = (bytes: number): string => `<svg viewBox="0 0 1 1"><path d="${'M0 0'.repeat(bytes / 4)}"/></svg>`;
  const embed = (bytes: number): string => `<x-embed style="position:absolute;left:0px;top:0px;width:10px;height:10px">${'a'.repeat(bytes)}</x-embed>`;
  for (const [what, body, kept, over, most] of [
    ['characters', (n: number) => `<p>${'a'.repeat(n)}</p>`, 20000, 20001, 245761],
    ['inline marks', marks, 100, 101, 2001],
    ['elements', boxes, 200, 201, 5001],
    ['nesting', nested, 16, 17, 61],
    ['a drawing', drawing, 511000, 513000, 717000],
    ['an embed', embed, 16384, 16385, 1048577],
  ] as const) {
    it(`reads ${what} past what a slide should keep to, and says so`, () => {
      assert.deepEqual(levels(body(kept)), []);
      assert.deepEqual(levels(body(over)), ['warning']);
      assert.equal(read(body(over)).held, false);
      assert.ok(read(body(most)).diagnostics.some((found) => found.overLimit));
    });
  }

  it('reads a group of 30 objects without a word, and names a div with over 200 of them', () => {
    const group = (count: number): string => `<div data-group style="position:absolute;left:0px;top:0px;width:900px;height:90px">${boxes(count)}</div>`;
    assert.deepEqual(levels(group(30)), []);
    const { slide, diagnostics } = read(group(201));
    assert.ok(diagnostics.every((found) => found.level === 'warning'));
    assert.ok(diagnostics.some((found) => found.message.includes('more than 200 positioned children in one div (201)')));
    assert.equal(serializeSlide(slide).match(/<p /g)?.length, 201);
  });

  it('reads a long text whole in a slide with a stylesheet', () => {
    const result = readSourceSlide(`<section id="s"><p class="a">${'a'.repeat(30000)}</p></section>`, createSourceDeck('.a{color:#111}'), { id: 's', lints: false });
    assert.equal(result.held, false);
    assert.match(serializeSlide(result.slide), /a{30000}/);
  });

  it('keeps all 300 objects of a slide in a deck without a format', () => {
    const slide = `<section id="s">${boxes(300)}</section>`;
    const problems = checkSlidesProject(new Map([['deck.json', '{"v":1,"order":["s"]}'], ['slides/s.html', slide]]), { lints: false });
    assert.equal(problems.some((found) => found.level === 'error'), false);
    assert.equal(serializeSlide(read(boxes(300)).slide).match(/<p /g)?.length, 300);
  });
});

describe('the size of a slide file', () => {
  it('does not count bitmaps written into it', () => {
    const rest = '<img src="data:image/png;base64,"><p>\u56fe</p>';
    assert.equal(markupBytes(`<img src="${png(4000)}"><p>\u56fe</p>`), new TextEncoder().encode(rest).length);
    assert.equal(markupBytes(`<b style="background:url(${png(40)})"></b>`), `<b style="background:url(${png(0)})"></b>`.length);
  });

  it('counts svg pictures and text that only looks like one', () => {
    for (const html of [`<img src="data:image/svg+xml;base64,${'A'.repeat(40)}">`, `<p>;base64,${'A'.repeat(40)}</p>`, 'plain']) {
      assert.equal(markupBytes(html), html.length);
    }
  });

  it('is at most 1 MB without its pictures and 16 MB with them', () => {
    const mb = 1024 * 1024;
    assert.equal(slideTooLarge('a'.repeat(mb)), undefined);
    assert.deepEqual(slideTooLarge('a'.repeat(mb + 1024)), { kb: 1025, maxKb: 1024 });
    assert.equal(slideTooLarge(png(8 * mb)), undefined);
    assert.deepEqual(slideTooLarge(`${png(8 * mb)} ${png(8 * mb)}`), { kb: 16384, maxKb: 16384 });
  });

  it('reads a slide with a 2 MB bitmap in it', () => {
    const result = read(`<img src="${png(2 * 1024 * 1024)}" alt="A">`);
    assert.equal(result.held, false);
  });
});

it('keeps to less than it reads', () => {
  for (const [key, max] of Object.entries(ADVISED_LIMITS)) assert.ok(max < FILE_LIMITS[key as keyof typeof ADVISED_LIMITS], key);
});
