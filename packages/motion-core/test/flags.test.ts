import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_VIDEO_FLAGS, readVideoFlags } from '../src/flags.ts';
import { EXPORT_SETTINGS, SCENE_SETTINGS, TIMELINE_SETTINGS, TOOLBAR_SETTINGS } from '../src/settings.ts';

test('a fresh player shows scene names and leaves optional tools off', () => {
  assert.deepEqual(Object.entries(DEFAULT_VIDEO_FLAGS).filter(([, on]) => on).map(([key]) => key), ['midiExport', 'stageSameOrigin', 'backgroundExport', 'readAhead', 'waitForClips', 'detachRows']);
  assert.equal(TOOLBAR_SETTINGS.floating, true);
  assert.equal(TIMELINE_SETTINGS.cards, 'beside');
  assert.equal(TIMELINE_SETTINGS.rows, false);
  assert.equal(SCENE_SETTINGS.flashCheck, true);
  assert.equal(EXPORT_SETTINGS.captions, true);
});

test('only explicit boolean preferences change the features on the page', () => {
  assert.deepEqual(readVideoFlags('bad input'), DEFAULT_VIDEO_FLAGS);
  const flags = readVideoFlags('{"versions":true,"pages":true,"musicCheck":"on","unrecognized":true}');
  assert.deepEqual(flags, { ...DEFAULT_VIDEO_FLAGS, versions: true, pages: true });
  assert.equal(readVideoFlags(null).versions, false);
});

test('export controls default to on and can be disabled independently', () => {
  const options = readVideoFlags({ export: { background: false, readAhead: 'off' } });
  assert.equal(options.backgroundExport, false);
  assert.equal(options.readAhead, true);
  assert.equal(options.waitForClips, true);
  assert.equal(readVideoFlags({ export: { waitForClips: false } }).waitForClips, false);
  assert.equal(readVideoFlags({ export: { readAhead: false } }).readAhead, false);
  assert.equal(readVideoFlags({ backgroundExport: false }).backgroundExport, false);
});

test('recording enhancement is explicitly enabled for voices', () => {
  assert.equal(readVideoFlags({ recording: { polish: true } }).voicePolish, false);
  assert.equal(readVideoFlags({ recording: { polish: 'on' } }).voicePolish, true);
  assert.equal(readVideoFlags({ voicePolish: true, recording: { polish: 'off' } }).voicePolish, false);
});

test('nested settings leave other timeline rows and recording tools alone', () => {
  const options = readVideoFlags({ timeline: { cards: 'thumbs' }, recording: { enabled: true, clean: 'on' }, effects: { redone: 'on' } });
  assert.deepEqual(options, { ...DEFAULT_VIDEO_FLAGS, timelineThumbs: true, recording: true, voiceCleanup: true, enhancedEffects: true });
  assert.equal(readVideoFlags({ timeline: { cards: 'names' } }).timelineThumbs, false);
  assert.equal(readVideoFlags({ effects: { redone: true } }).enhancedEffects, false);
  assert.equal(readVideoFlags({ recording: { clean: 'on' } }).recording, false);
});

test('video sound can be separated on its own row unless the timeline setting opts out', () => {
  assert.equal(readVideoFlags(null).detachRows, true);
  assert.equal(readVideoFlags({ timeline: { detach: 'off' } }).detachRows, false);
  assert.equal(readVideoFlags({ timeline: { detach: false } }).detachRows, true);
  assert.equal(readVideoFlags({ timeline: { rows: 'on', detach: 'off' } }).timelineRows, true);
  assert.equal(readVideoFlags({ detachRows: false, timeline: { detach: 'on' } }).detachRows, true);
});
