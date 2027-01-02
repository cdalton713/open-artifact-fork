import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { levelScripts } from '../src/raised-text.ts';
import { centeredBaseline, groupLines, type Word } from '../src/text-layer.ts';

/** Words one after another on a line: `^2` raised, `_2` lowered, a space where the source has one. */
function line(...parts: string[]): Word[] {
  let left = 0;
  return parts.map((part) => {
    const shift = part.startsWith('^') ? 'sup' : part.startsWith('_') ? 'sub' : undefined;
    const text = part.slice(shift ? 1 : 0).trimEnd();
    const size = shift ? 15 : 20;
    const top = shift === 'sup' ? 0 : shift === 'sub' ? 12 : 4;
    const width = text.length * 10;
    const word: Word = { text, left, right: left + width, top, bottom: top + size * 1.2, size, space: part.endsWith(' '), block: 1, ...(shift ? { shift } : {}) };
    left += width + (word.space ? 6 : 0);
    return word;
  });
}

const read = (...parts: string[]): string => groupLines(levelScripts(line(...parts))).map((entry) => entry.text).join('|');

describe('superscripts and subscripts in a text layer', () => {
  it('are small characters where Unicode has them and they belong to what is before', () => {
    assert.equal(read('m', '^2'), 'm\u00b2');
    assert.equal(read('x', '^2 ', 'and'), 'x\u00b2 and');
    assert.equal(read('10', '^\u22123'), '10\u207b\u00b3');
    assert.equal(read('2', '^n+1'), '2\u207f\u207a\u00b9');
    assert.equal(read('2', '^1', '\u2044', '_2'), '2\u00b9\u2044\u2082');
    assert.equal(read('x', '_1', '^2'), 'x\u2081\u00b2');
  });

  it('stay as they are where small characters would read as something else', () => {
    assert.equal(read('1', '^st'), '1st');
    assert.equal(read('H', '_2', 'O'), 'H2O');
    assert.equal(read('x', '^.5'), 'x.5');
    assert.equal(read('Note ', '^1'), 'Note 1');
  });

  it('are small before a number too', () => {
    assert.equal(read('^14', '6'), '\u00b9\u20746');
    assert.equal(read('Pages ', '^1\u20132', '3'), 'Pages \u00b9\u2013\u00b23');
  });

  it('take the baseline and size of the text beside them', () => {
    const [entry, ...rest] = groupLines(levelScripts(line('1', '^st ', 'of', ' May')));
    assert.equal(rest.length, 0);
    assert.equal(entry!.size, 20);
    const [base, raised] = levelScripts(line('1', '^st'));
    assert.deepEqual([raised!.top, raised!.bottom], [base!.top, base!.bottom]);
  });

  it('are left alone on a line of their own', () => {
    const words = line('^2');
    assert.deepEqual(levelScripts(words), words);
    const above = [{ ...line('^2')[0]!, top: -40, bottom: -22 }, ...line('text')];
    assert.deepEqual(levelScripts(above), above);
  });

  it('respects hard breaks even if the glyphs appear to touch', () => {
    const [base, raised] = line('10', '^\u22122');
    assert.equal(levelScripts([base!, raised!])[1]?.text, '\u207b\u00b2');
    assert.equal(levelScripts([base!, { ...raised!, breakBefore: true }])[1]?.text, '\u22122');
    assert.equal(read('H', '_2', 'O'), 'H2O');
  });

  it('uses inline spacing for powers when the author adds a margin or a separate space', () => {
    const [base, exponent] = line('m', '^2');
    const padded = { ...exponent!, left: 19, right: 29 };
    const joined = levelScripts([base!, { ...padded, joinsPrevious: true }]);
    assert.equal(groupLines(joined)[0]?.text, 'm\u00b2');
    const spaced = levelScripts([base!, { ...exponent!, joinsPrevious: false }]);
    assert.equal(groupLines(spaced)[0]?.text, 'm 2');
    assert.equal(levelScripts([base!, padded])[1]?.text, '2');
  });

  it('preserves the actual baseline when nested styles put a digit on the other side', () => {
    const [base, digit] = line('P', '^9');
    const lowered = { ...digit!, top: 10, bottom: 28, joinsPrevious: true };
    const words = levelScripts([base!, lowered], centeredBaseline);
    const lines = groupLines(words, centeredBaseline);
    assert.deepEqual(lines.map(line => [line.text, line.size, line.baseline]), [
      ['P', base!.size, centeredBaseline(base!)],
      ['9', lowered.size, centeredBaseline(lowered)],
    ]);
  });

  it('reads a group of small digits together even with a space between them', () => {
    const [base, first, second] = line('x', '^1 ', '^3');
    const words = levelScripts([base!, { ...first!, joinsPrevious: true }, { ...second!, joinsPrevious: false }]);
    assert.equal(groupLines(words)[0]?.text, 'x\u00b9 \u00b3');
    const newline = levelScripts([base!, first!, { ...second!, breakBefore: true, joinsPrevious: false }]);
    assert.equal(newline[2]?.text, '3');
  });

  it('are not joined with another block, item or marker', () => {
    const [base, raised] = line('m', '^2');
    assert.equal(levelScripts([base!, { ...raised!, block: 2 }])[1]!.text, '2');
    assert.equal(levelScripts([{ ...base!, label: true }, raised!])[1]!.text, '2');
  });

  it('are found in turned text by how far across the line they are', () => {
    const down = (text: string, top: number, left: number, size: number, more: Partial<Word> = {}): Word => ({ text, top, bottom: top + 20, left, right: left + size, size, space: false, turn: 'down', ...more });
    assert.equal(levelScripts([down('m', 0, 100, 20), down('2', 20, 109, 14, { shift: 'sup' })])[1]!.text, '\u00b2');
    assert.equal(levelScripts([down('m', 0, 100, 20), down('2', 20, 101, 14, { shift: 'sup' })])[1]!.text, '2');
  });
});
