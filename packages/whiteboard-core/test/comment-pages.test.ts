/**
 * Tests of the page in a comment's anchor: a spot of the board itself is on
 * one page, an anchor on an item on the item's page.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commentAnchorOnPage, commentAnchorPage, createAnchorIdLookup, decodeCommentAnchor, encodeCommentAnchor, normalizePages, pagedCommentAnchor, type NoteElement } from '../src/index.ts';

const note = (id: string): NoteElement => ({ type: 'note', id, x: 0, y: 0, w: 100, h: 100, color: 'yellow', text: '', tilt: 0 });
const point = encodeCommentAnchor({ kind: 'board', x: -420, y: 47 });
const area = encodeCommentAnchor({ kind: 'area', x: 10, y: 20, w: 30, h: 40, corner: 1 });
const item = encodeCommentAnchor({ kind: 'item', id: 'a', fx: 0.5, fy: 0.5 });
const inSection = encodeCommentAnchor({ kind: 'item-area', id: 's', dx: 1, dy: 2, w: 30, h: 40, corner: 0 });
const pages = normalizePages([{ id: 'p1', name: 'One', at: 1 }, { id: 'p2', name: 'Two', at: 2 }, { id: 'p3', name: 'Three', at: 3 }]);

describe('the page in a comment anchor', () => {
  it('names the page of a point or an area, but not the first page', () => {
    for (const spot of [point, area]) {
      assert.equal(pagedCommentAnchor(spot, 'p1'), spot);
      const paged = pagedCommentAnchor(spot, 'p2');
      assert.match(paged, /^wg[0-9a-f]{12}:nth-of-type\(1\) > w[pa]/);
      assert.notEqual(paged, pagedCommentAnchor(spot, 'p3'));
      // Named once.
      assert.equal(pagedCommentAnchor(paged, 'p2'), paged);
      assert.equal(pagedCommentAnchor(paged, 'p3'), paged);
    }
  });

  it('leaves an anchor on an item, and the whole board\u2019s, as they are', () => {
    for (const anchor of [item, inSection, '', 'not an anchor']) {
      assert.equal(pagedCommentAnchor(anchor, 'p2'), anchor);
      assert.equal(commentAnchorOnPage(anchor, 'p1'), anchor);
      assert.equal(commentAnchorOnPage(anchor, 'p2'), anchor);
    }
  });

  it('is read on its own page only', () => {
    for (const spot of [point, area]) {
      const paged = pagedCommentAnchor(spot, 'p2');
      assert.equal(commentAnchorOnPage(paged, 'p2'), spot);
      assert.equal(commentAnchorOnPage(paged, 'p1'), undefined);
      assert.equal(commentAnchorOnPage(paged, 'p3'), undefined);
      assert.equal(commentAnchorOnPage(spot, 'p1'), spot);
      assert.equal(commentAnchorOnPage(spot, 'p2'), undefined);
      // Read without its page, it is nowhere rather than on the page that happens to be open.
      assert.equal(decodeCommentAnchor(paged, createAnchorIdLookup([])), null);
    }
  });
});

describe('commentAnchorPage', () => {
  const content = { elements: [note('a')], paged: { a: 'p3' }, pages };

  it('is the page of the spot, or the page the item is on now', () => {
    assert.equal(commentAnchorPage(point, content), 'p1');
    assert.equal(commentAnchorPage(pagedCommentAnchor(area, 'p2'), content), 'p2');
    assert.equal(commentAnchorPage(item, content), 'p3');
    assert.equal(commentAnchorPage(item, { ...content, paged: {} }), 'p1');
  });

  it('is none once the page or the item is gone', () => {
    const without = (id: string) => normalizePages(pages.map((page) => (page.id === id ? { ...page, gone: true } : page)));
    assert.equal(commentAnchorPage(pagedCommentAnchor(point, 'p2'), { ...content, pages: without('p2') }), undefined);
    assert.equal(commentAnchorPage(point, { ...content, pages: without('p1') }), undefined);
    assert.equal(commentAnchorPage(item, { ...content, elements: [] }), undefined);
    assert.equal(commentAnchorPage('', content), undefined);
    assert.equal(commentAnchorPage('not an anchor', content), undefined);
  });
});
