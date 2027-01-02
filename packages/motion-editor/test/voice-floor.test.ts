import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildClock, controlBoard, filmSeconds, setControl, type SliderField } from '@openartifactsai/motion-core';
import { limitControlLength, minimumForControl } from '../src/controls/voice-limit.ts';
import { canPlaceWithVoice } from '../src/timeline/move-voice.ts';
import { playbackTime, speechTime } from '../src/voiceover/speech-clock.ts';
import { timingLines, voiceFloor } from '../src/recut/voice-fit.ts';
import { speedAtLength } from '../src/recut/bounds.ts';
import { lengthAtSpeed } from '../src/recut/words.ts';

describe('a scene kept long enough for its voiceover', () => {
  const second = { playStart: 4, playDur: 6, filmDur: 4 };
  const parts = [{ playStart: 0, playDur: 4, filmDur: 4 }, second];
  test('a three second line on a four second scene follows the picture at double speed', () => {
    assert.equal(voiceFloor([{ at: 0, dur: 3 }], parts, 0), 0);
    assert.equal(voiceFloor([{ at: 0, dur: 1.5 }], [{ playStart: 0, playDur: 2, filmDur: 4 }], 0), 0);
  });
  test('an extension is only protected while a line needs it', () => {
    assert.equal(voiceFloor([{ at: 4, dur: 4.05 }], parts, 1), 0);
    assert.equal(voiceFloor([{ at: 4, dur: 5.05 }], parts, 1), 5);
    assert.equal(voiceFloor([{ at: 4, dur: 40 }], parts, 1), 12);
  });
  test('uses the next spoken line and the part of the interval in the longer scene', () => {
    const lines = [{ at: 7, dur: 1 }, { at: 3, dur: 3.55 }];
    assert.equal(voiceFloor(lines, parts, 1), 5);
    assert.equal(voiceFloor(lines, parts, 0), 0);
  });
  test('a line spanning a fast scene is measured in recorded seconds', () => {
    const fast = [{ playStart: 0, playDur: 2, filmDur: 4 }, { ...second, playStart: 2 }];
    assert.equal(voiceFloor([{ at: 1, dur: 6.05 }], fast, 1), 5);
  });
});

describe('a length at an offered speed', () => {
  test('is said with the speed', () => {
    assert.equal(speedAtLength(6, 3), 2);
    assert.equal(speedAtLength(6, 12), 0.5);
    assert.equal(speedAtLength(6, 6), null);
    assert.equal(lengthAtSpeed('3 s', 2), '3 s, 2× speed');
    assert.equal(lengthAtSpeed('4 s', null), '4 s');
  });
});

test('a recording clock round-trips across fast and slow cuts and beyond the last frame', () => {
  const parts = [
    { playStart: 0, playDur: 2, filmDur: 4 },
    { playStart: 2, playDur: 8, filmDur: 5 },
    { playStart: 10, playDur: 3, filmDur: 5 },
  ];
  for (const t of [-1, 0, 1.5, 2, 3, 9.5, 10, 12, 12.8, 13, 20]) {
    assert.ok(Math.abs(playbackTime(parts, speechTime(parts, t)) - t) < 1e-9);
  }
});

test('a fast cut can move when the recording ends inside it', () => {
  const scenes = [{ id: 'sky', dur: 4 }, { id: 'hill', dur: 3 }];
  const parts = [
    { key: 'sky', filmStart: 0, filmDur: 4, playStart: 0, playDur: 2 },
    { key: 'hill', filmStart: 4, filmDur: 3, playStart: 2, playDur: 3 },
  ];
  const refusal = (dur: number) => canPlaceWithVoice(parts, ['hill', 'sky'], scenes, [{ at: '1', audio: 'reading', dur }], true);
  assert.equal(refusal(3), null);
  assert.equal(refusal(3.1), 'voice');
});

test('control timing ignores muted lines and uses the longer of the planned and recorded durations', () => {
  const plan = [{ at: 1, dur: 0.8 }, { at: 2, dur: 1 }, { at: 4, dur: 0.8 }];
  const decoded = [{ at: 1, dur: 0.7 }, { at: 2, dur: 1.5 }, { at: 4, dur: 1 }, { at: 7, dur: 1 }];
  assert.deepEqual(timingLines(plan, decoded, [[4, 6]]), [{ at: 1, dur: 0.8 }, { at: 2, dur: 1.5 }]);
  assert.deepEqual(timingLines(plan, decoded, 'all'), []);
});

test('a duration control cannot move a later line onto the end of a recording', () => {
  const { parts } = buildClock(['sky', 'hill', 'sea'].map((key) => ({ key, name: key, dur: filmSeconds(4) })));
  const speech = [{ at: 3, dur: 5 }, { at: 8.5, dur: 1 }];
  assert.equal(minimumForControl(parts, speech, 'hill', 12), 3.45);
  assert.equal(minimumForControl([...parts, parts[1]!], speech, 'hill', 12), 0);
  assert.equal(minimumForControl(parts, speech, 'absent', 12), 0);
  assert.equal(minimumForControl(parts, [{ at: 6.1, dur: 0.1 }], 'hill', 12), 2.141667);
  assert.equal(minimumForControl(parts, [{ at: 6, dur: 5 }], 'hill', 12), 2.95);
});

test('a length control stops at a whole frame without forcing an already short scene to grow', () => {
  const dial = { id: 'hold', label: 'Hold', value: 4, min: 0, max: 10, step: 0.01, lengthens: true };
  const scene = { id: 'sky', dur: 4, controls: [dial] };
  const board = controlBoard({ scenes: [scene] }, null);
  const field = board.fields.get('sky')![0] as SliderField;
  const rows = (seconds: number) => setControl([], 'sky', field, { value: seconds, keys: [] });
  const limit = (before: number, minimum: number, wanted: number) =>
    limitControlLength({ ...board, tuning: rows(before) }, rows(wanted), 'sky', 4, 24, minimum);
  assert.equal(limit(4, 3.45, 2)?.seconds, 83 / 24);
  assert.equal(limit(4, 3.45, 3.8), null);
  assert.equal(limit(3, 3.45, 2)?.seconds, 3);
  assert.equal(limit(6, 5.45, 2)?.seconds, 4);
  assert.equal(limit(6, 5.45, 4), null);
});
