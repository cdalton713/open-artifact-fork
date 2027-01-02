import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_NOTE_LEVEL,
  displayedNotes,
  drawnNoteSpan,
  groupNoteLines,
  indentNoteItems,
  noteLineText,
  numberNoteRow,
  parseNoteLines,
  pickedNoteList,
  pickedNoteRows,
  renumberNotes,
  replaceNoteWords,
  sameNotes,
  serializeNoteLines,
  setNoteList,
  shiftNoteItems,
  startNoteList,
  storedNoteSpan,
  typedNoteMarker,
  writeNoteLine,
  type NoteBlock,
  type NoteRow,
  type NoteSpan,
} from '../src/index.ts';

const lines = (...rows: string[]): string => rows.join('\n');
const paragraph = (...runs: NoteRow['runs']): NoteRow => ({ runs, list: null, level: 0, n: 0 });

/** The selection between two marks in the drawn text: `[` where it starts and `]` where it ends. */
function marked(notes: string, from: string, to = from): NoteSpan {
  const { text } = displayedNotes(notes);
  return [text.indexOf(from), text.indexOf(to) + to.length];
}

describe('writing a line of the notes', () => {
  it('uses stars where they read back, and tags where they do not', () => {
    assert.equal(writeNoteLine(paragraph({ text: 'say ' }, { text: 'this', bold: true })), 'say **this**');
    assert.equal(writeNoteLine(paragraph({ text: 'both', bold: true, italic: true })), '***both***');
    assert.equal(writeNoteLine(paragraph({ text: 'un' }, { text: 'believ', bold: true }, { text: 'able' })), 'un<b>believ</b>able');
    assert.equal(writeNoteLine(paragraph({ text: 'un' }, { text: 'believ', italic: true }, { text: 'able' })), 'un<i>believ</i>able');
  });

  it('keeps the spaces at the edge of bold words outside the marks', () => {
    assert.equal(writeNoteLine(paragraph({ text: 'say' }, { text: ' this ', bold: true }, { text: 'now' })), 'say **this** now');
    assert.equal(writeNoteLine(paragraph({ text: 'say ' }, { text: '  ', bold: true })), 'say   ');
  });

  it('writes stars, tags and markers that are words so that they stay words', () => {
    for (const text of ['5 * 3 * 2', '*not italic*', '**', 'a <b>tag</b>', '- not an item', '1. not an item', '* star', '12. x']) {
      const stored = writeNoteLine(paragraph({ text }));
      const [line] = parseNoteLines(stored);
      assert.equal(noteLineText(line!), text, stored);
      assert.equal(line!.list, null, stored);
      assert.ok(line!.runs.every((run) => !run.bold && !run.italic), stored);
    }
    assert.equal(writeNoteLine(paragraph({ text: '- not an item' })), '\\- not an item');
    assert.equal(writeNoteLine(paragraph({ text: '1. not an item' })), '1\\. not an item');
  });

  it('writes every line so that it reads back the same', () => {
    const texts = ['a', 'a b', '*', ' c', 'd ', '- e', '1. f', '<i>', '</b>', '5*3', '"g"', '(h)'];
    const marks: NoteRow['runs'] = [{ text: '' }, { text: '', bold: true }, { text: '', italic: true }, { text: '', bold: true, italic: true }];
    const rows: NoteRow[] = [];
    for (const [i, first] of texts.entries())
      for (const second of texts)
        for (const mark of marks)
          rows.push({
            runs: [{ text: first }, { ...mark, text: second }],
            list: ([null, 'bullet', 'number'] as const)[i % 3]!,
            level: 0,
            n: i % 3 === 2 ? 4 : 0,
          });
    for (const row of rows) {
      const stored = writeNoteLine(row);
      const [line] = parseNoteLines(stored);
      assert.equal(noteLineText(line!), noteLineText(row), stored);
      assert.equal(line!.list, row.list, stored);
      assert.equal(writeNoteLine(line!), stored);
    }
  });
});

describe('writing lines as notes', () => {
  const item = (text: string, level: number): NoteRow => ({ runs: [{ text }], list: 'bullet', level, n: 0 });

  it('puts an item at most one level below the one above, a list starting at the first', () => {
    assert.equal(serializeNoteLines([item('a', 2), item('b', 4), item('c', 3), item('d', 2)]), lines('- a', '  - b', '  - c', '- d'));
    assert.equal(serializeNoteLines([item('a', 0), item('b', 3), paragraph({ text: 'p' }), item('c', 1)]), lines('- a', '  - b', 'p', '- c'));
  });

  it('leaves the marker of an indented paragraph unescaped unless it follows a list', () => {
    assert.equal(serializeNoteLines([paragraph({ text: '  - x' })]), '  - x');
    assert.equal(serializeNoteLines([item('a', 0), paragraph({ text: '  - x' })]), lines('- a', '  \\- x'));
  });

  it('keeps an escape when words are replaced', () => {
    assert.equal(replaceNoteWords(lines('\\- red', '- **red** *hat*'), 'red', 'blue').text, lines('\\- blue', '- **blue** *hat*'));
  });
});

describe('places in the stored notes', () => {
  const notes = lines('say **this** now', '  1. x', '- *item* <b>two</b>', '\\- a \\*b\\*');

  it('maps every drawn letter to the letter stored', () => {
    const { text, stored } = displayedNotes(notes);
    assert.equal(stored.length, text.length + 1);
    for (const [i, letter] of [...text].entries()) {
      if (letter !== '\n') assert.equal(notes[stored[i + 1]! - 1], letter);
    }
  });

  it('starts a range at its first letter, past the marks, and ends it after its last', () => {
    const slice = (words: string): string => {
      const [from, to] = storedNoteSpan(notes, marked(notes, words));
      return notes.slice(from, to);
    };
    assert.equal(slice('this'), 'this');
    assert.equal(slice('item two'), 'item* <b>two');
    assert.equal(slice('*b*'), '*b\\*');
  });

  it('keeps the direction of a selection, and a caret after the letter before it', () => {
    const [from, to] = marked(notes, 'this');
    const [start, end] = storedNoteSpan(notes, [from, to]);
    assert.deepEqual(storedNoteSpan(notes, [to, from]), [end, start]);
    assert.deepEqual(storedNoteSpan(notes, [from, from]), [4, 4]);
  });

  it('keeps an offset past the end at the end', () => {
    assert.deepEqual(storedNoteSpan('ab', [9, 9]), [2, 2]);
    assert.deepEqual(storedNoteSpan('', [0, 0]), [0, 0]);
  });

  it('leads back to the same drawn places', () => {
    const { text } = displayedNotes(notes);
    for (let at = 0; at <= text.length; at++) assert.equal(drawnNoteSpan(notes, storedNoteSpan(notes, [at, at]))[0], at);
    assert.deepEqual(drawnNoteSpan(notes, [0, 5]), [0, 4]);
  });

  it('does not tell notes apart by the kind of their spaces', () => {
    assert.ok(sameNotes('a\u00a0b\tc', 'a b c'));
    assert.ok(sameNotes(' \n', ''));
    assert.ok(!sameNotes('a b', 'a  b'));
  });
});

describe('the lists of the notes', () => {
  const outline = (blocks: readonly NoteBlock[]): unknown[] =>
    blocks.map((block) =>
      block.kind === 'paragraph'
        ? noteLineText(block.line)
        : [block.kind, block.start, ...block.items.map((item) => [noteLineText(item.line), item.value, ...outline(item.nested)])],
    );
  const grouped = (...rows: string[]): unknown[] => outline(groupNoteLines(parseNoteLines(lines(...rows))));

  it('draws touching numbered items as one list, a number that jumps standing on its item', () => {
    assert.deepEqual(grouped('1. a', '2. b', '5. c'), [['number', 1, ['a', null], ['b', null], ['c', 5]]]);
    assert.deepEqual(grouped('1. a', '2. b', '1. c'), [['number', 1, ['a', null], ['b', null], ['c', 1]]]);
    assert.deepEqual(grouped('4. a', '5. b'), [['number', 4, ['a', 4], ['b', 5]]]);
  });

  it('nests deeper items under the one above and starts a list at a paragraph or another kind', () => {
    assert.deepEqual(grouped('- a', '  1. b', '  2. c', '- d', 'text', '- e', '1. f'), [
      ['bullet', 0, ['a', null, ['number', 1, ['b', null], ['c', null]]], ['d', null]],
      'text',
      ['bullet', 0, ['e', null]],
      ['number', 1, ['f', null]],
    ]);
  });
});

describe('making and unmaking lists', () => {
  it('numbers on through the list below the selected line', () => {
    const notes = lines('x', '5. a', '6. b');
    const numbered = setNoteList(notes, [0, 1], 'number');
    assert.equal(numbered, lines('1. x', '2. a', '3. b'));
    assert.equal(setNoteList(numbered, [0, 1], null), lines('x', '2. a', '3. b'));
  });

  it('leaves out a line the selection only reaches the start of', () => {
    assert.equal(setNoteList(lines('a', 'b'), [0, 2], 'number'), lines('1. a', 'b'));
    assert.deepEqual(pickedNoteRows(parseNoteLines(lines('a', 'b')), [2, 0]), [0]);
    assert.deepEqual(pickedNoteRows(parseNoteLines(lines('a', 'b')), [2, 2]), [1]);
  });

  it('makes no items of blank lines among several, but one of a blank line alone', () => {
    assert.equal(setNoteList(lines('a', '', 'b'), [0, 4], 'number'), lines('1. a', '', '1. b'));
    assert.equal(setNoteList('', [0, 0], 'bullet'), '- ');
  });

  it('counts on from the item above, and keeps the number of an item with none above', () => {
    assert.equal(setNoteList(lines('3. a', 'b', '7. c'), marked('3. a\nb', 'b'), 'number'), lines('3. a', '4. b', '5. c'));
    assert.equal(setNoteList(lines('4. a', 'b'), [0, 3], 'number'), lines('4. a', '5. b'));
    assert.equal(setNoteList(lines('999. a', 'b'), [2, 3], 'number'), lines('999. a', '999. b'));
  });

  it('drops the space before the words, and the level with the list', () => {
    assert.equal(setNoteList('  - x', [0, 5], 'number'), '1. - x');
    assert.equal(setNoteList('\\- x', [0, 3], 'number'), '1. - x');
    assert.equal(setNoteList(lines('- a', '  - b'), marked(lines('- a', '  - b'), 'b'), null), lines('- a', 'b'));
  });

  it('knows the kind of list the lines share', () => {
    const notes = lines('- a', '- b', '1. c', 'd');
    assert.equal(pickedNoteList(notes, [0, 3]), 'bullet');
    assert.equal(pickedNoteList(notes, [0, 5]), undefined);
    assert.equal(pickedNoteList(notes, [6, 7]), null);
  });
});

describe('indenting items', () => {
  it('moves the items under the last selected one along', () => {
    const notes = lines('- a', '- b', '  - c', '    - d', '- e');
    const at = marked(notes, 'b');
    assert.equal(shiftNoteItems(notes, at, 1), lines('- a', '  - b', '    - c', '      - d', '- e'));
    assert.deepEqual(indentNoteItems(notes, at, 1), {
      notes: lines('- a', '  - b', '    - c', '      - d', '- e'),
      moved: true,
      level: 2,
      carried: 2,
    });
    assert.equal(shiftNoteItems(shiftNoteItems(notes, at, 1), at, -1), notes);
  });

  it('moves nothing by key when an item is as deep as it goes, or as far out', () => {
    const deep = Array.from({ length: MAX_NOTE_LEVEL + 1 }, (_, level) => `${'  '.repeat(level)}- ${level}`).concat('- z');
    const notes = lines('- first', ...deep);
    assert.deepEqual(indentNoteItems(notes, marked(notes, '0'), 1), { notes, moved: false, level: 1, carried: 0 });
    assert.equal(indentNoteItems(notes, marked(notes, 'z'), 1)?.level, 2);
    const mixed = lines('- a', '  - b');
    assert.equal(indentNoteItems(mixed, [0, 3], -1)?.moved, false);
    assert.equal(indentNoteItems(lines('- a', '- b'), [0, 0], 1)?.moved, false);
  });

  it('answers nothing for plain lines', () => {
    assert.equal(indentNoteItems(lines('a', '- b'), [0, 1], 1), null);
  });

  it('takes an item of the first level out of the list otherwise', () => {
    assert.equal(shiftNoteItems(lines('1. a', '2. b', '3. c'), [2, 2], -1), lines('1. a', 'b', '3. c'));
  });
});

describe('a list started by typing its marker', () => {
  const typed = (...rows: string[]): NoteRow[] => rows.map((text) => parseNoteLines(text)[0]!);
  const start = (rows: NoteRow[], caret: number) => startNoteList(rows, caret);

  it('knows a marker alone before the caret', () => {
    for (const text of ['- ', '* ', '\u2022 ', ' - ', '-\u00a0']) assert.deepEqual(typedNoteMarker(text), { kind: 'bullet', n: 0 }, text);
    assert.deepEqual(typedNoteMarker('7. '), { kind: 'number', n: 7 });
    assert.deepEqual(typedNoteMarker('0. '), { kind: 'number', n: 1 });
    for (const text of ['-', '1.', 'a - ', '1000. ', '1) ', '-  ', '']) assert.equal(typedNoteMarker(text), null, text);
  });

  it('takes the marker off and leaves the words after the caret as they were', () => {
    const row = paragraph({ text: '- ' }, { text: 'bold', bold: true }, { text: ' words' });
    assert.deepEqual(start([paragraph({ text: 'x' }), row], 4), { notes: lines('x', '- **bold** words'), caret: 2 });
    assert.deepEqual(start([paragraph({ text: '0. ' })], 3), { notes: '1. ', caret: 0 });
  });

  it('turns an item of the other kind, and leaves one of the same kind alone', () => {
    const bullet: NoteRow = { runs: [{ text: '1. a' }], list: 'bullet', level: 0, n: 0 };
    assert.equal(start([bullet], 3)?.notes, '1. a');
    assert.equal(start([{ ...bullet, runs: [{ text: '- a' }] }], 2), null);
    assert.equal(start([paragraph({ text: 'a- b' })], 3), null);
  });

  it('goes on from the item above, past deeper ones, and pushes the items below on', () => {
    const rows = typed('3. a', 'x', '4. b', '5. c', '1. d', '2. e');
    rows.splice(1, 0, { runs: [{ text: 'deep' }], list: 'number', level: 1, n: 8 });
    assert.deepEqual(numberNoteRow(rows, 2, 7).map((row) => row.n), [3, 8, 4, 5, 6, 1, 2]);
  });

  it('takes the first number of the list right below, else the typed one', () => {
    assert.deepEqual(numberNoteRow(typed('x', '4. a', '5. b', '9. c'), 0, 7).map((row) => row.n), [4, 5, 6, 9]);
    assert.deepEqual(numberNoteRow(typed('- a', 'x', 'text'), 1, 7).map((row) => row.n), [0, 7, 0]);
  });
});

describe('numbers after an edit', () => {
  const caretAt = (notes: string, row: number): number =>
    displayedNotes(notes).text.split('\n').slice(0, row).join('\n').length + (row > 0 ? 1 : 0);

  it('counts on over the blank line that splits a list', () => {
    const after = lines('1. a', '2. b', '', '1. c');
    assert.equal(renumberNotes(lines('1. a', '2. b', '3. c'), after, caretAt(after, 2)), lines('1. a', '2. b', '', '3. c'));
  });

  it('counts on when an item is deleted', () => {
    const after = lines('1. a', '3. c', '4. d');
    assert.equal(renumberNotes(lines('1. a', '2. b', '3. c', '4. d'), after, caretAt(after, 1)), lines('1. a', '2. c', '3. d'));
  });

  it('leaves a list with a number of its own, and all that follows the next paragraph with words', () => {
    const before = lines('1. a', '2. b', '7. c', 'text', '1. d', '2. e');
    const after = lines('1. a', '7. c', 'text', '1. d', '2. e');
    assert.equal(renumberNotes(before, after, caretAt(after, 1)), after);
  });

  it('keeps the number a line had typed when it becomes an item', () => {
    assert.equal(renumberNotes('3.x', '1. x', 0), '3. x');
  });

  it('stops at 999', () => {
    const before = lines('998. a', '999. b', '999. c');
    assert.equal(renumberNotes(before, before, 0), before);
  });
});
