import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FilmModule } from '@openartifactsai/motion-core';
import { clipCaptionBlock, linesWithin, transcriptLines } from '../src/captions/transcript-lines.ts';
import { findNarrationCode, narrationLineWrite } from '../src/voiceover/narration-code.ts';
import { useWorking } from '../src/stores/working.ts';
import * as words from '../src/captions/words.ts';
import { dropWaitingCaptions, flushWaitingCaptions, useWaitingCaptions, writeWhenFree } from '../src/captions/waiting.ts';

test('a transcript becomes captions on the seconds its stretches were heard', () => {
  const lines = transcriptLines({
    segments: [
      { start: 0.5, end: 2, text: ' The furnace is lit. ' },
      { start: 2, end: 2, text: 'no time' },
      { start: 3, end: 4, text: '   ' },
      { start: 4, end: 6, text: 'Open till half past two.' },
    ],
  });
  assert.deepEqual(lines.map((line) => line.text), ['The furnace is lit.', 'Open till half past two.']);
  assert.equal(lines[0]!.at, 0.5);
  assert.ok(Math.abs(lines[0]!.at + lines[0]!.dur - 2) < 0.01);
  assert.equal(lines[1]!.at, 4);
});

test('captions are cut to the stretch a clip plays, and slivers go', () => {
  const lines = [
    { at: 0, dur: 2, text: 'before' },
    { at: 2, dur: 2, text: 'across' },
    { at: 5.9, dur: 1, text: 'sliver' },
  ];
  assert.deepEqual(linesWithin(lines, 1, 6), [
    { at: 1, dur: 1, text: 'before' },
    { at: 2, dur: 2, text: 'across' },
  ]);
  assert.deepEqual(linesWithin(lines, 7, 9), []);
});

test('a clip is not captioned from its sound while the agent works: its captions could not be kept', () => {
  try {
    useWorking.setState({ activity: 'working' });
    assert.equal(clipCaptionBlock(), words.BUSY);
    useWorking.setState({ activity: 'idle' });
    assert.equal(clipCaptionBlock(), null);
    useWorking.setState({ activity: 'unknown' });
    assert.equal(clipCaptionBlock(), null);
  } finally {
    useWorking.setState({ activity: 'unknown' });
  }
});

test('captions that come back while the agent works are kept, and go in by themselves once it is done', () => {
  const written: string[] = [];
  const blocked = (): string | null => (useWorking.getState().activity === 'working' ? words.BUSY : null);
  try {
    // Free: written at once.
    useWorking.setState({ activity: 'idle' });
    assert.equal(writeWhenFree('scene-a', blocked, () => written.push('a now')), 'written');
    assert.deepEqual(written, ['a now']);
    assert.deepEqual(useWaitingCaptions.getState().keys, []);
    // The agent started while the transcript was made: kept, nothing written, the buttons told.
    useWorking.setState({ activity: 'working' });
    assert.equal(writeWhenFree('scene-a', blocked, () => written.push('a old')), 'kept');
    assert.equal(writeWhenFree('take-b', blocked, () => written.push('b')), 'kept');
    // A newer result for the same scene replaces the older one: one write a scene.
    assert.equal(writeWhenFree('scene-a', blocked, () => written.push('a new')), 'kept');
    assert.deepEqual(written, ['a now']);
    assert.deepEqual([...useWaitingCaptions.getState().keys].sort(), ['scene-a', 'take-b']);
    // Still working (another state change): still kept.
    useWorking.setState({ name: 'Codex' });
    assert.deepEqual(written, ['a now']);
    // Done: both go in, by themselves, and nothing waits.
    useWorking.setState({ activity: 'idle' });
    assert.deepEqual(written, ['a now', 'a new', 'b']);
    assert.deepEqual(useWaitingCaptions.getState().keys, []);
    // Nothing waits: a later change writes nothing again.
    useWorking.setState({ activity: 'working' });
    useWorking.setState({ activity: 'idle' });
    flushWaitingCaptions();
    assert.deepEqual(written, ['a now', 'a new', 'b']);
    // Leaving the page (dropped): lost, never written.
    useWorking.setState({ activity: 'working' });
    writeWhenFree('scene-c', blocked, () => written.push('c'));
    dropWaitingCaptions();
    useWorking.setState({ activity: 'idle' });
    assert.deepEqual(written, ['a now', 'a new', 'b']);
  } finally {
    dropWaitingCaptions();
    useWorking.setState({ activity: 'unknown', name: 'Agent' });
  }
});

test('the waiting captions say whose work they wait for', () => {
  assert.equal(words.captionsWaiting('Codex'), 'Captions ready: they go in once Codex has finished.');
});

const SCENES_ONLY = 'window.CUT = kit.scenes();';
const MODULE_TEXT = `kit.narration((T) => ({
  lines: [
    { at: 1.5, dur: 2, text: "Hello there", audio: "line-1.mp3" },
    { at: T.yard + 0.5, dur: 3, text: 'In the yard', audio: 'line-2.mp3' },
  ],
}));`;
const film = (text = MODULE_TEXT): { script: string; modules: FilmModule[] } => ({
  script: SCENES_ONLY,
  modules: [{ name: 'narration.js', kind: 'js', text }],
});

test('a line recorded again gets its new words and seconds, its start and the other lines kept', () => {
  const write = narrationLineWrite(film(), 'line-2.mp3', 'In the "old" yard\u2028now', 2.345);
  assert.ok(write !== null);
  assert.equal(write.path, 'modules/narration.js');
  const text = (write.data as { text: string }).text;
  assert.ok(text.includes('at: T.yard + 0.5'));
  assert.ok(text.includes('text: "In the \\"old\\" yard\\u2028now"'));
  assert.ok(!text.includes('\u2028'));
  assert.ok(text.includes('{ at: 1.5, dur: 2, text: "Hello there", audio: "line-1.mp3" }'));
  const read = findNarrationCode({ script: SCENES_ONLY, modules: [{ name: 'narration.js', kind: 'js', text }] });
  assert.ok(read !== null);
  assert.deepEqual(read.lines.map((line) => line.audio), ['line-1.mp3', 'line-2.mp3']);
});

test('a line is left to the agent when its take is not said by exactly one plain line', () => {
  assert.equal(narrationLineWrite(film(), 'missing.mp3', 'x', 1), null);
  assert.equal(narrationLineWrite(film(), 'line-1.mp3', 'x', 0), null);
  const twice = MODULE_TEXT.replace("'line-2.mp3'", '"line-1.mp3"');
  assert.equal(narrationLineWrite(film(twice), 'line-1.mp3', 'x', 1), null);
});

test('a narration written in the script is rewritten there', () => {
  const script = `window.CUT = { scenes: [] };\nwindow.CUT.narration = { lines: [ { at: 2, dur: 1, text: "Hi", audio: "hi.mp3" } ] };`;
  const write = narrationLineWrite({ script, modules: [] }, 'hi.mp3', 'Hello', 1.5);
  assert.ok(write !== null);
  assert.equal(write.path, 'film/script');
  assert.ok((write.data as { code: string }).code.includes('{ at: 2, dur: 1.5, text: "Hello", audio: "hi.mp3" }'));
});
