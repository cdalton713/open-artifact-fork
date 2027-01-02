import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { layOutNotes } from '../src/services/export/notes-pages.ts';

const room = { width: 40, firstLines: 9, perPage: 18, maxPages: 25 };
const width = (text: string): number => text.length;
const numbered = (count: number): string => Array.from({ length: count }, (_, i) => `Line ${i + 1}`).join('\n');
const EVERY_LINE = 9 + 24 * 18;

describe('speaker notes on pages', () => {
  it('stops at 25 pages', () => {
    const { pages, cut } = layOutNotes(numbered(1300), room, width);
    assert.equal(pages.length, 25);
    assert.equal(cut, true);
    assert.equal(pages[24]!.scale, 0.6);
    assert.equal(pages[24]!.lines.length, 30);
    assert.equal(pages[24]!.lines[0], `Line ${EVERY_LINE - 17}`);
  });

  it('says nothing of notes that fill the 25 pages', () => {
    const { pages, cut } = layOutNotes(numbered(EVERY_LINE), room, width);
    assert.equal(pages.length, 25);
    assert.equal(cut, false);
    assert.ok(pages.every((page) => page.scale === 1));
  });

  it('sets the last page smaller to take what is left', () => {
    const { pages, cut } = layOutNotes(numbered(EVERY_LINE + 2), room, width);
    assert.equal(cut, true);
    assert.equal(pages[24]!.lines.at(-1), `Line ${EVERY_LINE + 2}`);
    assert.ok(pages[24]!.scale >= 0.85);
  });

  it('wraps the smaller text again, from where the page before it stopped', () => {
    const text = 'one two three four five six seven eight nine ten';
    const { pages } = layOutNotes(text, { width: 13, firstLines: 1, perPage: 2, maxPages: 2 }, width);
    assert.deepEqual(pages[0], { lines: ['one two three'], scale: 1 });
    assert.equal(pages[1]!.lines.join(' '), 'four five six seven eight nine ten');
    assert.ok(pages[1]!.scale < 1);
  });

  it('keeps blank lines and repeated words in place', () => {
    const { pages } = layOutNotes('a\n\na\na\n\na\na\na', { width: 5, firstLines: 3, perPage: 3, maxPages: 2 }, width);
    assert.deepEqual(pages[0]!.lines, ['a', '', 'a']);
    assert.deepEqual(pages[1]!.lines, ['a', '', 'a', 'a', 'a']);
    assert.equal(pages[1]!.scale.toFixed(2), '0.60');
  });
});
