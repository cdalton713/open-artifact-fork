import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { CARD_GAP_PX, cardForm, cardNameRoom, cardStillWidth, cardWidth } from '../src/timeline/card-form.ts';

describe('small scene cards', () => {
  it('gives a picture the film\'s shape, within limits', () => {
    assert.equal(cardStillWidth(16 / 9), 57);
    assert.equal(cardStillWidth(1), 32);
    assert.equal(cardStillWidth(9 / 16), 18);
    assert.equal(cardStillWidth(4), 57, 'a very wide film is cropped');
    assert.equal(cardStillWidth(Number.NaN), 57);
  });

  it('leaves the gap out of its own scene, but not after the last card', () => {
    assert.equal(cardWidth(100, false), 100 - CARD_GAP_PX);
    assert.equal(cardWidth(100, true), 100);
    assert.equal(cardWidth(4, false), 0);
  });

  it('takes the roomiest form every card has the width for', () => {
    const still = cardStillWidth(16 / 9);
    assert.equal(cardForm([300, 200], still), 'beside');
    assert.equal(cardForm([300, 81], still), 'beside', 'picture, gap and padding just fit');
    assert.equal(cardForm([300, 80], still), 'under', 'one narrow card moves every name under its picture');
    assert.equal(cardForm([300, 73], still), 'under');
    assert.equal(cardForm([300, 72], still), 'names');
  });

  it('knows the room a name has', () => {
    assert.equal(cardNameRoom(200, 57, 'beside'), 200 - 2 - 16 - 57 - 8);
    assert.equal(cardNameRoom(200, 57, 'under'), 200 - 2 - 16);
    assert.equal(cardNameRoom(200, 57, 'names'), 200 - 2 - 16);
  });
});
