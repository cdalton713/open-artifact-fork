import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { Fragment, type Node, Slice } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import type { EditorView } from 'prosemirror-view';
import { clearAcross, coveredIn, crossesCells } from '../src/editor/across-cells.ts';
import { schema } from '../src/editor/schema.ts';
import { tableEdges } from '../src/editor/table-edges.ts';
import { pasteAcross } from '../src/paste/landing.ts';
import { useSuggestMode } from '../src/suggest/mode.ts';
import { useDocs } from '../src/app/store.ts';
import { type Block, caret, li, p, press, quote, shown, table, ul } from './press.ts';

const { nodes } = schema;
const grid = (...rows: Block[][]) => nodes.table!.create(null, rows.map(cells => nodes.tableRow!.create(null, cells.map(cell => nodes.cell!.create(null, p(cell))))));
const square = () => grid(['ef', 'gh'], ['ij', 'kl']);
const around = () => ['abcd', square(), 'wxyz'];
const docOf = (blocks: Block[]) => nodes.doc!.create(null, blocks.map(block => p(block)));
const page = (state: EditorState) => state.doc.children.map(shown).join(' ');

function lines(rows: [name: string, blocks: Block[], line: string, keys: string, now: string][]) {
  for (const [name, blocks, line, keys, now] of rows) it(name, () => assert.equal(press(blocks, line, ...keys.split(', ')), now));
}

describe('a selection with an end in a table', () => {
  const cleared = 'ab table[_, _ _, l] wxyz at ab|';
  lines([
    ['Backspace empties the cells it covers', around(), 'ab|cd-k|l', 'Backspace', cleared],
    ['so does Delete', around(), 'ab|cd-k|l', 'Delete', cleared],
    ['and Enter, which adds no line', around(), 'ab|cd-k|l', 'Enter', cleared],
    ['typing goes on where it began', around(), 'ab|cd-k|l', 'type Zq', 'abZq table[_, _ _, l] wxyz at abZq|'],
    ['from one cell to another', around(), 'e|f-k|l', 'Backspace', 'abcd table[e, _ _, l] wxyz at e|'],
    ['from a cell out of the table', around(), 'e|f-wx|yz', 'type Z', 'abcd table[eZ, _ _, _] yz at eZ|'],
    ['over all of a table, the table goes', around(), 'ab|cd-wx|yz', 'Backspace', 'abyz at ab|yz'],
    ['one Undo gives it all back', around(), 'ab|cd-k|l', 'Backspace, Mod-z', 'abcd table[ef, gh ij, kl] wxyz at not a caret'],
    ['a list in a cell keeps its items', ['ab', grid([ul('x', 'y'), 'b'], ['c', 'dd'])], '|ab-d|d', 'Backspace', '_ table[ul[_, _], _ _, d] at |'],
    ['in a list above', [ul('one', 'two'), square()], 'tw|o-e|f', 'Backspace', 'ul[one, tw] table[f, gh ij, kl] at tw|'],
  ]);

  it('is told from one in a cell, and one around a table', () => {
    const doc = docOf(around());
    const selection = (from: number, to: number) => TextSelection.create(doc, from, to);
    const at = (words: string, offset: number) => {
      let pos = 0;
      doc.descendants((node, start) => void (node.textContent === words && node.isTextblock && (pos = start + 1 + offset)));
      return pos;
    };
    assert.equal(crossesCells(selection(at('ef', 0), at('ef', 2))), false);
    assert.equal(crossesCells(selection(at('abcd', 0), at('wxyz', 2))), false);
    assert.equal(crossesCells(selection(at('ef', 0), at('gh', 0))), true);
    assert.deepEqual(coveredIn(doc, at('gh', 1), at('kl', 0)).map(({ from, to }) => doc.textBetween(from, to)), ['h', 'ij']);
  });
});

describe('Backspace in front of the words under a table', () => {
  lines([
    ['first goes to the end of its last cell', around(), '|wxyz', 'Backspace', 'abcd table[ef, gh ij, kl] wxyz at kl|'],
    ['and then deletes there', around(), '|wxyz', 'Backspace, Backspace', 'abcd table[ef, gh ij, k] wxyz at k|'],
    ['an empty line goes', ['abcd', square(), '', 'x'], '|', 'Backspace', 'abcd table[ef, gh ij, kl] x at kl|'],
    ['under a table that ends a list', [ul(li('one', square())), 'x'], '|x', 'Backspace', 'ul[one table[ef, gh ij, kl]] x at kl|'],
    ['in a quote', [quote(square(), 'x')], '|x', 'Backspace', 'quote[table[ef, gh ij, kl] x] at kl|'],
    ['signs just turned into a heading come back first', [table('a'), 'x'], '|x', 'type # , Backspace', 'table[a] # x at # |x'],
  ]);
});

/** A page with `first`..`last` of the four cells picked, and the plugin that answers for them. */
function picked(first: number, last: number) {
  const doc = docOf(around());
  const cells: number[] = [];
  doc.descendants((node, pos) => void (node.type === nodes.cell && cells.push(pos)));
  let state = EditorState.create({ doc, selection: CellSelection.create(doc, cells[first]!, cells[last]!) });
  const plugin = tableEdges();
  const view = {
    get state() {
      return state;
    },
    editable: true,
    composing: false,
    dispatch: (tr: EditorState['tr']) => (state = state.apply(tr)),
  } as object as EditorView;
  const key = (name: string, more: object = {}) => plugin.props.handleKeyDown!.call(plugin, view, { key: name, code: name, keyCode: 0, ...more } as KeyboardEvent);
  const type = (text: string) => plugin.props.handleTextInput!.call(plugin, view, 0, 0, text, () => state.tr);
  return { key, type, now: () => `${page(state)} at ${caret(state)}`, state: () => state };
}

describe('picked cells', () => {
  it('Backspace takes out rows and columns picked whole, and the caret goes to what took their place', () => {
    const after = (first: number, last: number) => {
      const cells = picked(first, last);
      cells.key('Backspace');
      return cells.now();
    };
    assert.equal(after(0, 1), 'abcd table[ij, kl] wxyz at |ij');
    assert.equal(after(2, 3), 'abcd table[ef, gh] wxyz at |ef');
    assert.equal(after(0, 2), 'abcd table[gh kl] wxyz at |gh');
    assert.equal(after(1, 3), 'abcd table[ef ij] wxyz at |ef');
    assert.equal(after(0, 3), 'abcd wxyz at |wxyz');
  });

  it('and only empties any others', () => {
    const cells = picked(0, 0);
    cells.key('Delete');
    assert.equal(page(cells.state()), 'abcd table[_, gh ij, kl] wxyz');
    assert.ok(cells.state().selection instanceof CellSelection);
  });

  it('typing empties them and writes in the first', () => {
    const cells = picked(1, 3);
    cells.type('Z');
    assert.equal(cells.now(), 'abcd table[ef, Z ij, _] wxyz at Z|');
  });

  it('Shift+Enter does nothing', () => {
    const cells = picked(0, 1);
    assert.equal(cells.key('Enter', { shiftKey: true }), true);
    assert.equal(page(cells.state()), 'abcd table[ef, gh ij, kl] wxyz');
  });
});

describe('while suggesting', () => {
  const { writable } = useDocs.getState();
  afterEach(() => {
    useSuggestMode.setState({ suggesting: false });
    useDocs.setState({ writable });
  });
  it('the keys are the suggestions’ to answer', () => {
    useSuggestMode.setState({ suggesting: true });
    useDocs.setState({ writable: true });
    const cells = picked(0, 1);
    assert.equal(cells.key('Backspace'), false);
    assert.equal(cells.type('Z'), false);
  });
});

describe('a paste over words in more than one cell', () => {
  const after = (slice: Slice, from: [string, number], to: [string, number]) => {
    const doc = docOf(around());
    const at = ([words, offset]: [string, number]) => {
      let pos = 0;
      doc.descendants((node, start) => void (node.isTextblock && node.textContent === words && (pos = start + 1 + offset)));
      return pos;
    };
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, at(from), at(to)) });
    const tr = pasteAcross(state, slice);
    return tr && state.apply(tr);
  };
  const pasted = (...args: Parameters<typeof after>) => page(after(...args)!);
  const open = (...blocks: Node[]) => Slice.maxOpen(Fragment.from(blocks));

  it('empties them and goes in where they began', () => {
    assert.equal(pasted(open(p('one')), ['abcd', 2], ['kl', 1]), 'abone table[_, _ _, l] wxyz');
    assert.equal(pasted(open(p('one')), ['ef', 0], ['kl', 2]), 'abcd table[one, _ _, _] wxyz');
    assert.equal(pasted(open(p('one'), p('two')), ['ef', 1], ['gh', 1]), 'abcd table[eone two, h ij, kl] wxyz');
  });

  it('a table fills the cells from there on', () => {
    assert.equal(pasted(open(grid(['1', '2'], ['3', '4'])), ['ef', 0], ['kl', 2]), 'abcd table[1, 2 3, 4] wxyz');
    assert.equal(pasted(open(grid(['1'])), ['ef', 0], ['kl', 2]), 'abcd table[1, _ _, _] wxyz');
    assert.equal(pasted(open(grid(['1', '2'])), ['abcd', 4], ['kl', 2]), 'abcd table[1, 2] table[_, _ _, _] wxyz');
    const { selection } = after(open(grid(['1', '2'], ['3', '4'])), ['ef', 0], ['kl', 2])!;
    assert.deepEqual([selection.empty, selection.$from.parent.textContent, selection.$from.parentOffset], [true, '4', 1], 'the caret is after the last');
  });

  it('is an ordinary one for any other selection', () => {
    const doc = docOf(around());
    assert.equal(pasteAcross(EditorState.create({ doc, selection: TextSelection.create(doc, 1, 3) }), open(p('one'))), null);
    assert.equal(clearAcross(EditorState.create({ doc, selection: TextSelection.create(doc, 1, 3) })), null);
  });
});
