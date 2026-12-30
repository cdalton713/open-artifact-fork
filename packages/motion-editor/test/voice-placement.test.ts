import { filmSeconds, playSeconds } from '@openartifactsai/motion-core';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { voiceLanding } from '../src/voiceover/lines.ts';

test('a line near a trimmed scene edge starts ten source milliseconds inside it', () => {
  const timing = (film: number, play: number, span: number) => ({
    filmStart: filmSeconds(film), filmDur: filmSeconds(2), playStart: playSeconds(play), playDur: playSeconds(span),
  });
  const cut = [timing(1, 0, 3), timing(5, 3, 1)];
  assert.deepEqual([-0.04, 0, 0.016, 2.96, 2.97, 3, 3.01].map((at) => voiceLanding(cut, at)), [-0.04, 0.015, 0.016, 2.96, 3.005, 3.005, 3.01]);
  assert.equal(voiceLanding([timing(0, 0, 2), timing(2, 2, 1)], 1.98), 2);
  assert.equal(voiceLanding([], 5), 5);
});
