import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BAND_TRACKS, filmSeconds } from '@openartifactsai/motion-core';
import type { BandTrack } from '@openartifactsai/motion-core';
import { LEVEL_FLOOR_DB, LEVEL_PEAK_WINDOWS, LEVEL_WINDOW_SECONDS, measureSoundLevels, spanLevels } from '../src/levels.ts';
import { playScore } from '../src/played-score.ts';
import { identityTimeline } from '../src/timeline.ts';

const WINDOWS = 100;

/** Window powers with the given tracks at a steady power each (silence elsewhere), over ten seconds. */
function steady(levels: Partial<Record<BandTrack, number>>): Float64Array[] {
  return BAND_TRACKS.map((track) => new Float64Array(WINDOWS).fill(levels[track] ?? 0));
}

const whole = [{ at: 0, dur: WINDOWS * LEVEL_WINDOW_SECONDS }];

describe('band levels', () => {
  it('gives a drums-only band its drums at the whole mix, and lists no other track', () => {
    const [levels] = spanLevels(steady({ drums: 0.01 }), whole);
    assert.equal(levels.all, 0);
    assert.deepEqual(Object.keys(levels.tracks), ['drums']);
    assert.deepEqual(levels.tracks.drums, [0, 0]);
  });

  it('puts a track at half the volume about 6 dB lower', () => {
    // Half the amplitude is a quarter of the power; the drums hold the band's average where it was.
    const [levels] = spanLevels(steady({ drums: 0.1, keys: 0.01 }), whole);
    const [halved] = spanLevels(steady({ drums: 0.1, keys: 0.0025 }), whole);
    const drop = levels.tracks.keys![0] - halved.tracks.keys![0];
    assert.ok(drop >= 5 && drop <= 7, String(drop));
  });

  it('leaves out a track whose loudest moment is under the gate', () => {
    const [levels] = spanLevels(steady({ drums: 0.01, air: 0.01 * 1e-5 }), whole);
    assert.deepEqual(Object.keys(levels.tracks), ['drums']);
    const [heard] = spanLevels(steady({ drums: 0.01, air: 0.01 * 1e-4 }), whole);
    assert.deepEqual(Object.keys(heard.tracks), ['drums', 'air']);
  });

  it('measures each span against the whole film, and a track’s loudest moment over a few windows', () => {
    const powers = steady({});
    const bass = powers[BAND_TRACKS.indexOf('bass')];
    // Loud in the first half, quiet in the second, with one short burst.
    for (let w = 0; w < WINDOWS; w++) bass[w] = w < WINDOWS / 2 ? 0.02 : 0.00002;
    for (let w = 70; w < 70 + LEVEL_PEAK_WINDOWS; w++) bass[w] = 0.05;
    const [first, second] = spanLevels(powers, [
      { at: 0, dur: 5 },
      { at: 5, dur: 5 },
    ]);
    assert.ok(first.all > second.all, JSON.stringify([first, second]));
    assert.equal(second.tracks.bass![1] - second.tracks.bass![0] > 6, true);
    assert.equal(first.tracks.bass![0], first.tracks.bass![1]);
  });

  it('holds silence to the floor and an empty span to nothing heard', () => {
    const [silent] = spanLevels(steady({}), whole);
    assert.deepEqual(silent, { all: LEVEL_FLOOR_DB, tracks: {} });
    const [empty] = spanLevels(steady({ drums: 0.01 }), [{ at: 3, dur: 0 }]);
    assert.deepEqual(empty, { all: LEVEL_FLOOR_DB, tracks: {} });
  });

  it('gives no levels for a score with no band', async () => {
    const events = [{ kind: 'note' as const, t: filmSeconds(0), dur: 1, patch: 'pluck', midi: 60, vel: 100 }];
    const score = playScore({ events, master: { gain: -6, fadeOut: 1 } }, identityTimeline(filmSeconds(4)));
    assert.equal(await measureSoundLevels(score, whole), null);
  });
});
