import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filmSeconds } from '@openartifactsai/motion-core';
import { listPlaceAfterMove, playedEntrance, sceneDone } from '../src/timeline/timeline-math.ts';
import { voiceAlongMove } from '../src/timeline/move-voice.ts';
import { narrationAts } from '../src/voiceover/narration-code.ts';

describe('moving a scene', () => {
  it('keeps a scene cut in parts whole: a drop between them goes to its near edge', () => {
    const parts = [
      { key: 'intro' },
      { key: 'pour', piece: { of: 'pour', from: filmSeconds(0), was: filmSeconds(6) } },
      { key: 'pour-part2', piece: { of: 'pour', from: filmSeconds(2.5), was: filmSeconds(6) } },
      { key: 'bell' },
    ];
    const listed = [{ id: 'intro' }, { id: 'pour' }, { id: 'bell' }];
    assert.equal(listPlaceAfterMove(parts, 0, 1, listed), 1, 'going later, after the last part');
    assert.equal(listPlaceAfterMove(parts, 3, 2, listed), 1, 'going earlier, before the first');
    assert.equal(listPlaceAfterMove(parts, 0, 3, listed), 2, 'to the end');
  });

  const scenes = [
    { id: 'a', dur: 2 },
    { id: 'b', dur: 3 },
    { id: 'c', dur: 2 },
  ];

  it('takes a line inside a scene that shifts along, rewriting its number', () => {
    const along = voiceAlongMove(scenes, ['b', 'a', 'c'], [{ audio: 'one.mp3', at: '2.5', dur: 1 }], true);
    assert.deepEqual(along, { changes: [{ audio: 'one.mp3', was: '2.5', now: '0.5' }] });
  });

  it('leaves a line timed from its scene’s start, and one outside the shift', () => {
    const lines = [
      { audio: 'one.mp3', at: 'T.b + 0.5', dur: 1 },
      { audio: 'two.mp3', at: '5.5', dur: 1 },
      { audio: 'three.mp3', at: undefined, dur: 1 },
    ];
    assert.deepEqual(voiceAlongMove(scenes, ['b', 'a', 'c'], lines, true), { changes: [] });
  });

  it('refuses a line across a cut the move changes, and code it cannot rewrite', () => {
    assert.deepEqual(voiceAlongMove(scenes, ['b', 'a', 'c'], [{ audio: 'one.mp3', at: '1.5', dur: 1 }], true), { why: 'voice' });
    assert.deepEqual(voiceAlongMove(scenes, ['b', 'a', 'c'], [{ audio: 'one.mp3', at: 'start + 1', dur: 1 }], true), { why: 'unread' });
    assert.deepEqual(voiceAlongMove(scenes, ['b', 'a', 'c'], null, true), { why: 'unread' }, 'narration code in another form');
    assert.deepEqual(voiceAlongMove(scenes, ['b', 'a', 'c'], null, false), { changes: [] }, 'no narration');
  });

  it('keeps a line with no recording with its scene, and leaves one timed by a number to the agent', () => {
    assert.deepEqual(voiceAlongMove(scenes, ['b', 'a', 'c'], [{ audio: null, at: 'T.b + 0.5', dur: 1 }], true), { changes: [] });
    assert.deepEqual(voiceAlongMove(scenes, ['b', 'a', 'c'], [{ audio: null, at: '5.5', dur: 1 }], true), { changes: [] });
    assert.deepEqual(voiceAlongMove(scenes, ['b', 'a', 'c'], [{ audio: null, at: '2.5', dur: 1 }], true), { why: 'unread' });
  });

  it('reads each line’s at code and length from plain narration code', () => {
    const module = 'kit.narration((T) => ({ lines: [{ text: "Hi", audio: "hi.mp3", dur: 1.2, at: T.b + 0.5 }, { text: "Bye", audio: "bye.mp3", dur: 2 }] }));';
    const lines = narrationAts({ script: 'window.CUT = kit.scenes();', modules: [{ name: 'narration.js', kind: 'js', text: module }] });
    assert.deepEqual(lines, [
      { audio: 'hi.mp3', at: 'T.b + 0.5', dur: 1.2 },
      { audio: 'bye.mp3', at: undefined, dur: 2 },
    ]);
  });

  it('marks an entrance only between two finished scenes, as long as it plays', () => {
    const builds = [
      { id: 'a', state: 'final' },
      { id: 'b', state: 'rough' },
    ];
    assert.equal(sceneDone(builds, 'a'), true);
    assert.equal(sceneDone(builds, 'b'), false);
    assert.equal(sceneDone(builds, 'c'), true, 'not reported: done');
    assert.equal(sceneDone(null, 'b'), true, 'a film not made scene by scene');
    assert.equal(playedEntrance(0.6, 2, 4), 1.2, 'played at half speed, it takes twice as long');
    assert.equal(playedEntrance(0.6, 0, 4), 0.6);
  });
});
