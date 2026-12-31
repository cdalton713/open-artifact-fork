import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mark, Node as PMNode } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { history, undo } from 'prosemirror-history';
import { linkParagraphs, showAsLink, showInPage, sizeInPage } from '../src/embeds/live-paragraph.ts';
import { schema } from '../src/editor/schema.ts';

const A = `open-artifacts://artifact/art_${'a'.repeat(12)}`;
const B = `open-artifacts://artifact/art_${'b'.repeat(12)}`;
const ORIGIN = 'http://127.0.0.1:4310';

const link = (href: string) => schema.marks.link!.create({ href });
const words = (text: string, ...marks: Mark[]) => schema.text(text, marks);
const line = (...content: PMNode[]) => schema.node('paragraph', null, content);
const docOf = (...blocks: PMNode[]) => schema.node('doc', null, blocks);
const keys = (doc: PMNode) => linkParagraphs(doc, ORIGIN).map(({ key }) => key);
const count = (...blocks: PMNode[]) => linkParagraphs(docOf(...blocks), ORIGIN).length;
const stateOf = (doc: PMNode) => EditorState.create({ doc, plugins: [history()] });
const hrefs = (doc: PMNode) => {
  const out: string[] = [];
  doc.descendants(node => {
    for (const mark of node.marks) if (mark.type.name === 'link') out.push(String(mark.attrs.href));
  });
  return out;
};

test('a paragraph at the top of the doc that holds one artifact link counts', () => {
  assert.equal(count(line(words('Q3 deck', link(A)))), 1);
  assert.equal(count(line(words('Q3 deck', link(A)), words('  '))), 1);
  assert.equal(count(line(words('Q3 ', link(A)), words('deck', link(A), schema.marks.bold!.create()))), 1);
  assert.equal(count(line(words('Q3 deck', link(`${ORIGIN}/a/art_${'a'.repeat(12)}#slide-2`)))), 1);
});

test('other words, another link, or no artifact do not', () => {
  assert.equal(count(line(words('See '), words('Q3 deck', link(A)))), 0);
  assert.equal(count(line(words('Q3 deck', link(A)), words(' for more'))), 0);
  assert.equal(count(line(words('Q3', link(A)), words('Q4', link(B)))), 0);
  assert.equal(count(line(words('Site', link('https://example.com/?live=1')))), 0);
  assert.equal(count(line(words('Deck', link(`${A}#with space`)))), 0);
  // A page's own route is no part of an artifact.
  assert.equal(count(line(words('Page', link(`${A}?live=1#/settings`)))), 0);
  assert.equal(count(line(words('Page', link(`${A}?live=1#open.items_2~b-c`)))), 1);
  assert.equal(count(line()), 0);
});

test('headings, lists, quotes and tables keep their links as links', () => {
  const live = words('Q3 deck', link(`${A}?live=1`));
  assert.equal(count(schema.node('paragraph', { heading: 2 }, [live])), 0);
  assert.equal(count(schema.node('list', null, [schema.node('listItem', null, [line(live)])])), 0);
  assert.equal(count(schema.node('blockquote', null, [line(live)])), 0);
});

test('a suggested link stays a link until it is accepted; a struck one still shows', () => {
  const live = link(`${A}?live=1`);
  assert.equal(count(line(words('Q3 deck', live, schema.marks.suggestIns!.create({ suggestId: 's1' })))), 0);
  assert.equal(count(line(words('Q3 deck', live, schema.marks.suggestFormat!.create({ suggestId: 's1', change: '{}' })))), 0);
  assert.equal(count(line(words('Q3 deck', live, schema.marks.suggestDel!.create({ suggestId: 's1' })))), 1);
  assert.equal(count(schema.node('paragraph', { suggestId: 's1', suggestOp: 'ins' }, [words('Q3 deck', live)])), 0);
});

test('live ones are told apart by address and turn, whatever their size', () => {
  const doc = docOf(
    line(words('One', link(`${A}?live=1`))),
    line(words('Plain', link(A))),
    line(words('Two', link(`${A}?live=400x300`))),
    line(words('Other', link(`${A}?live=1#slide-2`))),
  );
  assert.deepEqual(keys(doc), [`0 ${A}?live=1`, null, `1 ${A}?live=1`, `0 ${A}?live=1#slide-2`]);
});

test('showing in the page and as a link changes the address, not the words, and undoes in one step', () => {
  let state = stateOf(docOf(line(words('Q3 ', link(A)), words('deck', link(A), schema.marks.bold!.create()))));
  state = state.apply(showInPage(state, linkParagraphs(state.doc, ORIGIN)[0]!));
  assert.deepEqual(hrefs(state.doc), [`${A}?live=1`, `${A}?live=1`]);
  assert.equal(state.doc.textContent, 'Q3 deck');
  state = state.apply(showAsLink(state, linkParagraphs(state.doc, ORIGIN)[0]!));
  assert.deepEqual(hrefs(state.doc), [A, A]);
  undo(state, tr => { state = state.apply(tr); });
  assert.deepEqual(hrefs(state.doc), [`${A}?live=1`, `${A}?live=1`]);
});

test('an address written out as its own words changes with it', () => {
  const at = `${ORIGIN}/a/art_${'a'.repeat(12)}#slide-2`;
  let state = stateOf(docOf(line(words(at, link(at)))));
  state = state.apply(showInPage(state, linkParagraphs(state.doc, ORIGIN)[0]!));
  const live = `${ORIGIN}/a/art_${'a'.repeat(12)}?live=1#slide-2`;
  assert.equal(state.doc.textContent, live);
  assert.deepEqual(hrefs(state.doc), [live]);
  assert.equal(state.doc.firstChild!.childCount, 1);
  state = state.apply(showAsLink(state, linkParagraphs(state.doc, ORIGIN)[0]!));
  assert.equal(state.doc.textContent, at);
  assert.deepEqual(hrefs(state.doc), [at]);
});

test('a suggestion changes the address alone', () => {
  let state = stateOf(docOf(line(words(A, link(A)))));
  state = state.apply(showInPage(state, linkParagraphs(state.doc, ORIGIN)[0]!, { addressOnly: true }));
  assert.equal(state.doc.textContent, A);
  assert.deepEqual(hrefs(state.doc), [`${A}?live=1`]);
});

test('a size is written once it is another one, as a step of its own', () => {
  let state = stateOf(docOf(line(words('Q3 deck', link(`${A}?live=1`)))));
  const only = () => linkParagraphs(state.doc, ORIGIN)[0]!;
  assert.equal(sizeInPage(state, only(), [0, 0]), null);
  state = state.apply(sizeInPage(state, only(), [420, 0])!);
  state = state.apply(sizeInPage(state, only(), [420, 300])!);
  assert.deepEqual(hrefs(state.doc), [`${A}?live=420x300`]);
  undo(state, tr => { state = state.apply(tr); });
  assert.deepEqual(hrefs(state.doc), [`${A}?live=420x0`]);
});
