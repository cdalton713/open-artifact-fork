import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState, NodeSelection, Selection, TextSelection } from 'prosemirror-state';
import { type SourceClosed, arrowOntoClosed, besideClosed, closedAround, deleteOntoClosed, wayInto, wholeIfClosed } from '../src/code/closed-source.ts';
import { placeInSource, savedSource, sourcePending, sourceRuns } from '../src/code/source-text.ts';
import { schema } from '../src/editor/schema.ts';

const { nodes, marks } = schema;
const para = (text = '') => nodes.paragraph!.create(null, text ? schema.text(text) : null);
const code = (text = '', language: string | null = 'mermaid') => nodes.codeBlock!.create({ language }, text ? schema.text(text) : null);
const doc = (...blocks: PMNode[]) => nodes.doc!.create(null, blocks);
/** Where each top-level block starts. */
const starts = (of: PMNode) => {
  const at: number[] = [];
  of.forEach((_node, offset) => at.push(offset));
  return at;
};
/** Every Mermaid block is closed. */
const closedIn =
  (of: PMNode): SourceClosed =>
  pos =>
    of.nodeAt(pos)?.attrs.language === 'mermaid';
const caret = (of: PMNode, pos: number) => EditorState.create({ doc: of, selection: TextSelection.create(of, pos) });
const whole = (of: PMNode, pos: number) => EditorState.create({ doc: of, selection: NodeSelection.create(of, pos) });

describe('a caret and a block whose source is closed', () => {
  const page = doc(para('ab'), code('x-->y'), code('p-->q'), para('cd'));
  const [first, one, two, last] = starts(page) as [number, number, number, number];
  const closed = closedIn(page);

  it('finds the closed block a selection lies in, and none for an open one', () => {
    assert.equal(closedAround(TextSelection.create(page, one + 2), closed), one);
    assert.equal(closedAround(TextSelection.create(page, first + 1), closed), null);
    assert.equal(closedAround(TextSelection.create(page, one + 2), () => false), null);
  });

  it('moves on in the way it was going, past other closed blocks', () => {
    assert.equal(wayInto(first + 1, last), 1);
    assert.equal(wayInto(last + 1, last), -1);
    assert.equal(wayInto(null, last), 1);
    assert.equal(besideClosed(page, one, 1, closed)?.head, last + 1);
    assert.equal(besideClosed(page, two, -1, closed)?.head, first + 3);
  });

  it('turns back where nothing lies further on, and finds no place on a page of closed blocks', () => {
    const end = doc(para('ab'), code('x'));
    assert.equal(besideClosed(end, starts(end)[1]!, 1, closedIn(end))?.head, 3);
    const only = doc(code('x'), code('y'));
    assert.equal(besideClosed(only, 0, 1, closedIn(only)), null);
  });

  it('selects the block whole on Backspace after it and Delete before it', () => {
    const back = deleteOntoClosed(caret(page, last + 1), -1, closed)!;
    assert.ok(back.selection instanceof NodeSelection);
    assert.equal(back.selection.from, two);
    assert.equal(back.docChanged, false);
    const on = deleteOntoClosed(caret(page, first + 3), 1, closed)!;
    assert.equal(on.selection.from, one);
    assert.equal(deleteOntoClosed(caret(page, last + 2), -1, closed), null, 'the caret is not at the edge');
    assert.equal(deleteOntoClosed(caret(page, last + 1), -1, () => false), null, 'an open source takes the key as text does');
  });

  it('takes out the empty paragraph the key was pressed in', () => {
    const after = doc(code('x'), para());
    const back = deleteOntoClosed(caret(after, starts(after)[1]! + 1), -1, closedIn(after))!;
    assert.equal(back.doc.childCount, 1);
    assert.equal(back.selection.from, 0);
    const before = doc(para(), code('x'));
    const on = deleteOntoClosed(caret(before, 1), 1, closedIn(before))!;
    assert.equal(on.doc.childCount, 1);
    assert.equal(on.selection.from, 0);
  });

  it('selects the block whole when an arrow would walk into it', () => {
    const down = arrowOntoClosed(caret(page, first + 3), { axis: 'vertical', way: 1, atEdge: true }, closed);
    assert.ok(down instanceof NodeSelection);
    assert.equal(down.from, one);
    const next = arrowOntoClosed(whole(page, one), { axis: 'horizontal', way: 1, atEdge: false }, closed);
    assert.ok(next instanceof NodeSelection);
    assert.equal(next.from, two);
    assert.equal(arrowOntoClosed(caret(page, first + 1), { axis: 'horizontal', way: 1, atEdge: false }, closed), null);
    assert.equal(arrowOntoClosed(whole(page, two), { axis: 'vertical', way: 1, atEdge: false }, closed), null, 'text follows');
  });

  it('stays on a closed block with nothing beyond it', () => {
    const end = doc(para('ab'), code('x'));
    assert.equal(arrowOntoClosed(whole(end, starts(end)[1]!), { axis: 'vertical', way: 1, atEdge: false }, closedIn(end)), 'stay');
  });

  it('keeps an up or down arrow in text from leaving a table cell or entering one', () => {
    const cell = (...content: PMNode[]) => nodes.cell!.create(null, content);
    const table = nodes.table!.create(null, [nodes.tableRow!.create(null, [cell(para('a'))]), nodes.tableRow!.create(null, [cell(code('x'))])]);
    const page = doc(para('z'), table);
    const inFirst = Selection.findFrom(page.resolve(starts(page)[1]!), 1)!;
    const state = EditorState.create({ doc: page, selection: inFirst });
    assert.equal(arrowOntoClosed(state, { axis: 'vertical', way: 1, atEdge: true }, closedIn(page)), null);
    const drawnFirst = doc(para('z'), nodes.table!.create(null, [nodes.tableRow!.create(null, [cell(code('x'))])]));
    assert.equal(arrowOntoClosed(caret(drawnFirst, 2), { axis: 'vertical', way: 1, atEdge: true }, closedIn(drawnFirst)), null);
  });

  it('goes to the cell below from a block selected whole in a cell', () => {
    const cell = (...content: PMNode[]) => nodes.cell!.create(null, content);
    const page = doc(nodes.table!.create(null, [nodes.tableRow!.create(null, [cell(code('x'))]), nodes.tableRow!.create(null, [cell(code('y'))])]));
    const blocks: number[] = [];
    page.descendants((node, pos) => void (node.type === nodes.codeBlock && blocks.push(pos)));
    const next = arrowOntoClosed(whole(page, blocks[0]!), { axis: 'vertical', way: 1, atEdge: false }, closedIn(page));
    assert.ok(next instanceof NodeSelection);
    assert.equal(next.from, blocks[1]);
  });

  it('selects a closed block whole in place of a caret in it', () => {
    assert.equal(wholeIfClosed(page, TextSelection.create(page, one + 1), closed).from, one);
    assert.equal(wholeIfClosed(page, TextSelection.create(page, last + 1), closed).from, last + 1);
  });
});

describe('the source of a block with suggested changes', () => {
  const change = (name: 'suggestIns' | 'suggestDel') => marks[name]!.create({ suggestId: 's1' });
  const block = nodes.codeBlock!.create({ language: 'mermaid' }, [schema.text('A-->'), schema.text('B', [change('suggestDel')]), schema.text('C', [change('suggestIns')]), schema.text('D')]);

  it('tells whether changes are waiting, and reads them as runs', () => {
    assert.equal(sourcePending(code('x')), false);
    assert.equal(sourcePending(block), true);
    assert.deepEqual(sourceRuns(block), [
      { text: 'A-->', change: null },
      { text: 'B', change: 'del' },
      { text: 'C', change: 'ins' },
      { text: 'D', change: null },
    ]);
  });

  it('draws the saved version, and finds its places in the whole source', () => {
    const runs = sourceRuns(block);
    assert.equal(savedSource(runs), 'A-->BD');
    assert.equal(placeInSource(runs, 0), 0);
    assert.equal(placeInSource(runs, 4), 4);
    assert.equal(placeInSource(runs, 5), 6, 'the letter suggested to go in is stepped over');
    assert.equal(placeInSource(runs, 99), 7);
  });
});
