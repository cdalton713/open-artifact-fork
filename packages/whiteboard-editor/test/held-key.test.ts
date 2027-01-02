import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { heldKeyEvent } from '../src/lib/held-key.ts';

const down = (key: string, repeat = false) => ({ type: 'keydown', key, repeat });

describe('a key still down after it closed a panel', () => {
  it('loses its repeats and what they would type', () => {
    assert.equal(heldKeyEvent('Enter', down('Enter', true)), 'drop');
    assert.equal(heldKeyEvent('Enter', { type: 'keypress', key: 'Enter', repeat: false }), 'drop');
  });

  it('is over once it is let go of or pressed again', () => {
    assert.equal(heldKeyEvent('Enter', { type: 'keyup', key: 'Enter', repeat: false }), 'end');
    assert.equal(heldKeyEvent('Escape', down('Escape')), 'end');
  });

  it('leaves other keys alone', () => {
    assert.equal(heldKeyEvent('Enter', down('a')), 'other');
    assert.equal(heldKeyEvent('Enter', down('Shift', true)), 'other');
  });
});
