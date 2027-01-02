import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, LIMITS, readInlinePicture, readSourceSlide, serializeSlide, type ImageNode } from '../src/index.ts';

const XMLNS = "xmlns='http://www.w3.org/2000/svg'";
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const read = (src: string) => compileSlide(`<section id="s"><img src="${src}" alt="A"></section>`, { id: 's', lints: false });
const srcOf = (src: string) => (read(src).slide.children[0] as ImageNode).src;
const errors = (src: string) => read(src).diagnostics.filter((found) => found.level === 'error').map((found) => found.message);

describe('a picture written as a data: address', () => {
  it('escapes the bare # and % of a drawing, and writes that back', () => {
    const src = `data:image/svg+xml,<svg ${XMLNS}><rect width='50%' height='9' fill='#f00'/><title>5%20</title></svg>`;
    const fixed = `data:image/svg+xml,<svg ${XMLNS}><rect width='50%25' height='9' fill='%23f00'/><title>5%20</title></svg>`;
    assert.deepEqual(errors(src), []);
    assert.equal(srcOf(src), fixed);
    assert.equal(srcOf(fixed), fixed);
    const written = serializeSlide(read(src).slide);
    assert.match(written, /%23f00/);
    assert.equal(serializeSlide(compileSlide(written, { id: 's', lints: false }).slide), written);
  });

  for (const [type, start] of [['png', PNG], ['jpeg', '/9j/4AAQ'], ['gif', 'R0lGODlh'], ['webp', 'UklGRiIA']] as const) {
    it(`names a mistyped ${type} by how it begins`, () => {
      assert.equal(srcOf(`data:text/plain;base64,${start}`), `data:image/${type};base64,${start}`);
      assert.equal(srcOf(`data:image/${type};base64,${start}`), `data:image/${type};base64,${start}`);
    });
  }

  it('keeps the address of a drawing that needs nothing', () => {
    for (const head of ['data:image/svg+xml,', 'data:image/svg+xml;utf8,', 'data:image/svg+xml;charset=utf-8,']) {
      const src = `${head}%3Csvg ${XMLNS}%3E%3C/svg%3E`;
      assert.equal(srcOf(src), src);
    }
    const packed = `data:image/svg+xml;base64,${btoa(`<svg ${XMLNS}></svg>`)}`;
    assert.equal(srcOf(packed), packed);
  });

  it('holds the slide for a drawing that is not safe, cannot be read, or is no picture', () => {
    for (const [src, words] of [
      ['data:image/svg+xml,<svg><script>1</script></svg>', /never run code/],
      [`data:image/svg+xml;base64,${btoa('<svg><script>1</script></svg>')}`, /never run code/],
      ["data:image/svg+xml,<svg><image href='data:image/svg+xml,%253Csvg/%253E'/></svg>", /holds an <svg> that/],
      ["data:image/svg+xml,<!DOCTYPE svg [<!ENTITY a 'b'>]><svg/>", /entities or a doctype/],
      ['data:image/svg+xml,%ff', /cannot be read/],
      ['data:image/svg+xml;base64,?', /cannot be read/],
      ['data:image/bmp;base64,Qk0', /not a png, jpeg, gif, webp, avif or svg picture/],
      ['data:text/html,hello', /not a png, jpeg, gif, webp, avif or svg picture/],
    ] as const) {
      assert.match(errors(src)[0] ?? '', words, src);
      assert.equal(srcOf(src), undefined, src);
    }
  });

  it('takes 8 MB, and from 70 KB on asks for an upload', () => {
    const picture = (length: number): string => 'data:image/png;base64,'.padEnd(length, 'A');
    assert.deepEqual(read(picture(71680)).diagnostics, []);
    const large = read(picture(71681));
    assert.deepEqual(large.diagnostics.map((found) => found.level), ['warning']);
    assert.match(large.diagnostics[0]!.message, /upload the file and use its \/_blob\/<id>/);
    assert.ok('src' in readInlinePicture(picture(LIMITS.inlinePictureBytes)));
    assert.ok('problem' in readInlinePicture(picture(LIMITS.inlinePictureBytes + 1)));
  });

  it('is not an uploaded file, and reads the same in a slide with a stylesheet', () => {
    const src = `data:text/plain;base64,${PNG}`;
    assert.deepEqual(read(src).assets, []);
    const result = readSourceSlide(`<section id="s"><img class="p" src="${src}" alt="A"></section>`, createSourceDeck('.p{width:40px}'), { id: 's', lints: false });
    assert.equal(result.held, false);
    assert.equal((result.slide.children[0] as ImageNode).src, `data:image/png;base64,${PNG}`);
  });
});
