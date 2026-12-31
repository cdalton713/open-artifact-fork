/** What the list of others' changes says after a while without the server. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type DocState, blockText, parseMarkdown, walk } from '@openartifactsai/docs-core';
import { changesList, changesTitle } from '../src/offline/caught-up.ts';
import { anyChange, changesSince } from '../src/offline/changes.ts';
import { diffPage } from '../src/sync/diff.ts';
import { docToPage, type PageNode } from '../src/sync/page.ts';

const docOf = (markdown: string): DocState => {
  let next = 1;
  return { rev: 4, blocks: parseMarkdown(markdown, { take: () => `b.${next++}` }) };
};

const textOf = (node: PageNode): string => (node.content ?? []).map(({ text }) => text ?? '').join('');
function* nodes(node: PageNode): Generator<PageNode> {
  yield node;
  for (const child of node.content ?? []) yield* nodes(child);
}
const holding = (page: PageNode, words: string): PageNode => [...nodes(page)].find(node => node.content?.[0]?.type === 'text' && textOf(node).includes(words))!;

/** The doc after `sess` made these edits: `[words, others]` in their line, or anything on the page. */
function edited(doc: DocState, sess: string, ...changes: Array<[string, string] | ((page: PageNode) => void)>): DocState {
  const session = { sess, next: 1 };
  return changes.reduce((doc, change) => {
    const page = docToPage(doc);
    if (typeof change === 'function') change(page);
    else {
      const line = holding(page, change[0]);
      line.content = [{ type: 'text', text: textOf(line).replace(change[0], change[1]) }];
    }
    return diffPage(doc, page, session).shadow;
  }, doc);
}

const said = ({ removed, added, more }: ReturnType<typeof changesSince>) => ({
  removed: removed.map(({ was }) => was),
  added: added.map(({ was, text, checked }) => (checked !== undefined ? `${checked ? '[x]' : '[ ]'} ${text}` : was ? `${was} > ${text}` : text)),
  more,
});
const BASE = '# Plan\n\nThe launch is on Monday in Paris.\n\nBring the red folder.\n\n- [ ] Book the room\n- [x] Send the invites';
const of = (before: DocState, after: DocState, shown = before) => said(changesSince({ before, shown, after }));
const add = (at: number, text: string) => (page: PageNode) => void page.content!.splice(at, 0, { type: 'paragraph', content: [{ type: 'text', text }] });

test('words put in, taken out and replaced are told in whole words', () => {
  const base = docOf(BASE);
  assert.deepEqual(of(base, edited(base, 'dana', ['Monday', 'Friday'])), { removed: [], added: ['Monday > Friday'], more: false });
  assert.deepEqual(of(base, edited(base, 'dana', ['folder', 'folders'])), { removed: [], added: ['folder > folders'], more: false });
  assert.deepEqual(of(base, edited(base, 'dana', [' in Paris', ''])), { removed: ['in Paris'], added: [], more: false });
  assert.deepEqual(of(base, edited(base, 'dana', ['in Paris', 'in Paris, at noon'])), { removed: [], added: [', at noon'], more: false });
});

test('lines put in, taken out and written anew', () => {
  const base = docOf(BASE);
  assert.deepEqual(of(base, edited(base, 'dana', add(2, 'Lunch is at one.'))), { removed: [], added: ['Lunch is at one.'], more: false });
  const cut = edited(base, 'dana', page => void page.content!.splice(1, 2));
  assert.deepEqual(of(base, cut), { removed: ['The launch is on Monday in Paris. Bring the red folder.'], added: [], more: false });
  const anew = edited(cut, 'dana', add(1, 'We launch on Tuesday, not Monday, in Paris.'));
  assert.deepEqual(of(base, anew), { removed: [], added: ['The launch is on Monday in Paris. Bring the red folder. > We launch on Tuesday, not Monday, in Paris.'], more: false });
});

test('a tick is told with its task', () => {
  const base = docOf(BASE);
  const after = edited(base, 'dana', page => {
    for (const node of nodes(page)) if (node.type === 'listItem') node.attrs = { ...node.attrs, checked: !node.attrs?.checked };
  });
  assert.deepEqual(of(base, after), { removed: [], added: ['[x] Book the room', '[ ] Send the invites'], more: false });
});

test('the person’s own edits, saved or not, are not told', () => {
  const base = docOf(BASE);
  const mine = edited(base, 'me', ['Monday', 'Wednesday'], add(2, 'A line of mine.'), page => void page.content!.splice(3, 1));
  assert.equal(anyChange(changesSince({ before: base, shown: mine, after: mine })), false);
  assert.equal(anyChange(changesSince({ before: base, shown: mine, after: base })), false);
  assert.deepEqual(of(base, edited(mine, 'dana', ['Paris', 'Rome']), mine), { removed: [], added: ['Paris > Rome'], more: false });
});

test('what no words tell is said to be there', () => {
  const base = docOf(BASE);
  const bold = edited(base, 'dana', page => void (holding(page, 'red folder').content = [{ type: 'text', text: 'Bring the red folder.', marks: [{ type: 'strong' }] }]));
  assert.deepEqual(of(base, bold), { removed: [], added: [], more: true });
  assert.deepEqual(of(base, base), { removed: [], added: [], more: false });
});

test('new words are found by their letters', () => {
  const base = docOf(BASE);
  const after = edited(base, 'dana', ['Monday', 'Friday'], add(3, 'New.'));
  const { words } = changesSince({ before: base, shown: base, after });
  assert.deepEqual(words.map(({ text }) => text), ['Friday', 'New.']);
  for (const { block, first, last, text } of words) {
    const items = [...walk(after.blocks)].find(place => place.block.id === block)!.block;
    const ids = items.inline!.map(({ id }) => id);
    assert.equal([...blockText(items)].slice(ids.indexOf(first), ids.indexOf(last) + 1).join(''), text);
  }
});

test('the list names one or two others, and holds four rows, what is gone first', () => {
  assert.deepEqual([[], ['Dana'], ['Dana', 'Lee'], ['Dana', 'Lee', 'Sam']].map(changesTitle), ['New changes', 'Changes from Dana', 'Changes from Dana and Lee', 'New changes']);
  const base = docOf(BASE);
  const few = changesList(changesSince({ before: base, shown: base, after: edited(base, 'dana', [' in Paris', ''], ['red', 'blue'], add(3, 'New.')) }));
  assert.deepEqual(few.rows.map(({ words }) => words), ['Deleted: “in Paris”', 'Changed: “red” to “blue”', 'Added: “New.”']);
  assert.deepEqual(few.below, ['Highlights last a few minutes.']);
  const many = edited(base, 'dana', ...['One.', 'Two.', 'Three.', 'Four.', 'Five.'].map(text => add(1, text)));
  const { rows, below } = changesList(changesSince({ before: base, shown: base, after: many }));
  assert.equal(rows.length, 4);
  assert.deepEqual(below, ['And more changes', 'Highlights last a few minutes.']);
});
