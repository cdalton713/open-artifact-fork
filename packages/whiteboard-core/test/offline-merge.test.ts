import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_TEXT_CHARS } from '../src/schema.ts';
import { MAX_JOINED_LINES, joinElementText, joinOfflineText, joinSetAside, typedOn } from '../src/text/offline-merge.ts';

const lines = (...text: string[]): string => text.join('\n');

describe('joining words typed out of reach with what someone else stored', () => {
  const cases: [name: string, theirs: string, mine: string, bases: string[], joined: string][] = [
    ['changes to different words of a line both stay', 'Ship the new board on Friday', 'Ship the board on Monday', ['Ship the board on Friday'], 'Ship the new board on Monday'],
    ['words both added at the end follow each other', 'Buy milk, eggs', 'Buy milk and bread', ['Buy milk'], 'Buy milk, eggs and bread'],
    ['one word changed two ways gives two lines', 'Ship on Monday', 'Ship on Tuesday', ['Ship on Friday'], lines('Ship on Monday', 'Ship on Tuesday')],
    ['changes to different lines both stay', lines('Plan', 'first item done', 'second item'), lines('Plan', 'first item', 'second item moved'), [lines('Plan', 'first item', 'second item')], lines('Plan', 'first item done', 'second item moved')],
    ['a line one side took out stays when the other changed it', lines('a one', 'c three'), lines('a one', 'b two more', 'c three'), [lines('a one', 'b two', 'c three')], lines('a one', 'b two more', 'c three')],
    ['a note someone emptied keeps the new words', '', 'Hello there', ['Hello'], 'Hello there'],
    ['the longer of two punctuations stays', 'Done!', 'Done', ['Do'], 'Done!'],
    ['a line without spaces changes as a whole', '周五发布新白板', '周一发布白板', ['周五发布白板'], lines('周五发布新白板', '周一发布白板')],
    ['words with nothing in common follow each other', 'Call Ana', 'Order chairs', [], lines('Call Ana', 'Order chairs')],
    ['words that go on from the others take their place', 'Call Ana', 'Call Ana today', [], 'Call Ana today'],
    ['the stored words are an earlier version of these', 'Call An', 'Call Ana today', ['Call', 'Call An'], 'Call Ana today'],
    ['nothing was typed', 'Call Ana today', 'Call Ana', ['Call Ana'], 'Call Ana today'],
  ];
  for (const [name, theirs, mine, bases, joined] of cases) {
    it(name, () => assert.equal(joinOfflineText(theirs, mine, bases), joined));
  }

  it('puts very long texts one under the other', () => {
    const long = Array.from({ length: MAX_JOINED_LINES + 1 }, (_, line) => `line ${line}`).join('\n');
    assert.equal(joinOfflineText(long, 'mine', ['base']), lines(long, 'mine'));
  });

  it('keeps the page\'s own words when both together are more than an element holds', () => {
    const theirs = 'a'.repeat(MAX_TEXT_CHARS - 5);
    assert.equal(joinElementText(theirs, 'my own words', []), 'my own words');
    assert.equal(joinElementText('short', 'my own words', []), lines('short', 'my own words'));
  });
});

describe('typing that goes on from the words an open editor shows', () => {
  it('tells it from typing on the joined words', () => {
    const own = 'Buy milk and bread';
    const shown = 'Buy milk, eggs and bread';
    assert.equal(typedOn('Buy milk and bread rolls', own, shown), true);
    assert.equal(typedOn('Buy milk, eggs and bread rolls', own, shown), false);
  });
});

describe('words set aside in a stored element', () => {
  it('leaves an element without them alone', () => {
    const stored = { type: 'note', text: 'Buy milk' };
    assert.equal(joinSetAside(stored), stored);
  });

  it('joins each in turn and drops the field', () => {
    assert.deepEqual(
      joinSetAside({ type: 'note', text: 'Buy milk, eggs', late_b: ['Buy milk today', 'Buy milk'], late_a: ['Buy milk and bread', 'Buy milk'] }),
      { type: 'note', text: joinOfflineText('Buy milk, eggs and bread', 'Buy milk today', ['Buy milk']) },
    );
  });

  it('skips words another set aside went on from, and fields that hold something else', () => {
    assert.deepEqual(
      joinSetAside({ type: 'note', text: 'Buy milk', late_a: ['Buy milk and', 'Buy milk'], late_b: ['Buy milk and bread', 'Buy milk and', 'Buy milk'], late_c: 7 }),
      { type: 'note', text: 'Buy milk and bread' },
    );
    assert.deepEqual(joinSetAside({ type: 'note', text: 'Buy milk', late_a: 'words' }), { type: 'note', text: 'Buy milk' });
  });
});
