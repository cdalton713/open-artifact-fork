import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { StagePresses, type StagePress } from '../src/components/stage/last-press.ts';

const press = (patch: Partial<StagePress<string>> = {}): StagePress<string> => ({ x: 100, y: 100, at: 0, pointer: 'mouse', onHandle: false, editing: null, ...patch });

function after(...presses: Partial<StagePress<string>>[]): StagePresses<string> {
  const log = new StagePresses<string>();
  for (const patch of presses) log.add(press(patch));
  return log;
}

describe('a press that repeats the one before it', () => {
  it('is on the same spot, soon, with a mouse', () => {
    assert.equal(after({}).repeats(), false);
    assert.equal(after({}, { at: 500, x: 104 }).repeats(), true);
    assert.equal(after({}, { at: 501 }).repeats(), false);
    assert.equal(after({}, { at: 200, x: 104, y: 101 }).repeats(), false);
    assert.equal(after({}, { at: 200, pointer: 'touch' }).repeats(), false);
    assert.equal(after({}, { at: 200, pointer: 'pen' }).repeats(), false);
  });

  it('opens once', () => {
    const log = after({}, { at: 200 });
    log.open();
    assert.equal(log.opened, true);
    log.add(press({ at: 300 }));
    assert.equal(log.opened, false);
  });
});

describe('a second press on a resize handle', () => {
  it('is about where the first one landed', () => {
    assert.deepEqual(after({ x: 7 }, { at: 200, x: 8, onHandle: true }).origin()?.x, 7);
    assert.equal(after({ onHandle: true }, { at: 200, onHandle: true }).origin(), null);
    assert.equal(after({}, { at: 200 }).origin(), null);
  });
});

describe('a tap that closes the text the tap before it opened', () => {
  const touch = { pointer: 'touch' };
  it('gives it back, on a phone, the first time only', () => {
    assert.equal(after(touch, { ...touch, at: 200, editing: 'a' }).closedByTap(true, 300), 'a');
    assert.equal(after(touch, { ...touch, at: 200, editing: 'a' }).closedByTap(false, 300), null);
    assert.equal(after(touch, { at: 200, editing: 'a' }).closedByTap(true, 300), null);
    assert.equal(after({ ...touch, editing: 'a' }, { ...touch, at: 200, editing: 'a' }).closedByTap(true, 300), null);
    assert.equal(after(touch, touch).closedByTap(true, 300), null);
    assert.equal(after(touch, { ...touch, at: 200, editing: 'a' }).closedByTap(true, 701), null);
  });
});
