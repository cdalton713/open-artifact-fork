/**
 * Formatting the page draws and keeps: a run's size, font and raised text, a paragraph's spacing and alignment, a
 * table's alignment and borders, and a figure. Typing inside any of them, or pressing Enter, keeps them on the server.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { type DiskDoc, docFromDisk } from '@openartifactsai/docs-core';
import type { DocTabResponse } from '@openartifactsai/runtime/doc-api';
import { splitBlock } from 'prosemirror-commands';
import { history } from 'prosemirror-history';
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state';
import { tableEditing } from 'prosemirror-tables';
import { type BoundView, TabBinding } from '../src/editor/binding.ts';
import { type PageNode, canonical, docToPage } from '../src/sync/page.ts';
import { type DocServer, startDocServer } from './harness.ts';

const BLOCKS = [
  {
    type: 'paragraph',
    attrs: { indent: 36, lineSpacing: 150, spaceAfter: 12, align: 'center' },
    content: [
      { type: 'text', text: 'Big', marks: [{ type: 'fontSize', attrs: { size: '18' } }, { type: 'fontFamily', attrs: { font: 'georgia' } }] },
      { type: 'text', text: '2', marks: [{ type: 'baseline', attrs: { shift: 'super' } }] },
    ],
  },
  {
    type: 'figure',
    content: [
      { type: 'paragraph', content: [{ type: 'media', attrs: { src: 'blob/abc', alt: 'A chart' } }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Figure 1' }] },
    ],
  },
  {
    type: 'table',
    attrs: { align: 'right', borders: 'horizontal' },
    content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }] }] }] }],
  },
];

describe('formatting on the page', () => {
  let doc: DocServer;

  before(async () => {
    doc = await startDocServer('Start.');
    const wrote = await doc.action('update', { call: { ref: { object: 'node', id: doc.tab }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'blocks', from: { kind: 'inline', content: BLOCKS } } }] } } });
    assert.equal(wrote.ok, true, JSON.stringify(wrote));
  });

  after(() => doc.stop());

  async function openEditor() {
    const page = await doc.open('a');
    const binding = new TabBinding(page.sync, { writable: true });
    const view = {
      composing: false,
      state: EditorState.create({ doc: binding.doc, plugins: [history(), tableEditing()] }),
      dispatch(tr: Transaction) {
        view.state = view.state.apply(tr);
        binding.afterTransaction(tr);
      },
    };
    binding.attach(view as unknown as BoundView);
    const at = (index: number, offset = 0) => {
      let pos = 0;
      for (let i = 0; i < index; i++) pos += view.state.doc.child(i).nodeSize;
      return pos + 1 + offset;
    };
    return { page, binding, view, at, run: (edit: (state: EditorState) => Transaction) => view.dispatch(edit(view.state)) };
  }

  const held = async () => docFromDisk((await doc.post<DocTabResponse>('_api/doc/read', { tab: doc.tab })).doc as unknown as DiskDoc);

  it('shows what the tab keeps, and draws it', async () => {
    const editor = await openEditor();
    assert.deepEqual(canonical(editor.view.state.doc.toJSON() as PageNode, false), canonical(docToPage(await held()), false));
    const [, styled, figure, table] = Array.from({ length: 4 }, (_, index) => editor.view.state.doc.child(index));
    assert.equal(styled!.attrs.align, 'center');
    assert.equal(figure!.type.name, 'figure');
    assert.equal(table!.attrs.borders, 'horizontal');
    const spec = (node: typeof styled) => JSON.stringify(node!.type.spec.toDOM!(node!));
    assert.match(spec(styled), /padding-inline-start:min\(36pt,60%\);line-height:1\.5;padding-bottom:12pt;text-align:center/);
    assert.match(spec(figure), /^\["figure"/);
    assert.match(spec(table), /"data-align":"right","data-borders":"horizontal"/);
    const size = styled!.child(0).marks.find(mark => mark.type.name === 'fontSize')!;
    assert.match(JSON.stringify(size.type.spec.toDOM!(size, true)), /font-size:18pt/);
    await editor.page.stop();
  });

  it('keeps the formatting of words typed inside it, and of a line Enter starts', async () => {
    const editor = await openEditor();
    editor.run(state => state.tr.insertText('ger', editor.at(1, 'Bi'.length)));
    await doc.settle(editor.page);
    const after = await held();
    const styled = after.blocks[1]!;
    assert.equal(styled.inline!.map(item => ('ch' in item ? item.ch : '')).join(''), 'Bigerg2');
    assert.ok(styled.inline!.slice(0, 6).every(item => item.marks?.fontSize === '18' && item.marks?.fontFamily === 'georgia'));
    assert.deepEqual(styled.attrs, { indent: 36, lineSpacing: 150, spaceAfter: 12, align: 'center' });

    // Enter at the end of the caption starts another caption line in the figure.
    const caption = editor.view.state.doc.child(2).child(1);
    const end = editor.at(2) + editor.view.state.doc.child(2).child(0).nodeSize + 1 + caption.content.size;
    editor.run(state => state.tr.setSelection(TextSelection.create(state.doc, end)));
    splitBlock(editor.view.state, editor.view.dispatch);
    editor.run(state => state.tr.insertText('Source: survey'));
    await doc.settle(editor.page);
    const figure = (await held()).blocks[2]!;
    assert.equal(figure.type, 'figure');
    assert.equal(figure.children!.length, 3);
    assert.equal(figure.children![2]!.inline!.map(item => ('ch' in item ? item.ch : '')).join(''), 'Source: survey');
    assert.deepEqual((await held()).blocks[3]!.attrs, { align: 'right', borders: 'horizontal' });
    await editor.page.stop();
  });
});

describe('formatting keys', () => {
  it('clears the words’ formatting, and the spacing of a paragraph selected whole; Enter after a styled line keeps its paragraph styles', async () => {
    const { canClearFormatting, clearFormatting, splitKeepingStyles } = await import('../src/editor/commands.ts');
    const { schema } = await import('../src/editor/schema.ts');
    const { marks, nodes } = schema;
    const text = schema.text('Hello', [marks.bold!.create(), marks.link!.create({ href: 'https://example.com' }), marks.fontSize!.create({ size: '18' }), marks.fontFamily!.create({ font: 'georgia' }), marks.baseline!.create({ shift: 'super' })]);
    const heading = nodes.paragraph!.create({ heading: 2, indent: 20, spaceAfter: 6, align: 'center' }, text);
    let state = EditorState.create({ doc: nodes.doc!.create(null, [heading]) });
    // Part of the words: only theirs, and the paragraph keeps its spacing.
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 3)));
    assert.equal(canClearFormatting(state), true);
    clearFormatting(state, tr => (state = state.apply(tr)));
    assert.deepEqual([state.doc.firstChild!.childCount, state.doc.firstChild!.firstChild!.marks.length, state.doc.firstChild!.attrs.spaceAfter], [2, 0, 6]);
    assert.equal(canClearFormatting(state), false, 'nothing is left to clear there');

    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 6)));
    clearFormatting(state, tr => (state = state.apply(tr)));
    const cleared = state.doc.firstChild!;
    assert.deepEqual(cleared.firstChild!.marks, []);
    assert.deepEqual([cleared.attrs.heading, cleared.attrs.indent, cleared.attrs.align, cleared.attrs.spaceAfter], [2, 20, 'center', null], 'the kind, the indent and the alignment stay');
    assert.equal(canClearFormatting(state), false);

    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 6)));
    splitKeepingStyles(state, tr => (state = state.apply(tr)));
    const next = state.doc.child(1);
    assert.equal(next.attrs.heading, null);
    assert.equal(next.attrs.indent, 20);
    assert.equal(next.attrs.align, 'center');
    assert.equal(next.attrs.spaceAfter, null);
  });
});
