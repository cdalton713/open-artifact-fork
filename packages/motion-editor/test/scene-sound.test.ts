import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  detachClipSound,
  laidSpan,
  playSeconds,
  restoreDetachedSound,
  soundWithLaid,
  type ClipSoundUse,
  type LaidPart,
  type LaidRecord,
} from '@openartifactsai/motion-core';
import { hasSoundRows, sceneAudio, soundOnTimeline } from '../src/laid/scene-sound.ts';
import { updateClipSound, useClipSound } from '../src/stores/clip-sound.ts';

const parts: LaidPart[] = [
  { key: 'intro', label: 'Intro', start: 0, dur: 4 },
  { key: 'rec-abc123', label: 'Screen capture', start: 4, dur: 3 },
];
const empty: LaidRecord = { items: [], mutes: [] };
const clip: ClipSoundUse = { name: 'clip', at: playSeconds(0.5), dur: 3, second: 0.25, loop: false, level: 0.8, rate: 1 };
const screen = { ...clip, name: 'rec-abc123-1.mp4', at: playSeconds(4) };

test('the scene menu mutes each original file once and leaves takes and adjacent clips alone', () => {
  const all = [clip, screen, clip, { ...clip, take: true as const, name: 'take' }, { ...clip, name: 'camera' }];
  assert.deepEqual(sceneAudio(empty, parts, 0, all, true), {
    toggle: { mute: true, assets: ['clip', 'camera'] }, track: null,
  });
  const muted = { ...empty, mutes: [{ scene: 'intro', asset: 'clip' }] };
  assert.deepEqual(sceneAudio(muted, parts, 0, [], true), {
    toggle: { mute: false, assets: ['clip'] }, track: null,
  });
  assert.deepEqual(sceneAudio(muted, parts, 1, all, false), {
    toggle: { mute: true, assets: [screen.name] }, track: null,
  });
});

test('a recording can be split off, then restored through its original scene without unmuting it twice', () => {
  const { track } = sceneAudio(empty, parts, 1, [clip, screen], true);
  assert.ok(track && 'row' in track);
  assert.equal(track.blocker, null);
  assert.deepEqual(track.row.source, {
    asset: screen.name, scene: 'rec-abc123', at: 0, dur: 3, from: 0.25, label: 'Screen capture', level: 0.8,
  });
  const { record } = detachClipSound(empty, track.row.source);
  assert.deepEqual(sceneAudio(record, parts, 1, [clip, screen], true), {
    toggle: null, track: { restore: record.items[0] },
  });
  assert.equal(soundOnTimeline(record.items[0]!, false), true);
  const loose = { ...record.items[0]! };
  delete loose.of;
  assert.equal(soundOnTimeline(loose, false), false);
  assert.equal(soundOnTimeline(loose, true), true);
});

test('retiming and repeated or extended playback prevent detaching one uninterrupted sound', () => {
  const block = (clips: ClipSoundUse[], retimed = false) => {
    const { track } = sceneAudio(empty, parts, 0, clips, true, retimed);
    assert.ok(track && 'row' in track);
    return track.blocker;
  };
  assert.equal(block([clip], true), 'speed');
  assert.equal(block([{ ...clip, rate: 2 }]), 'speed');
  assert.equal(sceneAudio(empty, parts, 0, [clip, clip], true).track, null);
  assert.equal(block([{ ...clip, loop: true }]), 'loop');
  assert.equal(block([{ ...clip, dur: 5 }]), 'loop');
  assert.equal(block([{ ...clip, second: 1e6 }]), 'offset');
});

test('sound rows can appear while editing with the full timeline switched off', () => {
  const flags = { timelineRows: false, detachRows: true };
  assert.ok(hasSoundRows(flags, true));
  assert.ok(!hasSoundRows(flags, false));
  assert.ok(!hasSoundRows({ ...flags, detachRows: false }, true));
  assert.ok(hasSoundRows({ timelineRows: true, detachRows: false }, false));
});

test('silent files are omitted whether the decoder or the stage finishes first', () => {
  const reset = () => useClipSound.setState(useClipSound.getInitialState(), true);
  for (const first of [true, false]) {
    reset();
    const hide = () => updateClipSound({ silent: new Set([clip.name]) });
    if (first) hide();
    updateClipSound({ original: [clip, screen] });
    if (!first) hide();
    assert.deepEqual(useClipSound.getState().own, [screen]);
    updateClipSound({ silent: new Set() });
    assert.deepEqual(useClipSound.getState().own, [clip, screen]);
  }
  reset();
});

test('both cuts of the clip detach and restore together, even across other scenes and a trim', () => {
  const middle = { key: 'card', start: 1, dur: 2 };
  const split: LaidPart[] = [
    { key: 'end-piece', start: 0, dur: 1, split: { of: 'intro', from: 2, was: 4, length: 1, trim: { from: 1, was: 2 } } },
    middle,
    { key: 'intro', start: 3, dur: 2, split: { of: 'intro', from: 0, was: 4, length: 2 } },
  ];
  const tail = { ...clip, at: playSeconds(0), dur: 1, second: 3 };
  const head = { ...clip, at: playSeconds(3), dur: 2, second: 0 };
  const uses = [tail, head];
  const { track } = sceneAudio(empty, split, 0, uses, true);
  assert.ok(track && 'row' in track && !track.blocker);
  const { record, id } = detachClipSound(empty, track.row.source);
  assert.deepEqual(record.mutes, [{ scene: 'intro', asset: 'clip' }]);
  assert.deepEqual(record.items.map((item) => item.at), [3, 0]);
  assert.deepEqual(record.items.map((item) => laidSpan(item, split)?.start), [0, 3]);
  assert.deepEqual(record.items.map((item) => laidSpan(item, parts)?.start), [3, 0]);
  assert.deepEqual(soundWithLaid(uses, record, split, []), []);
  assert.deepEqual(sceneAudio(record, split, 2, uses, true).track, { restore: record.items[0] });
  assert.deepEqual(restoreDetachedSound(record, id, split), empty);
  const slow = sceneAudio(empty, split, 0, [tail, { ...head, rate: 0.5 }], true);
  assert.ok(slow.track && 'row' in slow.track);
  assert.equal(slow.track.blocker, 'speed');
});
