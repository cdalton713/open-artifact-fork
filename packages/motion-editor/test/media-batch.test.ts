import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SCENES, addedMediaRequest, addedMediaWords, placeMediaInRoom, type AddVideoFilm } from '@openartifactsai/motion-core';
import { addedSummary, fitRows, isReady, moveRowUp, rowAside, rowLine, rowRoom, type ListedFile } from '../src/clips/batch-list.ts';
import * as words from '../src/clips/words.ts';
import * as captionWords from '../src/captions/words.ts';

const BLANK: AddVideoFilm = { script: '', scenes: null, moduleCount: 0, assetCount: 0 };
const row = (name: string, more: Partial<ListedFile> = {}): ListedFile => ({
  file: { name },
  kind: 'video',
  seconds: 4,
  start: 0,
  skip: null,
  facts: { duration: 4 },
  desc: '',
  ...more,
});

test('a row says its length, and of how much when only part of the video goes in', () => {
  assert.equal(rowLine(row('a.mp4')), '4 s');
  assert.equal(rowLine(row('a.mp4', { seconds: 2.5, start: 1, facts: { duration: 8 } })), '2.5 s of 8 s');
  assert.equal(rowLine(row('a.mp4', { skip: words.ROW_NOTES.unread })), 'Couldn’t read this file');
  assert.equal(rowLine(row('p.png', { kind: 'photo', facts: null, seconds: 3 })), '3 s');
});

test('a photo with no description says so on its row', () => {
  assert.equal(rowAside(row('p.png', { kind: 'photo', facts: null })), 'No description');
  assert.equal(rowAside(row('p.png', { kind: 'photo', facts: null, desc: 'Our shop' })), null);
  assert.equal(rowAside(row('a.mp4')), null);
});

test('Move up puts a row above the ready row before it, skipping rows that are left out', () => {
  const rows = [row('a'), row('b', { skip: words.LEFT_OUT }), row('c')];
  const moved = moveRowUp(rows, 2)!;
  assert.deepEqual(
    moved.rows.map((each) => each.file.name),
    ['c', 'a', 'b'],
  );
  assert.deepEqual([moved.place, moved.total], [1, 2]);
  assert.equal(moveRowUp(moved.rows, 0), null);
  assert.equal(words.movedTo('c', moved.place, moved.total), 'c moved to 1 of 2');
});

test('the room is shared in order, and a file with none left says why', () => {
  const full: AddVideoFilm = {
    script: '',
    scenes: JSON.stringify({ scenes: Array.from({ length: MAX_SCENES - 1 }, (_, at) => ({ id: `s${at}`, dur: 1 })) }),
    moduleCount: 1,
    assetCount: 0,
  };
  const placed = placeMediaInRoom(
    [
      { length: 3, video: true },
      { length: 3, video: false },
    ],
    full,
  );
  assert.deepEqual(placed, [
    { seconds: 3, block: null },
    { seconds: 0, block: 'scenes' },
  ]);
  const rows = fitRows([row('a'), row('b')], (each) => each.facts?.duration ?? 0, full);
  assert.equal(rows[1]!.skip, 'No room for more scenes');
  assert.equal(isReady(rows[1]!), false);
});

test('a row being trimmed may take what the other ready rows leave', () => {
  const rows = [row('a', { seconds: 50, facts: { duration: 50 } }), row('b', { seconds: 4, facts: { duration: 90 } })];
  assert.equal(rowRoom(rows, 1, BLANK), 60);
  assert.equal(rowRoom([row('p', { kind: 'photo', facts: null })], 0, BLANK), 60);
});

test('what an add of several came to, read out', () => {
  assert.equal(addedSummary({ count: 3, first: 2, skipped: 1, silent: 1, videosOnly: true }), '3 videos added from scene 2, 1 without sound, 1 skipped');
  assert.equal(addedSummary({ count: 2, first: 1, skipped: 0, silent: 0, videosOnly: false }), '2 scenes added from scene 1');
  assert.equal(addedSummary({ count: 1, first: 4, skipped: 1, silent: 0, videosOnly: false }), '1 scene added from scene 4, 1 skipped');
  assert.equal(addedSummary({ count: 0, first: 0, skipped: 2, silent: 0, videosOnly: true }), 'No videos were added.');
  assert.equal(addedSummary({ count: 0, first: 0, skipped: 2, silent: 0, videosOnly: false }), 'Nothing was added.');
  assert.equal(words.nowSeconds('a.mp4', 1), 'a.mp4 is now 1 second');
  assert.equal(words.ROW_NOTES.length, 'Over the 10-hour limit');
});

test('what is asked of the agent after an add names what was added, around it or into the film', () => {
  assert.equal(addedMediaWords('videos', true), 'Make an animation around the videos I added');
  assert.equal(addedMediaWords('photo', false), 'Fit the photo I added into the animation');
  assert.deepEqual(addedMediaRequest('both', 2, 4, false), {
    title: 'Added photos and videos',
    text: 'Fit the photos and videos I added into the animation. They are scenes 2 to 4.',
    context: { scene: 2, last: 4 },
  });
  assert.equal(addedMediaRequest('video', 3, 3, true).text, 'Make an animation around the video I added.');
});

test('a removed video or photo that cannot go back says what ran out, and what to ask for', () => {
  assert.equal(words.noRoomToPutBack('photo', 'scenes', 'the agent'), 'There’s no room to put the photo back. Ask the agent to remove a scene, then undo again.');
  assert.equal(words.noRoomToPutBack('video', 'length', 'Ada'), 'There’s no room to put the video back. Ask Ada to shorten the animation, then undo again.');
  assert.equal(words.noRoomToPutBack('video', 'files', 'Ada'), 'There’s no room to put the video back. Ask Ada to remove files it no longer uses, then undo again.');
  assert.equal(words.putBackGone('photo'), 'Couldn’t put the photo back. You can add it again.');
  assert.match(words.putBackGone('video'), /^The animation has changed since/);
});

test('undoing and redoing a caption change is read out, and the words say why they are off', () => {
  const captions = captionWords;
  assert.deepEqual(captions.CAPTION_STEP_SAYS, { undo: 'Captions undone', redo: 'Captions redone' });
  assert.equal(captions.WORDS_OFF, 'You can change the words once the agent has finished.');
});
