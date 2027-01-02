import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cueFitsFile, cuePitchLimit, moveLaidStart, laidDurationLimit, soundFilename, soundStem, scoreUsesSound, pitchFile, parseFilmAsset, type LaidItem } from '../src/index.ts';

test('sound file names stay within the asset namespace when imports collide', () => {
  const used = new Set<string>();
  for (const file of ['H\u00e9llo.wav', 'Hello.m4a', '\u4f60\u597d.aiff', '-.aac', 'A'.repeat(40) + '.MP3', 'A'.repeat(39) + '.mp3']) {
    const name = soundFilename(file, used);
    assert.ok(soundStem(name));
    assert.ok(name.length <= 40);
    used.add(name);
  }
  assert.equal(used.size, 6);
  assert.ok(used.has('hello-2.sound.mp4'));
  assert.ok(used.has('sound-2.sound.mp4'));
  assert.equal(soundStem('video.mp4'), null);
  assert.equal(soundStem('a/b.sound.mp4'), null);
  const file = { ref: '/_blob/' + '3'.repeat(32), mime: 'video/mp4', dur: 2.41 };
  assert.equal(parseFilmAsset('bell.sound.mp4', file)?.dur, 2.41);
  assert.equal(parseFilmAsset('bell.sound.mp4', { ...file, dur: -1 })?.dur, undefined);
});

test('a trim uses source seconds even with an octave shift and a cut at the head', () => {
  const item: LaidItem = { kind: 'sound', id: 'a', asset: 'bell.sound.mp4', scene: 'a', at: 1, dur: 4, from: 1 };
  const up = pitchFile(item, 12);
  assert.equal(up.dur, 2);
  const parts = [{ key: 'a', start: 0, dur: 8 }];
  const cut = moveLaidStart(up, parts, 1.1);
  assert.equal(cut.from, 1.2);
  assert.equal(cut.dur, 1.9);
  assert.equal(laidDurationLimit(cut, 5), 1.9);
  const reset = moveLaidStart(cut, parts, 0);
  assert.equal(reset.from, 0);
  assert.equal(reset.at, 0.5);
  assert.equal(reset.dur, 2.5);
  const down = pitchFile(reset, -12);
  assert.equal(down.dur, 10);
  assert.equal(pitchFile(down, 0).pitch, undefined);
  assert.equal(pitchFile({ ...up, of: 'a' }, 0).pitch, 12);
});

test('sound references protect literal names, expressions and template keys from deletion', () => {
  const used = (code: string): boolean => scoreUsesSound(code, 'dash.sound.mp4');
  assert.equal(used("S.fx('@DASH', 1)"), true);
  assert.equal(used('S.ticks([1], { name: `@${button}` })'), true);
  assert.equal(used("S.fx(('@' ) + sample, 1)"), true);
  assert.equal(used("S.fx('@dash-end', 1)"), false);
  assert.equal(used("const x = '@' + id;"), false);
  assert.equal(scoreUsesSound("S.fx('@DASH', 0)", 'dash.mp4'), false);
});

test('a recut cue can only switch or rise if the new file still has a full second after the offset', () => {
  assert.equal(cueFitsFile(2, 3, 0), true);
  assert.equal(cueFitsFile(2, 2.9999, 0), false);
  assert.equal(cueFitsFile(2, undefined, 0), false);
  assert.equal(cueFitsFile(0, undefined, 12), true);
  assert.equal(cuePitchLimit(2, 4, 0), 4);
  assert.equal(cuePitchLimit(2, 4, 6), 6);
  assert.equal(cuePitchLimit(0, 0.2, 0), 12);
  assert.equal(cuePitchLimit(2, undefined, -8), -8);
  assert.equal(cueFitsFile(999, 361, 0), true);
});
