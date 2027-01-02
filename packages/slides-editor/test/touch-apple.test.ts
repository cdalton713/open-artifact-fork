import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deleteCommand } from '../src/lib/touch-apple.ts';

describe('the command that deletes a selection', () => {
  it('deletes forward on an iPad or iPhone, also one that calls itself a Mac', () => {
    assert.equal(deleteCommand({ platform: 'iPad', maxTouchPoints: 5 }), 'forwardDelete');
    assert.equal(deleteCommand({ platform: 'iPhone', maxTouchPoints: 5 }), 'forwardDelete');
    assert.equal(deleteCommand({ platform: 'MacIntel', maxTouchPoints: 5 }), 'forwardDelete');
  });

  it('deletes the usual way everywhere else', () => {
    assert.equal(deleteCommand({ platform: 'MacIntel', maxTouchPoints: 0 }), 'delete');
    assert.equal(deleteCommand({ platform: 'MacIntel', maxTouchPoints: 1 }), 'delete');
    assert.equal(deleteCommand({ platform: 'Win32', maxTouchPoints: 10 }), 'delete');
  });
});
