import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resumePlace } from '../src/app/resume-model.ts';
import { matchingSelection, textToResume, type FocusedText } from '../src/text/restart-model.ts';

const edit: FocusedText = {
  id: 'departure:gate', kind: 'word', picture: true, inactive: false, original: 'Boarding', value: 'Wait   here',
  start: 1, end: 5, backward: true,
};
const place = {
  version: null, ratio: null, grid: false, panel: null, focus: null, time: 6.3, playing: false, muted: true, zoom: 1,
  offset: 0, at: 1000, edit,
};
const read = (patch: Record<string, unknown>, now = 1001) => resumePlace(JSON.stringify({ ...place, ...patch }), now);

test('only a fresh, focused and paused picture may reopen an edit', () => {
  assert.deepEqual(read({}), place);
  assert.deepEqual(read({}, 11000)?.edit, edit);
  assert.equal(read({}, 11001)?.edit, undefined);
  assert.equal(read({}, 11001)?.time, place.time);
  for (const patch of [{ grid: true }, { playing: true }, { focus: 'Play' }, { edit: { ...edit, inactive: true } }])
    assert.equal(read(patch)?.edit, undefined);
});

test('bad text metadata cannot invalidate playback or select an unrelated field', () => {
  for (const patch of [
    { id: '' }, { id: 32 }, { kind: 'input' }, { kind: 'password' }, { value: 'z'.repeat(2001) },
    { value: {} }, { start: -1 }, { start: 0.5 }, { start: 9 }, { end: 99 }, { backward: 0 }, { inactive: null },
  ]) {
    const restored = read({ edit: { ...edit, ...patch } });
    assert.equal(restored?.time, place.time);
    assert.equal(restored?.edit, undefined);
  }
});

test('a Properties draft may settle without taking the focus, only within an open panel', () => {
  const draft = { ...edit, picture: false, inactive: true };
  assert.deepEqual(read({ panel: 'tweaks', edit: draft })?.edit, draft);
  assert.equal(read({ edit: draft })?.edit, undefined);
  assert.equal(textToResume({ ...draft, value: edit.original }), undefined);
});

test('recognized saved forms retain the raw field selection while edits made elsewhere win', () => {
  for (const current of [edit.original, edit.value, 'Wait here'])
    assert.deepEqual(matchingSelection(edit, current), { value: edit.value, start: 1, end: 5, backward: true });
  assert.equal(matchingSelection(edit, 'Another gate'), null);
  assert.equal(matchingSelection({ ...edit, value: 'He said "go"' }, 'He said \u201cgo\u201d')?.value, 'He said "go"');
  const title = { ...edit, kind: 'title' } as const;
  assert.equal(matchingSelection(title, 'Wait here')?.value, edit.value);
  assert.deepEqual(matchingSelection({ ...title, original: 'Go', value: '     ' }, 'Go'), {
    value: 'Go', start: 1, end: 2, backward: true,
  });
});
