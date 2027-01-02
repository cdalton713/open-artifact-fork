import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAnimatedGif } from '../src/index.ts';

const HEADER = [...'GIF89a'].map(char => char.charCodeAt(0));
/** 2 by 1, with a table of two colours. */
const SCREEN = [2, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255];
const WAIT = [0x21, 0xf9, 4, 0, 10, 0, 0, 0];
const FRAME = [0x2c, 0, 0, 0, 0, 2, 0, 1, 0, 0, 2, 2, 0x44, 0x0a, 0];
/** The same with colours of its own, and a stray 0x2c in its data. */
const OWN_COLOURS = [0x2c, 0, 0, 0, 0, 2, 0, 1, 0, 0x80, 0x2c, 0x2c, 0x2c, 0, 0, 0, 2, 2, 0x2c, 0x0a, 0];
const COMMENT = [0x21, 0xfe, 3, 0x2c, 0x2c, 0x2c, 0];
const END = [0x3b];
const gif = (...parts: number[][]) => new Uint8Array([...HEADER, ...SCREEN, ...parts.flat()]);

test('a GIF moves when it has a second frame', () => {
  assert.equal(isAnimatedGif(gif(WAIT, FRAME, WAIT, FRAME, END)), true);
  assert.equal(isAnimatedGif(gif(OWN_COLOURS, COMMENT, OWN_COLOURS, END)), true);
});

test('one frame is a still picture, whatever its bytes say', () => {
  assert.equal(isAnimatedGif(gif(COMMENT, WAIT, FRAME, END)), false);
  assert.equal(isAnimatedGif(gif(OWN_COLOURS, END)), false);
  assert.equal(isAnimatedGif(gif(FRAME, END, FRAME)), false, 'nothing after its end counts');
});

test('a cut or foreign file is no moving picture', () => {
  const two = gif(WAIT, FRAME, WAIT, FRAME, END);
  for (let length = 0; length < two.length - FRAME.length - 1; length++) assert.equal(isAnimatedGif(two.subarray(0, length)), false, `${length} bytes`);
  assert.equal(isAnimatedGif(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), false);
});
