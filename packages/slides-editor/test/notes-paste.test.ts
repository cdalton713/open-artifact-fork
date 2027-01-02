import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serializeNoteLines } from '@openartifactsai/slides-core';
import { notesFromMarkup, notesFromPlain, pasteNotes } from '../src/lib/notes-paste.ts';
import { treeOf, type TreeNode } from './notes-tree.ts';

const LIMIT = 4000;
const fromMarkup = (markup: string): string | null => {
  const rows = notesFromMarkup<TreeNode>(treeOf(markup));
  return rows && serializeNoteLines(rows);
};
const pastePlain = (notes: string, at: number, plain: string, marked = false) => pasteNotes({ notes, span: [at, at] }, { rows: null, plain, marked }, LIMIT).state;

test('emphasis, links and lists of a web page', () => {
  const markup =
    '<p>see <a href="https://example.com/a"><b>the docs</b></a> now</p><p><a href="https://example.com">https://example.com</a></p>' +
    '<p>- not a list</p><ol start="2"><li><i>item</i></li></ol>';
  assert.equal(fromMarkup(markup), 'see **the docs** (https://example.com/a) now\nhttps://example.com\n\\- not a list\n2. *item*');
});

test('a link in pieces says its address once', () => {
  assert.equal(fromMarkup('<a href="https://x.dev/">one </a><a href="https://x.dev/"><b>two</b></a> end'), 'one **two** (https://x.dev/) end');
  assert.equal(fromMarkup('<a href="https://x.dev/">one </a>end'), 'one (https://x.dev/) end');
  assert.equal(fromMarkup('<a href="mailto:me@x.dev">me@x.dev</a>'), 'me@x.dev');
  assert.equal(fromMarkup('<b>see</b> <a href="#top">top</a>'), '**see** top');
});

test('a document whose wrapper turns bold off', () => {
  const markup = '<b style="font-weight:normal"><p><span style="font-weight:700">Bold</span> text</p><ul><li><p>one</p></li><li><p>two</p></li></ul></b>';
  assert.equal(fromMarkup(markup), '**Bold** text\n- one\n- two');
});

test('list paragraphs of an office document', () => {
  const item = (level: number, marker: string, words: string): string =>
    `<p style="mso-list:l0 level${level} lfo1"><span><span style="mso-list:Ignore">${marker}<span>&nbsp;&nbsp; </span></span></span>${words}</p>`;
  assert.equal(fromMarkup(item(1, 'x', 'First') + item(2, 'o', 'Second') + item(1, '4.', 'Third')), '- First\n  - Second\n4. Third');
});

test('line breaks of the source are spaces, except in preformatted text', () => {
  assert.equal(fromMarkup('<p>\n  a\n  <b>b</b>\n</p>\n<p>c</p>'), 'a **b**\nc');
  assert.equal(fromMarkup('<pre><b>x</b>  = 1\ny</pre>'), '**x**  = 1\ny');
});

test('a heading above other lines is bold, one alone is not', () => {
  assert.equal(fromMarkup('<h2>Plan</h2><p>words</p>'), '**Plan**\nwords');
  assert.equal(fromMarkup('<h2>Plan</h2>'), null);
});

test('tables and plain words are left to the plain text', () => {
  assert.equal(fromMarkup('<p>words</p>'), null);
  assert.equal(fromMarkup('<b>a</b><table><tr><td>1</td></tr></table>'), null);
});

test('plain lines written as items become items, the first one only at the start of a line', () => {
  assert.deepEqual(pastePlain('', 0, '- a\r\n- b'), { notes: '- a\n- b', span: [3, 3] });
  assert.equal(pastePlain('say ', 4, '- a').notes, 'say - a');
  assert.equal(pastePlain('say ', 4, '- a\n- b').notes, 'say - a\n- b');
  assert.equal(pastePlain('', 0, 'plain *stars*').notes, 'plain \\*stars\\*');
});

test('emphasis marks count when the text came with no other form', () => {
  assert.equal(pastePlain('', 0, 'a **b** [docs](https://x.dev/)', true).notes, 'a **b** docs (https://x.dev/)');
  assert.equal(pastePlain('', 0, 'a **b**').notes, 'a \\*\\*b\\*\\*');
  assert.equal(pastePlain('', 0, '2 * 3 * 4', true).notes, '2 * 3 * 4');
});

test('lines pasted into a list become items', () => {
  assert.equal(pastePlain('- one\n- two', 3, ' a\n\nb\nc').notes, '- one a\n- b\n- c\n- two');
  assert.equal(pastePlain('1. one\n2. two', 3, 'a\nb').notes, '1. onea\n2. b\n3. two');
});

test('plain words take the look of the words they go into', () => {
  assert.equal(pastePlain('**ab**', 1, 'x').notes, '**axb**');
});

test('a paste is cut to what fits, and not inside an emoji', () => {
  const full = pasteNotes({ notes: 'ab', span: [1, 1] }, { rows: null, plain: 'xyz', marked: false }, 4);
  assert.deepEqual(full, { state: { notes: 'axyb', span: [3, 3] }, cut: true });
  assert.equal(pasteNotes({ notes: '', span: [0, 0] }, { rows: null, plain: 'a\u{1f600}', marked: false }, 2).state.notes, 'a');
  const escaped = pasteNotes({ notes: '', span: [0, 0] }, { rows: null, plain: '*a* *b*', marked: false }, 6);
  assert.ok(escaped.cut && escaped.state.notes.length <= 6);
  const over = pasteNotes({ notes: 'abcdef', span: [0, 2] }, { rows: null, plain: 'xyz', marked: false }, 4);
  assert.deepEqual(over, { state: { notes: 'xycdef', span: [2, 2] }, cut: true });
});

test('markup that does not fit goes in as plain text', () => {
  const rows = notesFromMarkup<TreeNode>(treeOf('<b>one</b> <i>two</i>'));
  assert.equal(pasteNotes({ notes: '', span: [0, 0] }, { rows, plain: 'one two', marked: false }, 8).state.notes, 'one two');
});

test('plain lines keep numbers as typed', () => {
  assert.equal(serializeNoteLines(notesFromPlain('', 0, '4. a\n7. b', false)), '4. a\n7. b');
});
