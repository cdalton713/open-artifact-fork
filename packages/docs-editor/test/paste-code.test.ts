import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emojiOf, joinedCode, PASTED_CODE_MAX } from '../src/paste/code.ts';

describe('code pasted with a line in each box', () => {
  it('is joined line by line, the spaces each starts with kept and empty boxes left out', () => {
    assert.equal(joinedCode(['def f():', '    return 1']), 'def f():\n    return 1');
    assert.equal(joinedCode(['a\n', '', '\tb\r\n', '\n', 'c']), 'a\n\tb\n\nc');
  });

  it('stays as it came with one line only, or with a box that is more than a line', () => {
    assert.equal(joinedCode(['a']), null);
    assert.equal(joinedCode(['a', '', '']), null);
    assert.equal(joinedCode(['a', null, 'b']), null);
  });

  it('is not joined over 24 KB', () => {
    assert.equal(PASTED_CODE_MAX, 24 * 1024);
    // The block is saved as a string of JSON: two quotes, and two characters for a new line.
    const fits = ['x'.repeat(PASTED_CODE_MAX - 5), 'y'];
    assert.equal(joinedCode(fits)?.length, PASTED_CODE_MAX - 3);
    assert.equal(joinedCode([`${fits[0]}x`, 'y']), null);
    assert.equal(joinedCode(['é'.repeat(PASTED_CODE_MAX / 2), 'y']), null);
  });
});

describe('pictures that stand for an emoji', () => {
  const picture = (alt: string, width: string | null, height: string | null, named = false) => emojiOf({ alt, sizes: [[width], [height]], named });

  it('are read as the emoji, up to 72 pixels', () => {
    assert.equal(picture('😀', '20', '20'), '😀');
    assert.equal(picture(' 👩\u200d👩\u200d👧 ', '72px', '54pt'), '👩\u200d👩\u200d👧');
    assert.equal(picture('🇫🇷', '1.5em', '1.5em'), '🇫🇷');
    assert.equal(picture('1️⃣', '1rem', '1rem'), '1️⃣');
    assert.equal(picture('😀', '73', '20'), null);
    assert.equal(picture('😀', '20', '55pt'), null);
    assert.equal(picture('😀', '5em', null, true), null);
  });

  it('need both sizes, or a name that says emoji', () => {
    assert.equal(picture('😀', '20', null), null);
    assert.equal(picture('😀', null, null, true), '😀');
    assert.equal(picture('😀', '100%', null, true), '😀');
  });

  it('take the size a style gives first, then the one the tag gives', () => {
    assert.equal(emojiOf({ alt: '😀', sizes: [['100%', '90'], ['20px', null]], named: true }), null);
    assert.equal(emojiOf({ alt: '😀', sizes: [['20px', '512'], ['20px', '512']], named: false }), '😀');
  });

  it('are one emoji and nothing else', () => {
    for (const alt of ['', 'smile', '😀😀', '😀 hi', '1', '#']) assert.equal(picture(alt, '20', '20', true), null, alt);
  });
});
