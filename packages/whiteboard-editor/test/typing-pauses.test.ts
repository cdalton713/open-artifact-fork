import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { startsEmptyLine } from '../src/elements/typing-pauses.ts';

const caretIn = (names: readonly string[], anchorOffset: number) => ({ anchorNode: { childNodes: names.map((nodeName) => ({ nodeName })) }, anchorOffset });

const typing = { type: 'beforeinput', inputType: 'insertText' };

describe('startsEmptyLine', () => {
  it('is the first character or composition before the break of an empty line', () => {
    assert.equal(startsEmptyLine(typing, caretIn(['BR'], 0)), true);
    assert.equal(startsEmptyLine({ type: 'compositionstart' }, caretIn(['BR'], 0)), true);
    assert.equal(startsEmptyLine(typing, caretIn(['#text', 'BR', 'BR'], 2)), true);
  });

  it('is not typing among words', () => {
    assert.equal(startsEmptyLine(typing, caretIn(['#text'], 0)), false);
    assert.equal(startsEmptyLine(typing, caretIn([], 2)), false);
    assert.equal(startsEmptyLine(typing, { anchorNode: null, anchorOffset: 0 }), false);
    assert.equal(startsEmptyLine(typing, null), false);
  });

  it('is no other edit of an empty line', () => {
    for (const inputType of ['deleteContentBackward', 'insertParagraph', 'insertFromPaste']) {
      assert.equal(startsEmptyLine({ type: 'beforeinput', inputType }, caretIn(['BR'], 0)), false, inputType);
    }
  });
});
