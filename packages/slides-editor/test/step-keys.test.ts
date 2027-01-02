import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isWorkKey, stepKeyAct, type StepField, type StepKeyPress } from '../src/lib/step-keys.ts';

const press = (key: string, held: Partial<StepKeyPress> = {}): StepKeyPress => ({
  key, code: '', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, isComposing: false, keyCode: 0, ...held,
});
const does = (event: StepKeyPress, field: Partial<StepField> = {}): string => {
  const act = stepKeyAct(event, { words: 'One', typed: false, under: 0, entered: true, ...field });
  if (!act) return 'nothing';
  return act.does === 'edit' ? act.move : act.does === 'go' ? `go ${act.by}` : act.does;
};

describe('the keys of a step field', () => {
  it('adds, moves and walks the steps', () => {
    assert.equal(does(press('Enter')), 'add');
    assert.equal(does(press('Tab')), 'indent');
    assert.equal(does(press('Tab', { shiftKey: true })), 'outdent');
    assert.equal(does(press('ArrowUp', { altKey: true })), 'earlier');
    assert.equal(does(press('ArrowDown', { altKey: true })), 'later');
    assert.equal(does(press('ArrowUp')), 'go -1');
    assert.equal(does(press('ArrowDown')), 'go 1');
  });

  it('leaves the keys of an input method alone', () => {
    for (const key of ['Enter', 'Tab', 'Escape', 'ArrowDown', 'Backspace']) {
      assert.equal(does(press(key, { isComposing: true }), { words: '' }), 'nothing');
      assert.equal(does(press(key, { keyCode: 229 }), { words: '' }), 'nothing');
    }
  });

  it('removes an empty step with nothing under it, once per press', () => {
    assert.equal(does(press('Backspace'), { words: '' }), 'remove');
    assert.equal(does(press('Backspace')), 'nothing');
    assert.equal(does(press('Backspace'), { words: '', under: 1 }), 'nothing');
    assert.equal(does(press('Backspace', { repeat: true }), { words: '' }), 'nothing');
  });

  it('lets the save chord through, on any keyboard layout', () => {
    assert.equal(does(press('s', { code: 'KeyS', metaKey: true })), 'save');
    assert.equal(does(press('ы', { code: 'KeyS', ctrlKey: true })), 'save');
    assert.equal(does(press('s', { code: 'KeyS', metaKey: true, shiftKey: true })), 'nothing');
    assert.equal(does(press('z', { code: 'KeyZ', metaKey: true })), 'nothing');
    assert.equal(does(press('Enter', { metaKey: true })), 'nothing');
  });

  it('gives Tab and Escape back once the person is done with the field', () => {
    assert.equal(does(press('Escape')), 'drop');
    assert.equal(does(press('Escape'), { entered: false, typed: true }), 'drop');
    assert.equal(does(press('Escape', { repeat: true }), { entered: false }), 'drop');
    assert.equal(does(press('Escape'), { entered: false }), 'nothing');
    assert.equal(does(press('Tab'), { entered: false }), 'nothing');
  });

  it('does not take the way through with Tab and Shift+Tab for work', () => {
    assert.deepEqual(['Tab', 'Shift', 'Meta', 'Escape', 'a', 'ArrowLeft'].filter(isWorkKey), ['a', 'ArrowLeft']);
  });
});
