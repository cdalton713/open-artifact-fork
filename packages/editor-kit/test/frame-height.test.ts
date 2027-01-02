import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { asksAgain, frameHeight } from '../src/frame-height.ts';

describe('the height an embedded page asks for', () => {
  it('is as tall as the content at the width it has', () => {
    const at = (shape: number, width = 800) => frameHeight({ width, shape, screenHeight: 1000 });
    assert.equal(at(0.5625), 450);
    assert.equal(at(0.45), 360);
    assert.equal(at(0.75), 600);
    assert.equal(at(2000 / 600, 500), 500, 'a tall place gets a square');
  });

  it('counts the margin on both sides, and a bar under the content', () => {
    assert.equal(frameHeight({ width: 800, shape: 0.5625, screenHeight: 1000, margin: 48 }), 492);
    assert.equal(frameHeight({ width: 800, shape: 0.5625, screenHeight: 1000, margin: 48, foot: 44 }), 536);
  });

  it('stays between 120 and 720, and lower on a low screen', () => {
    assert.equal(frameHeight({ width: 100, shape: 0.45, screenHeight: 1000 }), 120);
    assert.equal(frameHeight({ width: 2000, shape: 0.75, screenHeight: 1400 }), 720);
    assert.equal(frameHeight({ width: 2000, shape: 0.75, screenHeight: 900 }), 630);
    assert.equal(frameHeight({ width: 2000, shape: 0.75, screenHeight: 0 }), 560);
  });

  it('is asked for again only when the width changed for real', () => {
    assert.equal(asksAgain(undefined, 800), true);
    assert.equal(asksAgain(800, 815), false);
    assert.equal(asksAgain(800, 824), false);
    assert.equal(asksAgain(800, 830), true);
    assert.equal(asksAgain(800, 770), true);
  });
});
