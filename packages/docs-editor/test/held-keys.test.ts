import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type HeldPress, heldAct, heldWords } from '../src/editor/held-words.ts';

const press = (key: string, more: Partial<HeldPress> = {}): HeldPress => ({
  key,
  code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key,
  keyCode: 0,
  isComposing: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...more,
});

describe('keys pressed before a comment or link box can take them', () => {
  it('leaves letters, Backspace, the arrows, undo and the clipboard to the field', () => {
    for (const key of ['a', 'A', 'é', '你', ' ', 'Backspace', 'Delete', 'ArrowLeft', 'Home', 'End', 'F5']) assert.equal(heldAct(press(key), true), 'types', key);
    for (const key of ['a', 'c', 'v', 'x', 'z']) {
      assert.equal(heldAct(press(key, { metaKey: true }), true), 'types', `⌘${key}`);
      assert.equal(heldAct(press(key, { ctrlKey: true }), false), 'types', `Ctrl+${key}`);
    }
    assert.equal(heldAct(press('Z', { metaKey: true, shiftKey: true }), true), 'types');
  });

  it('takes Enter for sending, and a line break for a space', () => {
    assert.equal(heldAct(press('Enter'), true), 'enter');
    assert.equal(heldAct(press('Enter', { metaKey: true }), true), 'enter');
    assert.equal(heldAct(press('Enter', { shiftKey: true }), true), 'space');
    assert.equal(heldAct(press('Enter', { altKey: true }), false), 'space');
  });

  it('leaves a word being composed alone, its Enter too', () => {
    assert.equal(heldAct(press('Enter', { isComposing: true }), true), 'types');
    assert.equal(heldAct(press('Enter', { keyCode: 229 }), true), 'types');
    assert.equal(heldAct(press('Escape', { isComposing: true }), true), 'types');
  });

  it('knows the format keys, by the platform and by where the key is', () => {
    for (const key of ['b', 'e', 'i', 'u']) {
      assert.equal(heldAct(press(key, { metaKey: true }), true), 'format', `⌘${key}`);
      assert.equal(heldAct(press(key, { ctrlKey: true }), false), 'format', `Ctrl+${key}`);
    }
    assert.equal(heldAct(press('и', { code: 'KeyB', metaKey: true }), true), 'format');
    // ⌃B and ⌃E move the cursor on Apple platforms.
    assert.equal(heldAct(press('b', { ctrlKey: true }), true), 'types');
    assert.equal(heldAct(press('b', { metaKey: true, shiftKey: true }), true), 'types');
  });

  it('knows the keys of the two boxes, and those that give one up', () => {
    assert.equal(heldAct(press('k', { metaKey: true }), true), 'link');
    assert.equal(heldAct(press('k', { ctrlKey: true }), false), 'link');
    assert.equal(heldAct(press('µ', { code: 'KeyM', metaKey: true, altKey: true }), true), 'comment');
    assert.equal(heldAct(press('m', { ctrlKey: true, altKey: true }), false), 'comment');
    assert.equal(heldAct(press('Escape'), true), 'leave');
    assert.equal(heldAct(press('Tab'), true), 'leave');
    assert.equal(heldAct(press('Meta', { metaKey: true }), true), 'alone');
  });
});

describe('the words a box gets', () => {
  const field = (value: string, more: { start?: number; end?: number; entered?: boolean } = {}) => ({ value, start: value.length, end: value.length, entered: false, ...more });

  it('come as typed, with the selection', () => {
    assert.deepEqual(heldWords(field('abd e'), 'comment'), { text: 'abd e', start: 5, end: 5, sends: false });
    assert.deepEqual(heldWords(field('two  spaces', { start: 0, end: 3 }), 'comment'), { text: 'two  spaces', start: 0, end: 3, sends: false });
  });

  it('are on one line, whatever was pasted', () => {
    assert.deepEqual(heldWords(field('one\r\n\r\n\ttwo\nthree'), 'comment'), { text: 'one two three', start: 13, end: 13, sends: false });
    assert.deepEqual(heldWords(field('one\n\ntwo', { start: 5, end: 8 }), 'comment'), { text: 'one two', start: 4, end: 7, sends: false });
  });

  it('are sent when Enter came last', () => {
    assert.equal(heldWords(field('done', { entered: true }), 'comment').sends, true);
    assert.equal(heldWords(field('done'), 'comment').sends, false);
    assert.equal(heldWords(field('  ', { entered: true }), 'comment').sends, false);
  });

  it('wait for the person where Enter could mean something else', () => {
    assert.equal(heldWords(field('ask @an', { entered: true }), 'comment').sends, false);
    assert.equal(heldWords(field('a@b.example', { entered: true }), 'comment').sends, true);
    assert.equal(heldWords(field('example.com/a', { entered: true }), 'link').sends, true);
    assert.equal(heldWords(field('some words', { entered: true }), 'link').sends, false);
  });
});
