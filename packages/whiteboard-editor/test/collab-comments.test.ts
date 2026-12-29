/**
 * Tests of where comments sit: drafts at a clicked point or on a dragged
 * area, and the place of a saved anchor as the board changes.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizePages, type NoteElement } from '@openartifactsai/whiteboard-core';
import { anchorBox, anchorGone, anchorPlace, areaCommentDraft, draftOnPage, elementCommentLabel, itemCommentDraft, marksCommentDraft, pointCommentDraft, threadAnchor } from '../src/collab/comment-places.ts';

const note = (id: string, x: number, y: number, text = 'Q3 goals'): NoteElement => ({ type: 'note', id, x, y, w: 100, h: 100, color: 'yellow', text, tilt: 0 });

describe('elementCommentLabel', () => {
  it('names the kind and quotes the text', () => {
    assert.equal(elementCommentLabel(note('a', 0, 0)), 'Note "Q3 goals"');
    assert.equal(elementCommentLabel(note('a', 0, 0, '')), 'Note');
  });
});

describe('pointCommentDraft', () => {
  it('anchors to the element under the point, following it when it moves', () => {
    const elements = [note('a', 0, 0)];
    const draft = pointCommentDraft({ x: 25, y: 75 }, 'p1', elements);
    assert.equal(draft.label, 'Note "Q3 goals"');
    assert.deepEqual(draft.location, { x: 25, y: 75, ids: ['a'] });
    assert.ok(draft.detail.length > 0);
    // Anchors store fractions of the element's box, slightly quantized.
    const moved = anchorPlace(draft.anchor, 'p1', [note('a', 1000, 500)]);
    assert.equal(moved?.id, 'a');
    assert.ok(Math.abs((moved?.point.x ?? 0) - 1025) < 0.05 && Math.abs((moved?.point.y ?? 0) - 575) < 0.05, JSON.stringify(moved));
    assert.equal(anchorPlace(draft.anchor, 'p1', []), undefined);
  });

  it('anchors to the board, not the element there, when told to', () => {
    const draft = pointCommentDraft({ x: 25, y: 75 }, 'p1', [note('a', 0, 0)], undefined, undefined, false);
    assert.equal(draft.label, 'Board');
    assert.deepEqual(draft.location, { x: 25, y: 75 });
  });

  it('anchors a comment on an item to that item at the pin', () => {
    const elements = [note('a', 0, 0), note('b', 50, 50)];
    const draft = itemCommentDraft(elements[0]!, { x: 90, y: 10 }, 'p1', elements);
    assert.equal(draft.label, 'Note "Q3 goals"');
    assert.deepEqual(draft.location, { x: 90, y: 10, ids: ['a'] });
    assert.equal(anchorPlace(draft.anchor, 'p1', elements)?.id, 'a');
  });

  it('anchors to the board on empty space', () => {
    const draft = pointCommentDraft({ x: 500.4, y: -20.6 }, 'p1', [note('a', 0, 0)]);
    assert.equal(draft.label, 'Board');
    assert.deepEqual(draft.location, { x: 500, y: -21 });
    assert.deepEqual(anchorPlace(draft.anchor, 'p1', []), { point: { x: 500, y: -21 } });
  });
});

describe('areaCommentDraft', () => {
  it('lists the items it covers and pins at the corner nearest the release', () => {
    const elements = [note('a', 0, 0), note('b', 1000, 1000)];
    const rect = { x: -10, y: -10, w: 200, h: 200 };
    const draft = areaCommentDraft(rect, { x: 190, y: 190 }, 'p1', elements);
    assert.deepEqual(draft.location, { x: -10, y: -10, w: 200, h: 200, ids: ['a'] });
    assert.equal(draft.at, rect);
    const place = anchorPlace(draft.anchor, 'p1', elements);
    assert.ok(place?.rect, 'an area comment has a rect');
    assert.ok(place.point.x > place.rect.x + place.rect.w / 2 && place.point.y > place.rect.y + place.rect.h / 2, 'pinned at the bottom-right corner');
  });
});

describe('anchorPlace', () => {
  it('ignores empty and unreadable anchors', () => {
    assert.equal(anchorPlace('', 'p1', []), undefined);
    assert.equal(anchorPlace('not an anchor', 'p1', []), undefined);
  });
});

describe('comments on a page of the board', () => {
  const spots = (page: string) => [
    pointCommentDraft({ x: 500, y: 20 }, page, []),
    areaCommentDraft({ x: 0, y: 0, w: 200, h: 100 }, { x: 200, y: 0 }, page, []),
    marksCommentDraft({ x: 0, y: 0, w: 200, h: 100 }, page, []),
  ];

  it('sit on the page they were made on, not at the same spot of the others', () => {
    for (const [page, other] of [['p1', 'p2'], ['p2', 'p1'], ['p2', 'p3']] as const) {
      for (const draft of spots(page)) {
        assert.ok(anchorPlace(draft.anchor, page, []), `${draft.anchor} on ${page}`);
        assert.ok(anchorBox(draft.anchor, page, []));
        assert.equal(anchorPlace(draft.anchor, other, []), undefined, `${draft.anchor} on ${other}`);
        assert.equal(anchorBox(draft.anchor, other, []), null);
        assert.ok(draft.detail.length > 0, 'the agent reads where it is');
      }
    }
  });

  it('are written on their page alone', () => {
    const [draft] = spots('p2');
    assert.equal(draftOnPage(draft!, 'p2'), draft);
    assert.equal(draftOnPage(draft!, 'p1'), undefined);
    assert.equal(draftOnPage(null, 'p1'), undefined);
    assert.equal(draftOnPage({ anchor: '', label: 'Whole board', location: {} }, 'p1'), undefined);
  });

  it('saved before anchors named their page are on the page their location says', () => {
    const plain = pointCommentDraft({ x: 500, y: 20 }, 'p1', []).anchor;
    const at = (page?: string) => ({ x: 500, y: 20, space: { kind: 'board', unit: 'units', ...(page ? { at: { page } } : {}) } });
    assert.equal(threadAnchor({ anchor: plain, location: at('p2') }), pointCommentDraft({ x: 500, y: 20 }, 'p2', []).anchor);
    assert.equal(threadAnchor({ anchor: plain, location: at('p1') }), plain);
    // Older still, with no page anywhere: the first page.
    assert.equal(threadAnchor({ anchor: plain, location: at() }), plain);
    assert.equal(threadAnchor({ anchor: plain, location: {} }), plain);
    assert.equal(threadAnchor({ anchor: plain }), plain);
    // An item's page is where the item is now, whatever the location said.
    const onItem = pointCommentDraft({ x: 25, y: 75 }, 'p1', [note('a', 0, 0)]).anchor;
    assert.equal(threadAnchor({ anchor: onItem, location: at('p2') }), onItem);
  });
});

describe('anchorGone', () => {
  const on = pointCommentDraft({ x: 25, y: 75 }, 'p1', [note('a', 0, 0)]).anchor;
  const pages = normalizePages([{ id: 'p1', name: 'One', at: 1 }, { id: 'p2', name: 'Two', at: 2 }]);
  const marksOn = (page?: string) => ({ space: { kind: 'board', unit: 'units', ...(page ? { at: { page } } : {}) } });

  it('is a deleted item, not one on another page, a spot of the board or the whole board', () => {
    assert.equal(anchorGone(on, { elements: [note('b', 0, 0)], pages }), true);
    assert.equal(anchorGone(on, { elements: [note('a', 0, 0)], paged: { a: 'p2' }, pages }), false);
    assert.equal(anchorGone(pointCommentDraft({ x: 500, y: 0 }, 'p1', []).anchor, { elements: [] }), false);
    assert.equal(anchorGone('', { elements: [] }), false);
    assert.equal(anchorGone('not an anchor', { elements: [] }), true);
  });

  it('is a spot of a deleted page, not of one that is only not open', () => {
    const spot = pointCommentDraft({ x: 500, y: 0 }, 'p2', []).anchor;
    assert.equal(anchorGone(spot, { elements: [], pages }), false);
    assert.equal(anchorGone(spot, { elements: [], pages: normalizePages([{ id: 'p1', at: 1 }, { id: 'p2', at: 2, gone: true }]) }), true);
  });

  it('leaves a comment with marks its pin where they were drawn, as long as that page is there', () => {
    assert.equal(anchorGone(on, { elements: [], pages }, [marksOn('p2')]), false);
    assert.equal(anchorGone(on, { elements: [], pages }, [marksOn()]), false);
    assert.equal(anchorGone(on, { elements: [], pages }, [marksOn('p7')]), true);
    // Two comments on the same thing: the marks of either keep the pin.
    assert.equal(anchorGone(on, { elements: [], pages }, [marksOn('p7'), marksOn('p2')]), false);
  });
});
