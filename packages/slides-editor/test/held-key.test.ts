import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dropRepeats } from '../src/lib/held-key.ts';

function key(target: EventTarget, type: 'keydown' | 'keyup', repeat = false): boolean {
  const event = Object.assign(new Event(type, { cancelable: true }), { repeat });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('a key held on after its command ran', () => {
  it('is dropped until it is let go', () => {
    const page = new EventTarget();
    dropRepeats(page);
    assert.equal(key(page, 'keydown', true), true);
    assert.equal(key(page, 'keydown', true), true);
    key(page, 'keyup');
    assert.equal(key(page, 'keydown', true), false);
  });

  it('is dropped until another key goes down, for keys whose release is never told', () => {
    const page = new EventTarget();
    dropRepeats(page);
    assert.equal(key(page, 'keydown'), false);
    assert.equal(key(page, 'keydown', true), false);
  });
});
