import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { onePanel } from '../src/app/panels.ts';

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
});
