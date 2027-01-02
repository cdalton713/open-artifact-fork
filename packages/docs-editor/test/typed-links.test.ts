import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { splitBlock } from 'prosemirror-commands';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { isGoWord, typedAddress } from '../src/editor/addresses.ts';
import { editHistory, undo } from '../src/editor/edit-history.ts';
import { schema } from '../src/editor/schema.ts';
import { typedLinks } from '../src/editor/typed-links.ts';

const { nodes, marks } = schema;
const p = (...content: (string | PMNode)[]) => nodes.paragraph!.create(null, content.map(one => (typeof one === 'string' ? schema.text(one) : one)));
const link = (text: string, href: string) => schema.text(text, [marks.link!.create({ href })]);

let suggesting = false;
const stateOf = (...blocks: PMNode[]) => EditorState.create({ doc: nodes.doc!.create(null, blocks), plugins: [...editHistory(() => {}), typedLinks(() => suggesting)] });
const at = (state: EditorState, pos: number) => state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
/** What is typed at the end of a line that holds `before`. */
const typed = (before: PMNode, key = ' ') => {
  const state = at(stateOf(before), before.content.size + 1);
  return state.applyTransaction(state.tr.insertText(key)).state;
};
const linksIn = (state: EditorState) => {
  const found: [string, string][] = [];
  state.doc.descendants(node => {
    const mark = marks.link!.isInSet(node.marks);
    if (mark) found.push([node.text!, mark.attrs.href]);
  });
  return found;
};
const undone = (state: EditorState) => {
  let next = state;
  undo(state, tr => (next = state.apply(tr)));
  return next;
};

describe('the address a typed word means', () => {
  it('leaves out the punctuation around it', () => {
    assert.deepEqual(typedAddress('www.a.com.'), { at: 0, text: 'www.a.com', href: 'https://www.a.com' });
    assert.deepEqual(typedAddress('(foo.com/x)'), { at: 1, text: 'foo.com/x', href: 'https://foo.com/x' });
    assert.deepEqual(typedAddress('me@a.co,'), { at: 0, text: 'me@a.co', href: 'mailto:me@a.co' });
    assert.deepEqual(typedAddress('\u201chttps://a.co/b_(c)\u201d;'), { at: 1, text: 'https://a.co/b_(c)', href: 'https://a.co/b_(c)' });
    assert.deepEqual(typedAddress('https://a.co/b_(c))'), { at: 0, text: 'https://a.co/b_(c)', href: 'https://a.co/b_(c)' });
  });

  it('takes a bare host only with a path under a usual ending', () => {
    assert.equal(typedAddress('foo.com'), null);
    assert.equal(typedAddress('foo.com/'), null);
    assert.equal(typedAddress('notes.md/x'), null);
    assert.equal(typedAddress('and/or'), null);
    assert.equal(typedAddress('docs.foo.dev/x?y')?.href, 'https://docs.foo.dev/x?y');
    assert.equal(typedAddress('http://'), null);
  });

  it('does not take a file or a package version for a mailbox', () => {
    for (const words of ['x@2x.png', 'pkg@1.2.beta', 'a@b', 'a@b.c', '@a.co', `${'x'.repeat(65)}@a.co`]) assert.equal(typedAddress(words), null, words);
  });

  it('go/abc is a go word, gone/abc is not', () => {
    assert.equal(isGoWord('go/abc'), true);
    assert.equal(isGoWord('GO/abc'), true);
    assert.equal(isGoWord('gone/abc'), false);
  });
});

describe('an address becomes a link when its word ends', () => {
  it('links the word a space ends, and the space stays plain', () => {
    assert.deepEqual(linksIn(typed(p('see www.a.com.'))), [['www.a.com', 'https://www.a.com']]);
    assert.deepEqual(linksIn(typed(p('(foo.com/x)'))), [['foo.com/x', 'https://foo.com/x']]);
    assert.deepEqual(linksIn(typed(p('me@a.co,'))), [['me@a.co', 'mailto:me@a.co']]);
    assert.deepEqual(linksIn(typed(p('foo.com'))), []);
    assert.deepEqual(linksIn(typed(p('see www.a.com'), 'x')), []);
  });

  it('links the word a new line ends', () => {
    const state = at(stateOf(p('see www.a.com')), 14);
    let next = state;
    splitBlock(state, tr => (next = state.apply(tr)));
    assert.equal(next.doc.childCount, 2);
    assert.deepEqual(linksIn(next), [['www.a.com', 'https://www.a.com']]);
  });

  it('links a written out address before a line break, or that comes along with its space', () => {
    const brokenAfter = (words: string) => {
      const state = at(stateOf(p(words)), words.length + 1);
      return linksIn(state.applyTransaction(state.tr.replaceSelectionWith(nodes.hardBreak!.create())).state);
    };
    const A = 'https://a.com/x';
    for (const [words, linked] of [[`see ${A}`, A], [`(${A})`, A], [`[${A}]`, A], [`${A}.`, null], ['www.a.com', null], ['me@a.co', null], ['a.com/x', null]] as const) {
      const links = linked ? [[linked, linked]] : [];
      assert.deepEqual(brokenAfter(words), links, `${words} and a break`);
      assert.deepEqual(linksIn(typed(p('so '), `${words} `)), links, `${words} at once`);
    }
    assert.deepEqual(linksIn(typed(p('so '), `${A} and on`)), []);
    assert.deepEqual(linksIn(typed(p('so '), `to ${A} `)), [[A, A]]);
  });

  it('is one undo of its own, and stays off once taken off', () => {
    const state = undone(typed(p('see www.a.com')));
    assert.deepEqual(linksIn(state), []);
    assert.equal(state.doc.textContent, 'see www.a.com ');
    const again = state.apply(state.tr.delete(14, 15));
    assert.deepEqual(linksIn(again.applyTransaction(again.tr.insertText(' ', 14)).state), []);
    const longer = again.apply(again.tr.insertText('/x', 14));
    assert.deepEqual(linksIn(longer.applyTransaction(longer.tr.insertText(' ', 16)).state), [['www.a.com/x', 'https://www.a.com/x']]);
  });

  it('leaves links, code and code blocks as they are', () => {
    assert.deepEqual(linksIn(typed(p('see ', link('www.a.com', 'https://b.co/')))), [['www.a.com', 'https://b.co/']]);
    assert.deepEqual(linksIn(typed(p('see ', schema.text('www.a.com', [marks.code!.create()])))), []);
    assert.deepEqual(linksIn(typed(nodes.codeBlock!.create(null, schema.text('www.a.com')))), []);
  });

  it('leaves the words of a formula alone, closed or not', () => {
    assert.deepEqual(linksIn(typed(p('$\\text{see www.a.com}'))), []);
    assert.deepEqual(linksIn(typed(p('$\\text{see a.com/x}$'))), []);
    assert.deepEqual(linksIn(typed(p('$5 at a.com/x'))), [['a.com/x', 'https://a.com/x']]);
  });

  it('leaves what was not typed alone', () => {
    const before = at(stateOf(p('see www.a.com')), 14);
    for (const key of ['paste', 'uiEvent', 'docSynced']) assert.deepEqual(linksIn(before.applyTransaction(before.tr.insertText(' ').setMeta(key, true)).state), [], key);
    assert.deepEqual(linksIn(before.applyTransaction(before.tr.insertText(' ').setMeta('addToHistory', false)).state), []);
    const redone = undone(typed(p('see www.a.com')));
    assert.deepEqual(linksIn(undone(redone)), []);
  });

  it('proposes no link while suggesting, nor across words of a suggestion', () => {
    suggesting = true;
    assert.deepEqual(linksIn(typed(p('see www.a.com'))), []);
    suggesting = false;
    const added = (text: string, id: string) => schema.text(text, [marks.suggestIns!.create({ suggestId: id })]);
    assert.deepEqual(linksIn(typed(p('see www.a', added('.com', 's1')))), []);
    assert.deepEqual(linksIn(typed(p('see ', added('www.a', 's1'), added('.com', 's2')))), []);
    assert.deepEqual(linksIn(typed(p('see ', added('www.a.com', 's1')))), [['www.a.com', 'https://www.a.com']]);
  });

  it('leaves an address the link box would refuse, or one too long to read back', () => {
    assert.deepEqual(linksIn(typed(p('https://a:b@c.co/'))), []);
    assert.equal(linksIn(typed(p('https://a.co/'.padEnd(2100, 'x')))).length, 1);
    assert.equal(linksIn(typed(p('https://a.co/'.padEnd(2101, 'x')))).length, 0);
  });
});
