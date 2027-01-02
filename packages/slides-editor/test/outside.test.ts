import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { blockColor, clearing, dropBelow, keepOnSlide, scrollRoom, type OutsideBox } from '../src/lib/outside.ts';

const box = (x: number, y: number, w: number, h: number, bare = false): OutsideBox => ({ x, y, w, h, whole: true, bare, ink: null });

describe('objects beside the slide', () => {
  it('leaves 16px around bare words undimmed, and nothing around a card', () => {
    assert.deepEqual(clearing(box(-400, 100, 300, 50, true)), { x: -416, y: 84, w: 332, h: 82 });
    assert.deepEqual(clearing(box(-400, 100, 300, 50)), { x: -400, y: 100, w: 300, h: 50 });
  });

  it('puts the slide color behind words that read on it, black or white behind the others', () => {
    assert.equal(blockColor('rgb(20, 20, 20)', 'rgb(255, 255, 255)'), 'rgb(255, 255, 255)');
    assert.equal(blockColor('rgb(250, 250, 250)', '#ffffff'), '#141413');
    assert.equal(blockColor('rgb(30, 30, 30)', '#000000'), '#ffffff');
    assert.equal(blockColor(null, '#123456'), '#123456');
  });
});

describe('what sits under the slide', () => {
  it('moves 16px below the objects that hang there', () => {
    assert.equal(dropBelow([box(100, 1100, 300, 200)], 60), 236);
    assert.equal(dropBelow([box(100, 1141, 300, 200)], 60), 0);
  });

  it('goes on past an object that the first drop runs into', () => {
    assert.equal(dropBelow([box(700, 1320, 200, 100), box(100, 1100, 300, 200)], 60), 356);
  });

  it('stays for objects beside the slide', () => {
    assert.equal(dropBelow([box(1920, 1100, 300, 200), box(-300, 1100, 300, 200)], 60), 0);
  });
});

describe('room to scroll', () => {
  it('reaches 48 screen px past the farthest object', () => {
    assert.deepEqual(scrollRoom(-400, 2020, 1920, 0.5, 24), { before: 224, after: 74 });
  });

  it('counts the room the stage has already', () => {
    assert.deepEqual(scrollRoom(-100, 1920, 1920, 0.5, 200), { before: 0, after: 0 });
    assert.deepEqual(scrollRoom(0, 0, 1920, 1, 0), { before: 0, after: 0 });
  });
});

describe('a stage that shows the slide alone', () => {
  it('keeps a quarter of an object on the slide', () => {
    assert.deepEqual(keepOnSlide([{ x: 100, y: 100, w: 400, h: 200 }], -5000, 5000), { dx: -400, dy: 930 });
  });

  it('keeps at least 24px, or all of a smaller object', () => {
    assert.deepEqual(keepOnSlide([{ x: 100, y: 100, w: 40, h: 10 }], -5000, -5000), { dx: -116, dy: -100 });
  });

  it('never pushes an object that is out already', () => {
    assert.deepEqual(keepOnSlide([{ x: -500, y: 0, w: 100, h: 100 }], 20, 0), { dx: 20, dy: 0 });
    assert.deepEqual(keepOnSlide([{ x: -500, y: 0, w: 100, h: 100 }], -20, 0), { dx: 0, dy: 0 });
  });
});
