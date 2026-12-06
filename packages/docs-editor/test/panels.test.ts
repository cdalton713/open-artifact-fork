import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { afterList, listOpening, onePanel } from '../src/app/panels.ts';

describe('the panels beside the page', () => {
  it('closes the comments list when the version list opens', () => {
    assert.deepEqual(onePanel({ history: true, comments: 'all' }, { history: false, comments: 'all' }), { comments: 'margin' });
  });

  it('closes the version list when the comments list opens', () => {
    assert.deepEqual(onePanel({ history: true, comments: 'all' }, { history: true, comments: 'margin' }), { history: false });
    assert.deepEqual(onePanel({ history: true, comments: 'all' }, { history: true, comments: 'hidden' }), { history: false });
  });

  it('leaves the comments in the margin, or hidden, beside the version list', () => {
    assert.equal(onePanel({ history: true, comments: 'margin' }, { history: false, comments: 'margin' }), null);
    assert.equal(onePanel({ history: true, comments: 'hidden' }, { history: false, comments: 'hidden' }), null);
    assert.equal(onePanel({ history: false, comments: 'all' }, { history: true, comments: 'margin' }), null);
  });

  it('remembers whether the comments list opened over hidden comments, and goes back there when it closes', () => {
    assert.deepEqual(listOpening({ comments: 'all' }, { comments: 'hidden' }), { listOverHidden: true });
    assert.deepEqual(listOpening({ comments: 'all' }, { comments: 'margin' }), { listOverHidden: false });
    assert.equal(listOpening({ comments: 'all' }, { comments: 'all' }), null);
    assert.equal(listOpening({ comments: 'hidden' }, { comments: 'margin' }), null);
    assert.equal(afterList({ listOverHidden: true }), 'hidden');
    assert.equal(afterList({ listOverHidden: false }), 'margin');
  });
});
