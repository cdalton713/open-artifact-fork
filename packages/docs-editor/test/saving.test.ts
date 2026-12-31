import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BANNER_WORDS, bannerFor } from '../src/saving/words.ts';

describe('save banner', () => {
  it('shows only when saving is in trouble', () => {
    assert.equal(bannerFor(undefined), null);
    assert.equal(bannerFor('saved'), null);
    assert.equal(bannerFor('saving'), null);
    assert.equal(bannerFor('syncing'), null);
    assert.equal(bannerFor('reconnecting'), 'offline');
    assert.equal(bannerFor('unsaved'), 'unsaved');
    assert.equal(bannerFor('stopped'), 'stopped');
    // Kept in this browser: the mark by the tabs says so.
    assert.equal(bannerFor('reconnecting', null, true), null);
    assert.equal(bannerFor('unsaved', null, true), null);
    assert.equal(bannerFor('stopped', null, true), 'stopped');
  });
  it('says a page its server no longer has open is out of date, whatever its tab says', () => {
    assert.equal(bannerFor('saved', { kept: true }), 'outdated');
    assert.equal(bannerFor('stopped', { kept: true }), 'outdated');
    assert.equal(bannerFor(undefined, { kept: false }), 'outdated_unkept');
    assert.equal(bannerFor('unsaved', null), 'unsaved');
    assert.match(BANNER_WORDS.outdated, /Reload to keep editing\. .*saved after the reload\.$/);
    assert.match(BANNER_WORDS.outdated_unkept, /only on this page\. Copy what you need, then reload\.$/);
  });
  it('words a stopped page', () => {
    assert.match(BANNER_WORDS.stopped, /^Saving has stopped\. .*Copy what you need, then reload\.$/);
  });
});
