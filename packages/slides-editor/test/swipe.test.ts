import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { swipeTurn } from '../src/lib/swipe.ts';

describe('a finger that goes across a slide', () => {
  it('turns to the next slide leftward and to the one before rightward', () => {
    assert.equal(swipeTurn(-40, 0, 100), 1);
    assert.equal(swipeTurn(40, 0, 700), -1);
    assert.equal(swipeTurn(-300, 249, 300), 1);
  });

  it('turns nothing when it is short, slow or steep', () => {
    assert.equal(swipeTurn(-39, 0, 100), 0);
    assert.equal(swipeTurn(-200, 0, 701), 0);
    assert.equal(swipeTurn(48, -40, 100), -1);
    assert.equal(swipeTurn(48, -41, 100), 0);
    assert.equal(swipeTurn(0, 90, 100), 0);
  });
});
