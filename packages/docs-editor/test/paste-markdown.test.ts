import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Node } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { schema } from '../src/editor/schema.ts';
import { markdownSlice, pastedInto } from '../src/paste/paste.ts';

const { nodes } = schema;
const p = (text = '') => nodes.paragraph!.create(null, text ? schema.text(text) : undefined);
const list = (kind: string, ...texts: string[]) => nodes.list!.create({ kind }, texts.map(text => nodes.listItem!.create(null, p(text))));
const docOf = (...blocks: Node[]) => nodes.doc!.create(null, blocks);

/** The doc after `text` was pasted at `at`, as `type:words` lines. */
function pasted(text: string, doc: Node, from: number, to = from): string[] {
  const state = EditorState.create({ schema, doc, selection: TextSelection.create(doc, from, to) });
  const slice = markdownSlice(text, pastedInto(state.selection, false))!;
  const out: string[] = [];
  state.tr.replaceSelection(slice).doc.forEach(node => out.push(`${node.type === nodes.list ? node.attrs.kind : node.type.name}:${node.textBetween(0, node.content.size, ' | ')}`));
  return out;
}

describe('where a numbered list is pasted', () => {
  it('is told from the selection', () => {
    const at = (doc: Node, from: number, to = from) => EditorState.create({ schema, doc, selection: TextSelection.create(doc, from, to) }).selection;
    const words = docOf(p('abc'));
    assert.equal(pastedInto(at(words, 1), false), 'line');
    assert.equal(pastedInto(at(words, 3), false), 'after-words');
    assert.equal(pastedInto(at(words, 1, 3), false), 'line');
    assert.equal(pastedInto(at(docOf(list('bullet', 'a')), 4), false), 'bullets');
    assert.equal(pastedInto(at(docOf(list('check', 'a')), 4), false), 'bullets');
    assert.equal(pastedInto(at(docOf(list('ordered', 'a')), 4), false), 'numbers');
  });

  it('while suggesting, what is replaced stays: only the end of the words takes the number', () => {
    const at = (doc: Node, from: number, to = from) => EditorState.create({ schema, doc, selection: TextSelection.create(doc, from, to) }).selection;
    const words = docOf(p('abc'), p('def'), p());
    assert.equal(pastedInto(at(words, 3), true), 'line');
    assert.equal(pastedInto(at(words, 4), true), 'after-words');
    assert.equal(pastedInto(at(words, 11), true), 'line');
  });

  it('keeps a number that would be lost', () => {
    const doc = docOf(p('See '));
    assert.deepEqual(pasted('3. Buy milk\n4. Buy eggs', doc, 5), ['paragraph:See 3. Buy milk', 'paragraph:4. Buy eggs']);
    assert.deepEqual(pasted('3. Buy milk\n4. Buy eggs', docOf(p()), 1), ['ordered:Buy milk | Buy eggs']);
    assert.deepEqual(pasted('3. März Berlin\n4. März Wien', docOf(p()), 1), ['ordered:März Berlin | März Wien']);
  });
});
