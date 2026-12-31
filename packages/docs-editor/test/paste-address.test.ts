import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Node as PMNode } from 'prosemirror-model';
import { Fragment, Slice } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import { selectedAddress } from '../src/editor/addresses.ts';
import { editHistory, undo } from '../src/editor/edit-history.ts';
import { schema } from '../src/editor/schema.ts';
import { pasteAddress } from '../src/paste/address.ts';
import { filledCells } from '../src/paste/filled-cells.ts';
import { intentOf } from '../src/suggest/typing.ts';

const { nodes, marks } = schema;
const words = (text: string, href?: string, ...on: string[]) => schema.text(text, [...(href ? [marks.link!.create({ href })] : []), ...on.map(name => marks[name]!.create())]);
const p = (...content: PMNode[]) => nodes.paragraph!.create(null, content);
/** A line of `content`, the words from `from` to `to` selected (the whole line by default). */
const line = (content: PMNode[], from = 0, to = content.reduce((size, node) => size + node.nodeSize, 0)) => {
  const doc = nodes.doc!.create(null, p(...content));
  return EditorState.create({ doc, selection: TextSelection.create(doc, from + 1, to + 1), plugins: editHistory(() => {}) });
};
const plain = (text: string) => new Slice(Fragment.from(schema.text(text)), 0, 0);
const linked = (text: string, href: string) => new Slice(Fragment.from(words(text, href)), 0, 0);
const pasted = (state: EditorState, slice: Slice, suggesting = false) => {
  const tr = pasteAddress(state, slice, suggesting);
  return tr && state.apply(tr);
};
/** The runs of the first line, as `text>href+marks`. */
const runs = (state: EditorState | null) => state?.doc.firstChild!.content.content.map(node => {
  const href = marks.link!.isInSet(node.marks)?.attrs.href;
  const others = node.marks.filter(mark => mark.type !== marks.link).map(mark => `+${mark.type.name}`).join('');
  return `${node.text}${href ? `>${href}` : ''}${others}`;
}) ?? null;

const A = 'https://example.com/a';
const B = 'https://example.com/b';

describe('the selected words are one whole address', () => {
  const read = (state: EditorState) => selectedAddress(state)?.words ?? null;

  it('with spaces around it, linked or not', () => {
    assert.equal(read(line([words(`see ${A} now`)], 3, 26)), A);
    assert.equal(read(line([words(A, A)])), A);
    assert.equal(read(line([words('example.com/a', A)])), 'example.com/a');
    assert.equal(read(line([words('example.com/a', 'https://www.example.com/a/')])), 'example.com/a');
  });

  it('not words that stand for one, nor a part of one', () => {
    assert.equal(read(line([words('look here', A)])), null);
    assert.equal(read(line([words('here', A)])), null);
    assert.equal(read(line([words(A, A)], 0, A.length - 1)), null);
    assert.equal(read(line([words(A)], 0, A.length - 2)), null);
    assert.equal(read(line([words('go/abc', 'http://go/abc')])), null);
    assert.equal(read(line([words('me@a.co', 'mailto:me@a.co')])), null);
    assert.equal(read(line([words(`${A} ${B}`)])), null);
  });

  it('not in a code block, nor over 8192 characters', () => {
    const doc = nodes.doc!.create(null, nodes.codeBlock!.create(null, schema.text(A)));
    assert.equal(selectedAddress(EditorState.create({ doc, selection: TextSelection.create(doc, 1, A.length + 1) })), null);
    assert.equal(read(line([words(A.padEnd(8193, 'x'))])), null);
    assert.equal(read(line([words(A.padEnd(8192, 'x'))]))?.length, 8192);
  });
});

describe('an address pasted over an address', () => {
  it('changes the words and the link together, the cursor after them', () => {
    const state = line([words('see '), words(A, A), words(' now')], 4, 4 + A.length);
    const next = pasted(state, plain(B))!;
    assert.deepEqual(runs(next), ['see ', `${B}>${B}`, ' now']);
    assert.equal(next.selection.empty, true);
    assert.equal(next.selection.from, 5 + B.length);
    let undone = next;
    undo(next, tr => (undone = next.apply(tr)));
    assert.deepEqual(runs(undone), runs(state));
  });

  it('keeps the formatting of the part that stays, and writes only the rest', () => {
    const at = (text: string, ...on: string[]) => words(text, A, ...on);
    const longer = pasted(line([at('https://example.com', 'bold'), at('/a', 'italic')]), plain(`${A}/b`));
    assert.deepEqual(runs(longer), [`https://example.com>${A}/b+bold`, `/a/b>${A}/b+italic`]);
    const shorter = pasted(line([at('https://example.com', 'bold'), at('/a', 'italic')]), plain('https://example.com'));
    assert.deepEqual(runs(shorter), ['https://example.com>https://example.com+bold']);
    const earlier = pasted(line([words('example.com', B, 'bold'), words('/b', B, 'italic')]), plain('https://docs.example.com/b'));
    assert.deepEqual(runs(earlier), ['https://docs.example.com>https://docs.example.com/b+bold', '/b>https://docs.example.com/b+italic']);
    const other = pasted(line([at('https://example.com', 'bold'), at('/a', 'italic')]), plain('https://b.co/x'));
    assert.deepEqual(runs(other), ['https://b.co/x>https://b.co/x+bold']);
  });

  it('gives only the link when the words already say it', () => {
    assert.deepEqual(runs(pasted(line([words('example.com/a')]), plain(A))), [`example.com/a>${A}`]);
    assert.deepEqual(runs(pasted(line([words(A, B)]), plain(A))), [`${A}>${A}`]);
  });

  it('is an ordinary paste when more than an address comes', () => {
    assert.equal(pasted(line([words(A, A)]), plain(`${B} and more`)), null);
    assert.equal(pasted(line([words(A, A)]), linked('b.co/x', A)), null);
    assert.deepEqual(runs(pasted(line([words(A, A)]), linked(B, 'https://t.co/1'))), [`${B}>${B}`]);
  });

  it('is an ordinary paste over words a suggestion changes', () => {
    const added = schema.text(A, [marks.suggestIns!.create({ suggestId: 's1' })]);
    assert.equal(pasted(line([added]), plain(B)), null);
  });

  it('proposes the whole address while suggesting, one short enough for a suggestion', () => {
    const state = line([words(A, A, 'bold')]);
    const tr = pasteAddress(state, plain(`${A}/b`), true)!;
    assert.equal(intentOf(tr).kind, 'insert');
    assert.equal(intentOf(pasteAddress(line([words('here')]), plain(B), true)!).kind, 'format');
    assert.deepEqual(runs(state.apply(tr)), [`${A}/b>${A}/b+bold`]);
    assert.equal(pasteAddress(state, plain(A.padEnd(2049, 'x')), true), null);
    assert.notEqual(pasteAddress(state, plain(A.padEnd(2049, 'x')), false), null);
  });
});

describe('an address pasted over other words', () => {
  it('links them, and the cursor goes after them', () => {
    const state = line([words('look here', A), words(' now')], 0, 9);
    const next = pasted(state, plain(B))!;
    assert.deepEqual(runs(next), [`look here>${B}`, ' now']);
    assert.deepEqual([next.selection.from, next.selection.to], [10, 10]);
    assert.deepEqual(runs(pasted(line([words('see this one')], 4, 8), plain(`${B}\n`))), ['see ', `this>${B}`, ' one']);
  });

  it('only a web address, written with its scheme', () => {
    for (const text of ['b.co/x', 'www.b.co', 'me@a.co', `(${B})`, `${B} `.repeat(2), 'https://a:b@c.co/', B.padEnd(8193, 'x')]) assert.equal(pasted(line([words('here')]), plain(text)), null, text);
  });

  it('nothing in a code block, and nothing with no words selected', () => {
    const doc = nodes.doc!.create(null, nodes.codeBlock!.create(null, schema.text('here')));
    assert.equal(pasteAddress(EditorState.create({ doc, selection: TextSelection.create(doc, 1, 5) }), plain(B), false), null);
    assert.equal(pasteAddress(line([words('here')], 2, 2), plain(B), false), null);
  });
});

describe('an address pasted over cells', () => {
  const cell = (text: string) => nodes.cell!.create(null, p(...(text ? [words(text)] : [])));
  /** Two rows, `a b` and `c _`, the first cell to the one at `last` picked. */
  const picked = (last: number) => {
    const doc = nodes.doc!.create(null, nodes.table!.create(null, [['a', 'b'], ['c', '']].map(row => nodes.tableRow!.create(null, row.map(cell)))));
    const cells: number[] = [];
    doc.descendants((node, pos) => void (node.type === nodes.cell && cells.push(pos)));
    return EditorState.create({ doc, selection: CellSelection.create(doc, cells[0]!, cells[last]!), plugins: [...editHistory(() => {}), filledCells()] });
  };
  const links = (state: EditorState) => {
    const found: string[] = [];
    state.doc.descendants(node => void (marks.link!.isInSet(node.marks) && found.push(node.text!)));
    return found;
  };

  it('is the link of the words in each, which stay picked', () => {
    const state = picked(3);
    const next = pasted(state, plain(A))!;
    assert.deepEqual(links(next), ['a', 'b', 'c']);
    assert.equal(next.doc.textContent, 'abc');
    assert.ok(next.selection.eq(state.selection));
    let undone = next;
    undo(next, tr => (undone = next.apply(tr)));
    assert.ok(undone.doc.eq(state.doc));
  });

  it('is left to the suggestions while suggesting', () => assert.equal(pasteAddress(picked(3), plain(A), true), null));
});
