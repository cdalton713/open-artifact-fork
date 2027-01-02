import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { touchClipboardCommand } from '../src/lib/touch-clipboard.ts';

describe('clipboard keys on an Apple touch device', () => {
  const tablet = { apple: true, touchPoints: 5 };

  it('names the command for ⌘C, ⌘X and ⌘V', () => {
    assert.deepEqual(['c', 'x', 'v', 'z'].map((letter) => touchClipboardCommand(letter, false, tablet)), ['copy', 'cut', 'paste', null]);
  });

  it('leaves desktops, other systems and Control alone', () => {
    assert.equal(touchClipboardCommand('c', false, { apple: true, touchPoints: 0 }), null);
    assert.equal(touchClipboardCommand('c', false, { apple: false, touchPoints: 5 }), null);
    assert.equal(touchClipboardCommand('c', true, tablet), null);
  });
});
