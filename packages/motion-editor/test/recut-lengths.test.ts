import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sceneStickPx } from '@openartifactsai/motion-core';
import { snapToSpeedStop, speedStops } from '../src/recut/bounds.ts';
import { voiceLinesPastScenes } from '../src/recut/voice-fit.ts';

describe('the voiceover after a change of length', () => {
  const parts = [
    { playStart: 0, playDur: 2 },
    { playStart: 2, playDur: 3 },
  ];

  it('counts lines that run past their scene’s end, and past the film’s end twice', () => {
    assert.equal(voiceLinesPastScenes([{ at: 0.5, dur: 1.5 }], parts), 0, 'ends with its scene');
    assert.equal(voiceLinesPastScenes([{ at: 0.5, dur: 1.53 }], parts), 0, 'within the slack');
    assert.equal(voiceLinesPastScenes([{ at: 1, dur: 2 }], parts), 1, 'into the next scene');
    assert.equal(voiceLinesPastScenes([{ at: 4, dur: 2 }], parts), 2, 'past the end');
    assert.equal(voiceLinesPastScenes([{ at: 1, dur: 2 }], []), 0);
  });
});

describe('a dragged scene edge', () => {
  const bounds = { filmDur: 4, min: 2, max: 12 };

  it('stops at 0.5×, 1× and 2× where the bounds allow', () => {
    assert.deepEqual(speedStops(bounds), [8, 4, 2]);
    assert.deepEqual(speedStops({ filmDur: 4, min: 3, max: 6 }), [4]);
  });

  it('is drawn to a speed within the pull, the nearest first, and not back to where it began', () => {
    assert.equal(snapToSpeedStop(bounds, 8.1, 50, null, null, 8), 8, '5 px off');
    assert.equal(snapToSpeedStop(bounds, 8.3, 50, null, null, 8), null, '15 px off');
    assert.equal(snapToSpeedStop(bounds, 4.05, 50, null, 4, 8), null, 'its own length, where it began');
    assert.equal(snapToSpeedStop(bounds, 8.2, 50, 8, null, 8), 8, 'held a little farther');
    assert.equal(snapToSpeedStop(bounds, 8.1, 50, null, null, 0), null, 'no pull');
  });

  it('reads the pull from a setting', () => {
    assert.equal(sceneStickPx(undefined), 8);
    assert.equal(sceneStickPx(40), 16);
    assert.equal(sceneStickPx(1), 3);
    assert.equal(sceneStickPx(0), 0);
  });
});
