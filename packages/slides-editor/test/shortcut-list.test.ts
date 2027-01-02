import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shortcutGroups } from '../src/lib/shortcut-list.ts';

const rowsOf = (name: string, apple: boolean) =>
  shortcutGroups({ readOnly: false, comments: false, singleKeys: true, apple }).find((group) => group.name === name)!.rows;

describe('the shortcut list', () => {
  it('lists the text keys that work on a selected box under Text', () => {
    const labels = rowsOf('Text', true).map((row) => row.label);
    assert.deepEqual(labels.slice(-6), ['Numbered list', 'Center text', 'Align text right', 'Justify text', 'Bigger text', 'Smaller text']);
    assert.deepEqual(rowsOf('While typing', true).map((row) => row.label), ['Align text left', 'Indent list item', 'Outdent list item', 'Move between cells']);
    assert.equal(rowsOf('Objects', true)[1]!.label, 'Paste to replace');
  });

  it('adds Alt+Shift+5 off Apple platforms', () => {
    const strike = (apple: boolean) => rowsOf('Text', apple).find((row) => row.label === 'Strikethrough')!.keys.length;
    assert.equal(strike(true), 1);
    assert.equal(strike(false), 2);
  });
});
