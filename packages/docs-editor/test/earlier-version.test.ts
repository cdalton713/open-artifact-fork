import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type DocState, parseMarkdown } from '@openartifactsai/docs-core';
import { type QuotedWords, aboutFound, foundAgain, quotedWords } from '../src/comments/earlier-version.ts';

const docOf = (markdown: string): DocState => {
  let made = 0;
  return { rev: 1, blocks: parseMarkdown(markdown, { take: () => `a.${++made}` }) };
};

const lineOf = (doc: DocState, block = 0) => doc.blocks[block]!;
const textIn = (doc: DocState, [first, last]: readonly [string, string]): string => {
  for (const block of doc.blocks) {
    const items = block.inline ?? [];
    const from = items.findIndex(item => item.id === first);
    const to = items.findIndex(item => item.id === last);
    if (from !== -1 && to !== -1) return items.slice(from, to + 1).map(item => ('ch' in item ? item.ch : '\uFFFC')).join('');
  }
  return '';
};

/** The words in the first line, as a comment made on them keeps them. */
function quoted(doc: DocState, words: string): QuotedWords {
  const items = lineOf(doc).inline!;
  const at = items.map(item => ('ch' in item ? item.ch : '\uFFFC')).join('').indexOf(words);
  const found = quotedWords(doc, [items[at]!.id, items[at + words.length - 1]!.id]);
  assert.ok(found);
  return found;
}

/** The first line with `was` replaced by `now`, typed in session `by`. */
function rewritten(doc: DocState, was: string, now: string, by = 'b'): DocState {
  const next = structuredClone(doc);
  const items = lineOf(next).inline!;
  const at = items.map(item => ('ch' in item ? item.ch : '\uFFFC')).join('').indexOf(was);
  items.splice(at, was.length, ...[...now].map((ch, index) => ({ id: `${by}.${index + 1}`, ch })));
  return next;
}

const mine = (id: string) => id.startsWith('a.');
const LINE = 'We ship nine crates on Friday morning.';

describe('the words of a comment that waited for the connection', () => {
  it('are where they were while either of their ends is there', () => {
    const doc = docOf(LINE);
    const words = quoted(doc, 'nine crates');
    assert.deepEqual(foundAgain(doc, words, mine), { range: words.range, changed: false });
    const cut = rewritten(doc, 'crates', 'boxes');
    const found = foundAgain(cut, words, mine)!;
    assert.equal(found.changed, false);
    assert.equal(textIn(cut, found.range), 'nine ');
    const middle = rewritten(doc, 'ine crate', 'o box');
    assert.deepEqual(foundAgain(middle, words, mine), { range: words.range, changed: false });
  });

  it('are what someone wrote in their place once they are gone', () => {
    const doc = docOf(LINE);
    const words = quoted(doc, 'nine crates');
    const now = rewritten(doc, 'nine crates', 'twelve boxes');
    const found = foundAgain(now, words, mine)!;
    assert.equal(textIn(now, found.range), 'twelve boxes');
    assert.equal(found.changed, true);
  });

  it('are found though the words beside them went too', () => {
    const doc = docOf(LINE);
    const now = rewritten(doc, 'ip nine crates on', 'IP ten boxes ON');
    const found = foundAgain(now, quoted(doc, 'nine crates'), mine)!;
    assert.equal(textIn(now, found.range), 'IP ten boxes ON');
  });

  it('are the same words when someone typed them again', () => {
    const doc = docOf(LINE);
    const now = rewritten(doc, 'nine crates', 'nine  crates');
    assert.equal(foundAgain(now, quoted(doc, 'nine crates'), mine)!.changed, false);
  });

  it('are nowhere when nothing, far too much, no words or the person’s own words stand there', () => {
    const doc = docOf(LINE);
    const words = quoted(doc, 'nine crates');
    assert.equal(foundAgain(rewritten(doc, 'nine crates ', ''), words, mine), null);
    assert.equal(foundAgain(rewritten(doc, 'nine crates', '... – ...'), words, mine), null);
    assert.equal(foundAgain(rewritten(doc, 'nine crates', 'x'.repeat(23)), words, mine), null);
    assert.ok(foundAgain(rewritten(doc, 'nine crates', 'x'.repeat(22)), words, mine));
    assert.equal(foundAgain(rewritten(doc, 'nine crates', 'twelve boxes', 'a.x'), words, id => id.startsWith('a')), null);
    assert.equal(foundAgain({ ...doc, blocks: [] }, words, mine), null);
  });

  it('are not words only proposed there', () => {
    const doc = docOf(LINE);
    const now = rewritten(doc, 'nine crates', 'twelve boxes');
    for (const item of lineOf(now).inline!) if (item.id.startsWith('b.')) item.suggest = { id: 'sg_1', op: 'ins' };
    assert.equal(foundAgain(now, quoted(doc, 'nine crates'), mine), null);
  });

  it('are found at the start and at the end of a line, and over a whole line', () => {
    const doc = docOf(LINE);
    for (const [was, now] of [['We ship', 'They sent'], ['Friday morning.', 'Monday at noon.'], [LINE, 'A line of its own.']] as const) {
      const next = rewritten(doc, was, now);
      assert.equal(textIn(next, foundAgain(next, quoted(doc, was), mine)!.range), now);
    }
  });
});

describe('a comment on words that changed before it was posted', () => {
  const range: [string, string] = ['b.1', 'b.9'];
  const changed = { range, changed: true };

  it('goes on what is there now and says it was written about something else', () => {
    assert.deepEqual(aboutFound('Is nine right?', changed, false), { text: '> Written about an earlier version of this text\n\nIs nine right?', range });
    assert.deepEqual(aboutFound('Is nine right?', { range, changed: false }, false), { text: 'Is nine right?', range });
  });

  it('goes to the agent as it was written', () => {
    assert.deepEqual(aboutFound('@Agent fix this', changed, true), { text: '@Agent fix this', range });
  });

  it('stays with the words it was made on when it is a reaction or long', () => {
    assert.deepEqual(aboutFound('👍', changed, false), { text: '👍' });
    assert.deepEqual(aboutFound('👍🏽', changed, false), { text: '👍🏽' });
    assert.deepEqual(aboutFound('x'.repeat(1300), changed, false), { text: 'x'.repeat(1300) });
    assert.deepEqual(aboutFound('x'.repeat(1299), changed, false).range, range);
  });
});
