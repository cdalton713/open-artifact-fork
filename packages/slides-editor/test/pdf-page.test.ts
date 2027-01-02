import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PdfPage } from '@openartifactsai/wasm-export';
import { jumpTitle, linkedPage, onThumbnail, pageSize, settleLinks } from '../src/services/export/pdf-page.ts';

const blank: PdfPage = { jpeg: new Uint8Array(), pixelWidth: 1, pixelHeight: 1, width: 960, height: 540, text: [] };

describe('the size of a PDF page', () => {
  it('is the sheet of paper a deck has the shape of, either way round', () => {
    assert.deepEqual(pageSize(1527, 1080), { width: 841.89, height: 595.28 });
    assert.deepEqual(pageSize(1080, 1527), { width: 595.28, height: 841.89 });
    assert.deepEqual(pageSize(1398, 1080), { width: 792, height: 612 });
    assert.deepEqual(pageSize(1080, 1398), { width: 612, height: 792 });
  });

  it('allows two pixels on the long side and none on the short one', () => {
    assert.deepEqual(pageSize(1525, 1080), { width: 841.89, height: 595.28 });
    assert.deepEqual(pageSize(1529, 1080), { width: 841.89, height: 595.28 });
    assert.deepEqual(pageSize(1530, 1080), { width: 765, height: 540 });
    assert.deepEqual(pageSize(1527, 1081), { width: 763.5, height: 540.5 });
  });

  it('is half the pixels for any other deck', () => {
    assert.deepEqual(pageSize(1920, 1080), { width: 960, height: 540 });
    assert.deepEqual(pageSize(1440, 1080), { width: 720, height: 540 });
  });
});

describe('the words of a thumbnail', () => {
  const at = { x: 48, y: 40, scale: 0.5, block: 9 };

  it('are set where the thumbnail shows them, in one block', () => {
    const { text } = onThumbnail({ width: 960, text: [{ text: 'Plan', x: 100, baseline: 60, size: 24, width: 80, block: 3, item: 1, after: 2, label: true }] }, at);
    assert.deepEqual(text, [{ text: 'Plan', x: 98, baseline: 70, size: 12, width: 40, block: 9 }]);
  });

  it('stop at the edges of the slide, but for a turned line', () => {
    const { text } = onThumbnail({ width: 960, text: [
      { text: 'left', x: -20, baseline: 0, size: 10, width: 100 },
      { text: 'right', x: 900, baseline: 0, size: 10, width: 100 },
      { text: 'down', x: 950, baseline: 0, size: 10, width: 100, turn: 'down' },
    ] }, { ...at, x: 0, y: 0, scale: 1 });
    assert.deepEqual(text.map(({ x, width }) => [x, width]), [[0, 80], [900, 60], [950, 100]]);
    assert.equal(text[2]!.turn, 'down');
  });

  it('keep their links', () => {
    const { links } = onThumbnail({ width: 960, text: [], links: [{ id: 4, uri: '', page: 2, x: 10, y: 20, width: 30, height: 40 }] }, at);
    assert.deepEqual(links, [{ id: 4, uri: '', page: 2, x: 53, y: 50, width: 15, height: 20 }]);
  });
});

describe('links from slide to slide', () => {
  const ids = ['intro', 'plan', 'end'];

  it('find the slide among those in the file', () => {
    assert.equal(linkedPage('#end', 0, ids), 2);
    assert.equal(linkedPage('#hidden', 0, ids), undefined);
    assert.equal(linkedPage('next', 0, ids), 1);
    assert.equal(linkedPage('next', 2, ids), undefined);
    assert.equal(linkedPage('previous', 0, ids), undefined);
    assert.equal(linkedPage('first', 2, ids), 0);
    assert.equal(linkedPage('last', 0, ids), 2);
  });

  it('say at most 200 characters, never half of one', () => {
    assert.equal(jumpTitle('  See\n the   plan '), 'See the plan');
    assert.equal(jumpTitle('x'.repeat(300)).length, 200);
    assert.equal(jumpTitle(`${'x'.repeat(199)}\u{1f600} more`), 'x'.repeat(199));
  });

  it('go to the first page of the slide, and are dropped when it has none', () => {
    const link = { uri: '', x: 0, y: 0, width: 9, height: 9 };
    const web = { ...link, uri: 'https://example.com/' };
    const pages = settleLinks([{ ...blank, links: [{ ...link, page: 1 }, web, { ...link, page: 2 }] }, blank], [0, 4]);
    assert.deepEqual(pages[0]!.links, [{ ...link, page: 4 }, web]);
    assert.equal(pages[1], blank);
  });
});
