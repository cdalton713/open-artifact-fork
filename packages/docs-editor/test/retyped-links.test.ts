import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Node } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { retypedLinks } from '../src/editor/retyped-links.ts';
import { schema } from '../src/editor/schema.ts';

const { nodes, marks } = schema;
const link = (text: string, href = 'https://foo.com', ...on: string[]) => schema.text(text, [marks.link!.create({ href }), ...on.map(name => marks[name]!.create())]);

/** `go (linked) on` with the words from `from` to `to` typed over; the linked words in brackets after. */
function retyped(words: Node, from: number, to: number, text: string, suggesting = false): string {
  const doc = nodes.doc!.create(null, nodes.paragraph!.create(null, [schema.text('go '), words, schema.text(' on')]));
  const plugin = retypedLinks(() => suggesting);
  let state = EditorState.create({ doc, selection: TextSelection.create(doc, 4 + from, 4 + to), plugins: [plugin] });
  const view = {
    get state() {
      return state;
    },
    composing: false,
    dispatch: (tr: EditorState['tr']) => (state = state.apply(tr)),
    someProp: () => undefined,
  } as object as EditorView;
  for (const key of text) {
    const { from: at, to: end } = state.selection;
    if (!plugin.props.handleTextInput!.call(plugin, view, at, end, key, () => state.tr.insertText(key))) view.dispatch(state.tr.insertText(key));
  }
  return state.doc.firstChild!.children.map(node => (marks.link!.isInSet(node.marks) ? `(${node.text})` : node.text)).join('');
}

describe('words typed over those of a link', () => {
  it('are in the link, up to the first space or stop', () => {
    assert.equal(retyped(link('linked'), 0, 6, 'new'), 'go (new) on');
    assert.equal(retyped(link('linked'), 0, 6, 'new x'), 'go (new) x on');
    assert.equal(retyped(link('linked'), 0, 6, 'new.x'), 'go (new).x on');
    assert.equal(retyped(link('linked'), 1, 3, 'ZZ'), 'go (lZZked) on');
    assert.equal(retyped(link('linked'), 0, 2, 'ZZ'), 'go (ZZnked) on');
  });

  it('are plain over only its last ones', () => assert.equal(retyped(link('linked'), 3, 6, 'ZZ'), 'go (lin)ZZ on'));

  it('are plain when the link shows its address, or another address is typed', () => {
    assert.equal(retyped(link('foo.com'), 0, 7, 'new'), 'go new on');
    assert.equal(retyped(link('https://foo.com/a', 'https://foo.com/a'), 0, 17, 'new'), 'go new on');
    assert.equal(retyped(link('linked'), 0, 6, 'https:'), 'go https: on');
    assert.equal(retyped(link('linked'), 0, 6, 'www.'), 'go www. on');
  });

  it('keep the look of what they replace', () => {
    const doc = nodes.doc!.create(null, nodes.paragraph!.create(null, [link('linked', 'https://foo.com', 'bold')]));
    const plugin = retypedLinks(() => false);
    let state = EditorState.create({ doc, selection: TextSelection.create(doc, 1, 7), plugins: [plugin] });
    const view = { state, composing: false, dispatch: (tr: EditorState['tr']) => (state = state.apply(tr)), someProp: () => undefined } as object as EditorView;
    plugin.props.handleTextInput!.call(plugin, view, 1, 7, 'n', () => state.tr.insertText('n'));
    assert.deepEqual(state.doc.firstChild!.firstChild!.marks.map(mark => mark.type.name).sort(), ['bold', 'link']);
  });

  it('are left to the suggestions while suggesting', () => assert.equal(retyped(link('linked'), 1, 3, 'ZZ', true), 'go (lZZked) on'));
});
