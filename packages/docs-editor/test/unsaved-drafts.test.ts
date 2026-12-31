// What was typed in the link box or the alt text box and not saved: kept while the page is open, by what it was typed for.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DRAFTS_KEPT, UnsavedDrafts, altDraftKey, linkDraftKey } from '../src/editor/unsaved-drafts.ts';

describe('unsaved drafts', () => {
  it('gives back what was typed until it is saved or given up', () => {
    const drafts = new UnsavedDrafts<string>();
    drafts.keep('a', 'https://example.com/zz');
    assert.equal(drafts.get('a'), 'https://example.com/zz');
    assert.equal(drafts.get('b'), undefined);
    drafts.drop('a');
    assert.equal(drafts.get('a'), undefined);
  });

  it('keeps the 32 typed in last', () => {
    assert.equal(DRAFTS_KEPT, 32);
    const drafts = new UnsavedDrafts<number>();
    for (let index = 0; index < DRAFTS_KEPT; index++) drafts.keep(`box ${index}`, index);
    drafts.keep('box 0', 100);
    drafts.keep('one more', 1);
    assert.equal(drafts.get('box 0'), 100, 'typed in again, so no longer the oldest');
    assert.equal(drafts.get('box 1'), undefined, 'the oldest goes');
    assert.equal(drafts.get('box 2'), 2);
    assert.equal(drafts.get('one more'), 1);
  });

  it('keeps nothing for a place with no name', () => {
    const drafts = new UnsavedDrafts<string>();
    drafts.keep(null, 'lost');
    drafts.drop(null);
    assert.equal(drafts.get(null), undefined);
  });

  const link = { doc: 'd1', block: 'b1', from: 4, to: 9, href: 'https://a.co', text: 'guide' };

  it('a link is its place, its words and its address; another of any is another link', () => {
    const key = linkDraftKey(link);
    assert.equal(linkDraftKey({ ...link }), key);
    for (const other of [{ doc: 'd2' }, { block: 'b2' }, { from: 3 }, { to: 10 }, { href: 'https://b.co' }, { text: 'guides' }]) {
      assert.notEqual(linkDraftKey({ ...link, ...other }), key, JSON.stringify(other));
    }
    assert.equal(linkDraftKey({ ...link, doc: undefined }), null);
    assert.equal(linkDraftKey({ ...link, block: null }), null);
  });

  it('a picture is its block, what it shows and the alt text it has', () => {
    const picture = { doc: 'd1', block: 'b1', picture: { hash: 'x' }, alt: '红色方块' };
    const key = altDraftKey(picture);
    assert.equal(altDraftKey({ ...picture, picture: { hash: 'x' } }), key);
    assert.notEqual(altDraftKey({ ...picture, alt: '红色方块 half' }), key);
    assert.notEqual(altDraftKey({ ...picture, picture: { hash: 'y' } }), key);
    assert.equal(altDraftKey({ ...picture, doc: undefined }), null);
  });
});
