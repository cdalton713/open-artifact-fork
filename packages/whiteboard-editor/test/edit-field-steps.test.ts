import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { followTextFrame, type NoteElement, type StickerElement } from '@openartifactsai/whiteboard-core';
import { adjustFieldStep, fieldStepFits, fieldStepOf, includeRiders, replayFieldStep, withFields } from '../src/lib/edit-field-steps.ts';

const note = (patch: Partial<Omit<NoteElement, 'type'>> = {}): NoteElement => ({ type: 'note', id: 'n', x: 0, y: 0, w: 180, h: 180, color: 'yellow', text: 'Plan', tilt: 0, ...patch }) as NoteElement;

describe('fieldStepOf', () => {
  it('records the fields a change set, before and after', () => {
    const step = fieldStepOf(note(), note({ size: 'large', h: 220 }));
    assert.deepEqual(step, { words: 'Plan', fields: ['h', 'size'], was: { h: 180, size: undefined }, now: { h: 220, size: 'large' } });
  });

  it('leaves changes to the words (typing) and no-ops alone', () => {
    assert.equal(fieldStepOf(note(), note({ text: 'Plans' })), undefined);
    assert.equal(fieldStepOf(note(), note()), undefined);
  });
});

describe('fieldStepFits', () => {
  const step = fieldStepOf(note(), note({ color: 'blue' }))!;

  it('fits while the words and the fields are as the change left them', () => {
    assert.equal(fieldStepFits(step, note({ color: 'blue' }), 'undo'), true);
    assert.equal(fieldStepFits(step, note(), 'redo'), true);
  });

  it('does not fit once the words or the fields moved on', () => {
    assert.equal(fieldStepFits(step, note({ color: 'blue', text: 'Planned' }), 'undo'), false);
    assert.equal(fieldStepFits(step, note({ color: 'green' }), 'undo'), false);
    assert.equal(fieldStepFits(step, note({ color: 'blue' }), 'redo'), false);
  });
});

describe('withFields', () => {
  it('sets fields and takes off the ones set to nothing', () => {
    const big = note({ size: 'large', h: 220 });
    assert.deepEqual(withFields(big, { size: undefined, h: 180 }), note());
    assert.equal('size' in withFields(big, { size: undefined }), false);
  });
});

it('moves a one-sided resize and the attached vote by the remote offset', () => {
  const start = note({ x: 100, y: 120, w: 320, h: 220 });
  const resized = { ...start, x: 70, w: 350 };
  const live = { ...resized, x: 115, y: 187, color: 'purple' } as const;
  const vote: StickerElement = { id: 'v', type: 'sticker', x: 150, y: 200, w: 24, h: 24, glyph: '\u2b50', on: ['n', 100, 120, 150, 200] };
  const left: StickerElement = { ...vote, x: 125, on: ['n', 70, 120, 125, 200] };
  const step = includeRiders(fieldStepOf(start, resized)!, start.id, [start, vote], [resized, left]);
  const shift = followTextFrame(resized, live)!;
  const moved = shift.attached(left);
  const adjusted = adjustFieldStep(step, shift);
  assert.equal(fieldStepFits(adjusted, live, 'undo'), true);
  assert.deepEqual(adjusted.was, { x: 145, w: 320 });
  assert.deepEqual(shift.anchor({ y: 78, h: 262 }), { y: 145, h: 262 });
  const items = [live, moved];
  const restored = replayFieldStep(items, start.id, adjusted, 'undo');
  assert.deepEqual(restored, [{ ...live, x: 145, w: 320 }, { ...vote, x: 195, y: 267, on: ['n', 145, 187, 195, 267] }]);
  assert.deepEqual(replayFieldStep(restored, start.id, adjusted, 'redo'), items);
  const taken = { ...moved, x: 85 };
  assert.equal(replayFieldStep([live, taken], start.id, adjusted, 'undo')[1], taken);
});
