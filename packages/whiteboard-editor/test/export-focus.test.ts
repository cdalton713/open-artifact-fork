import assert from 'node:assert/strict';
import { it } from 'node:test';
import { editingText } from '../src/lib/export-focus.ts';

it('holds the file notice for free text and numeric entry', () => {
  for (const type of ['text', 'search', 'password', 'email', 'number', 'url', 'tel']) {
    const input = { localName: 'input', type };
    assert.ok(editingText(input), type);
    assert.ok(!editingText({ ...input, readOnly: true }), type);
  }
  assert.ok(editingText({ localName: 'textarea' }));
  assert.ok(editingText({ localName: 'div', isContentEditable: true }));
});

it('does not treat pickers, toggles or a read-only text area as typing', () => {
  for (const type of ['checkbox', 'time', 'date', 'range', 'file', 'radio', 'color']) {
    assert.ok(!editingText({ localName: 'input', type }), type);
  }
  assert.ok(!editingText({ localName: 'textarea', readOnly: true }));
  assert.ok(!editingText({ localName: 'span' }));
});
