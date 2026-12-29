import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_TEXT_CHARS } from '@openartifactsai/whiteboard-core';
import { canReplaceContent, inheritTextStyle } from '../src/elements/replacement.ts';

describe('pasting new content in an existing item', () => {
  it('accepts all pairs of text items and otherwise requires a shared kind', () => {
    for (const type of ['note', 'shape', 'text']) {
      assert.equal(canReplaceContent({ type }, { type: 'text' }), true);
      assert.equal(canReplaceContent({ type: 'note' }, { type }), true);
      assert.equal(canReplaceContent({ type }, { type: 'arrow' }), false);
    }
    assert.equal(canReplaceContent({ type: 'image' }, { type: 'image' }), true);
    assert.equal(canReplaceContent({ type: 'image' }, { type: 'table' }), false);
  });

  it('uses a consistent list kind and marks shared by every visible word', () => {
    assert.equal(inheritTextStyle('wind\n\nsun', '3. ***map***\n4. **key**'), '1. **wind**\n\n2. **sun**');
    assert.equal(inheritTextStyle('sky\nrain', '- ~~west~~'), '- ~~sky~~\n- ~~rain~~');
    assert.equal(inheritTextStyle('1. winter\n- fall', '- ice'), '1. winter\n- fall');
    assert.equal(inheritTextStyle('noon', '- day\n1. night'), 'noon');
    assert.equal(inheritTextStyle('*cool* breeze', '*sea*'), '*cool breeze*');
    assert.equal(inheritTextStyle('<u>~~river~~</u>', '~~lake~~'), '~~<u>river</u>~~');
    assert.equal(inheritTextStyle('oak', '<u>elm</u>'), '<u>oak</u>');
    assert.equal(inheritTextStyle('lake `depth`', '*bay*'), '*lake* `depth`');
  });

  it('keeps every character if the next mark or list would exceed the text limit', () => {
    const text = '\u{1f332}'.repeat(MAX_TEXT_CHARS - 3);
    assert.equal(inheritTextStyle(text, '- **forest**'), '- ' + text);
    assert.equal(inheritTextStyle(text, '***forest***'), '*' + text + '*');
    assert.equal(inheritTextStyle(text + ' path', '1. forest'), text + ' path');
  });
});
