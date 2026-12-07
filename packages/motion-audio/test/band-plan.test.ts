import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filmSeconds, playSeconds } from '@openartifactsai/motion-core';
import type { ScoreData, ScoreEvent } from '@openartifactsai/motion-core';
import { MOST_SWEEPS, planSweeps, pumpCurve, pumpHits, pumpLevelAt, sweepHz, sweepLevelAt } from '../src/band-plan.ts';
import { BAND_TRACK_NOTES, playScore } from '../src/played-score.ts';
import { deeperDuck } from '../src/session.ts';
import type { BandPatch } from '../src/synth/band.ts';
import { identityTimeline, segmentTimeline } from '../src/timeline.ts';

const note = (t: number, track: string, patch: string, more: Partial<ScoreEvent> = {}): ScoreEvent => ({
  t: filmSeconds(t),
  dur: 0.5,
  kind: 'note',
  patch,
  track: track as ScoreEvent['track'],
  midi: 60,
  vel: 100,
  ...more,
});

const score = (events: ScoreEvent[], master: Partial<ScoreData['master']> = {}): ScoreData => ({
  events,
  master: { gain: -6, fadeOut: 1, ...master },
  tempo: { bpm: 96, t0: filmSeconds(0) },
});

const bandOf = (sounds: ReturnType<typeof playScore>['sounds']) => sounds.filter((heard): heard is typeof heard & { patch: BandPatch } => heard.patch.kind === 'band');

describe('a band’s plan', () => {
  it('is there only when the score has a band, and leaves older scores as they were', () => {
    const old = playScore(score([note(0, '', 'vibes'), { ...note(1, '', 'kick'), kind: 'drum' }]), identityTimeline(filmSeconds(4)));
    assert.equal(old.band, undefined);
    assert.ok(!('band' in old));
    const band = playScore(score([note(0, 'keys', 'rhodes')]), identityTimeline(filmSeconds(4)));
    assert.deepEqual(band.band?.tracks, ['keys']);
    assert.equal(band.band?.bpm, 96);
  });

  it('drops notes that start inside a stop and catches the one sounding when it begins', () => {
    const played = playScore(
      score([note(0, 'pad', 'strings', { dur: 3 }), note(1, 'pad', 'stop', { dur: 0.5 }), note(1.2, 'pad', 'strings'), note(2, 'pad', 'strings'), note(1.1, 'keys', 'rhodes')]),
      identityTimeline(filmSeconds(5)),
    );
    const pad = bandOf(played.sounds).filter((heard) => heard.patch.track === 'pad');
    assert.deepEqual(
      pad.map((heard) => [heard.at, heard.sound.cut ?? null]),
      [
        [0, { after: 1, length: 0.5 }],
        [2, null],
      ],
    );
    assert.equal(bandOf(played.sounds).filter((heard) => heard.patch.track === 'keys').length, 1);
    // A caught note is heard only until its stop ends.
    assert.equal(pad[0]!.end, 1.5);
  });

  it('turns filter moves into sweeps on their tracks, each from where the last left off', () => {
    const played = playScore(score([note(0, 'pad', 'strings', { dur: 4 }), note(1, 'pad', 'filter', { vel: 0, dur: 1 }), note(3, 'pad', 'filter', { vel: 127, dur: 0.5 })]), identityTimeline(filmSeconds(5)));
    const points = played.band?.sweeps.pad;
    assert.deepEqual(points, [
      { at: 1, ramp: 1, level: 0 },
      { at: 3, ramp: 0.5, level: 1 },
    ]);
    assert.equal(sweepLevelAt(points!, 0.5), 1);
    assert.equal(sweepLevelAt(points!, 1.5), 0.5);
    assert.equal(sweepLevelAt(points!, 2.5), 0);
    assert.equal(sweepLevelAt(points!, 3.25), 0.5);
    assert.equal(sweepLevelAt(points!, 9), 1);
  });

  it('sweeps evenly in pitch from 150 Hz to 20 kHz, below the context’s Nyquist', () => {
    assert.equal(sweepHz(0, 48000), 150);
    assert.equal(sweepHz(1, 48000), 20000);
    assert.equal(sweepHz(1, 22050), 22050 * 0.45);
    assert.ok(Math.abs(sweepHz(0.5, 48000) - Math.sqrt(150 * 20000)) < 1e-6);
  });

  it('takes at most 200 sweeps a track', () => {
    const moves = Array.from({ length: 250 }, (_, i) => ({ track: 'pad' as const, at: playSeconds(i), dur: 0.1, level: 0.5 }));
    assert.equal(planSweeps(moves).pad?.length, MOST_SWEEPS);
  });

  it('pumps on kicks and punches when the master asks, merging hits closer than 50 ms', () => {
    const events = [note(0, 'pad', 'strings', { dur: 4 }), note(1, 'drums', 'kick', { midi: 0 }), note(1.02, 'drums', 'punch', { midi: 0 }), note(2, 'drums', 'snare', { midi: 0 }), note(3, 'drums', 'kick', { midi: 0 })];
    const off = playScore(score(events), identityTimeline(filmSeconds(5)));
    const on = playScore(score(events, { pump: 6 }), identityTimeline(filmSeconds(5)));
    assert.deepEqual(off.band?.hits, []);
    assert.deepEqual(on.band?.hits.map((hit) => hit.at), [1, 3]);
    assert.equal(on.band?.pump, 6);
    assert.deepEqual(pumpHits([]), []);
  });

  it('dips a track at each hit and brings it back before the next', () => {
    const hits = [{ at: playSeconds(1), vel: 127 }, { at: playSeconds(1.5), vel: 127 }];
    const curve = pumpCurve(hits, 6, 1, 0.34);
    assert.equal(pumpLevelAt(curve, 0.5), 1);
    assert.ok(Math.abs(pumpLevelAt(curve, 1) - Math.pow(10, -6 / 20)) < 1e-9);
    assert.ok(pumpLevelAt(curve, 1.02) < 0.6);
    assert.ok(pumpLevelAt(curve, 1.48) > 0.9);
    assert.ok(Math.abs(pumpLevelAt(curve, 3) - 1) < 1e-9);
    assert.deepEqual(pumpCurve(hits, 0, 1, 0.34), []);
    // A soft hit dips less, a shallow track less again.
    assert.ok(pumpLevelAt(pumpCurve([{ at: playSeconds(1), vel: 40 }], 6, 1, 0.34), 1) > pumpLevelAt(curve, 1));
    assert.ok(pumpLevelAt(pumpCurve(hits, 6, 0.4, 0.2), 1) > pumpLevelAt(curve, 1));
  });

  it('plays a long air bed as pieces of at most 30 seconds', () => {
    const played = playScore(score([note(0, 'air', 'rain', { dur: 100, midi: 0 })]), identityTimeline(filmSeconds(120)));
    const pieces = bandOf(played.sounds);
    assert.equal(pieces.length, 4);
    assert.deepEqual(pieces.map((heard) => heard.at), [0, 25, 50, 75]);
    assert.ok(pieces.every((heard) => heard.sound.dur === 25));
    assert.deepEqual(pieces.map((heard) => heard.patch.t), [0, 25, 50, 75]);
  });

  it('keeps each track within its budget', () => {
    const many = Array.from({ length: 2000 }, (_, i) => note(i * 0.001, 'drums', 'hat', { midi: 0, dur: 0.2 }));
    const played = playScore(score(many), identityTimeline(filmSeconds(5)));
    // Each weighs 0.2 s + 0.2 against 300 a two-second slot: about 750 fit.
    assert.ok(Math.abs(played.sounds.length - 750) <= 1, String(played.sounds.length));
    assert.ok(BAND_TRACK_NOTES === 20_000);
  });

  it('moves with the timeline like the other sounds', () => {
    const timeline = segmentTimeline([{ film: filmSeconds(0), filmLength: 2, play: playSeconds(0), playLength: 1 }], filmSeconds(2));
    const played = playScore(score([note(1, 'keys', 'rhodes', { dur: 0.5 })]), timeline);
    assert.equal(played.sounds[0]?.at, 0.5);
    assert.equal(played.sounds[0]?.sound.dur, 0.25);
  });
});

describe('the band under narration', () => {
  it('ducks deeper the louder the score is mastered, the more where it already ducks', () => {
    const points = [
      { t: playSeconds(0), v: 1 },
      { t: playSeconds(1), v: 0.5 },
    ];
    assert.deepEqual(deeperDuck(points, -16), points);
    assert.deepEqual(deeperDuck(points, null), points);
    const louder = deeperDuck(points, -10);
    assert.equal(louder[0]!.v, 1);
    assert.ok(Math.abs(louder[1]!.v - 0.5 * Math.pow(10, -6 / 20)) < 1e-9);
    assert.deepEqual(deeperDuck(points, -2), deeperDuck(points, -6));
  });
});

describe('the band’s first loudness guess', () => {
  it('comes from the master’s loudness and gain for a score mostly of band notes, and not otherwise', async () => {
    const { guessScoreGain } = await import('../src/offline.ts');
    const band = playScore(score([note(0, 'keys', 'rhodes'), note(1, 'keys', 'rhodes')], { loudness: -14, gain: -8 }), identityTimeline(filmSeconds(4)));
    assert.ok(Math.abs(guessScoreGain(band)! - Math.pow(10, 7 / 20)) < 1e-9);
    const quiet = playScore(score([note(0, 'keys', 'rhodes')], { loudness: -20, gain: -2 }), identityTimeline(filmSeconds(4)));
    assert.ok(Math.abs(guessScoreGain(quiet)! - Math.pow(10, (7 - 4 - 4) / 20)) < 1e-9);
    assert.equal(guessScoreGain(playScore(score([note(0, 'keys', 'rhodes')]), identityTimeline(filmSeconds(4)))), undefined);
    const old = playScore(score([note(0, '', 'vibes'), note(1, '', 'vibes'), note(2, 'keys', 'rhodes')], { loudness: -14 }), identityTimeline(filmSeconds(4)));
    assert.equal(guessScoreGain(old), undefined);
  });
});
