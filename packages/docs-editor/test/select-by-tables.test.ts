import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Node as PMNode } from 'prosemirror-model';
import { dragEnd, tableNextTo, textPastTables } from '../src/editor/select-by-tables.ts';
import { schema } from '../src/editor/schema.ts';

const { nodes } = schema;
type Block = string | PMNode;
const p = (text: Block): PMNode => (typeof text === 'string' ? nodes.paragraph!.create(null, text ? schema.text(text) : null) : text);
const table = (...cells: Block[]) => nodes.table!.create(null, nodes.tableRow!.create(null, cells.map(cell => nodes.cell!.create(null, p(cell)))));
const quote = (...blocks: Block[]) => nodes.blockquote!.create(null, blocks.map(p));
const docOf = (...blocks: Block[]) => nodes.doc!.create(null, blocks.map(p));

/** The position a mark stands at: `wo|rds` is before the `r` of the line `words`. */
function at(doc: PMNode, place: string) {
  let pos = -1;
  doc.descendants((node, from) => {
    if (pos < 0 && node.isTextblock && node.textContent === place.replace('|', '')) pos = from + 1 + place.indexOf('|');
  });
  assert.ok(pos >= 0, `no line ${place}`);
  return doc.resolve(pos);
}
const said = ($pos: ReturnType<typeof at> | null): string | null =>
  $pos && `${$pos.parent.textContent.slice(0, $pos.parentOffset)}|${$pos.parent.textContent.slice($pos.parentOffset)}`;

describe('a drag that comes down to a table', () => {
  const doc = docOf('Above words here.', table('A', 'B'), 'Below');
  const end = (from: string, to: string, on = doc) => said(dragEnd(at(on, from), at(on, to)));

  it('leaves the table out when it only touches the start of its first cell', () => {
    assert.equal(end('Above |words here.', '|A'), 'Above words here.|');
  });

  it('leaves out each cell it only touches the start of', () => {
    assert.equal(end('Above |words here.', '|B'), 'A|');
  });

  it('takes what of a cell it goes over', () => {
    assert.equal(end('Above |words here.', 'B|'), 'B|');
    assert.equal(end('Above |words here.', 'A|'), 'A|');
  });

  it('goes back over a table with nothing in it, and no further than it began', () => {
    const empty = docOf('Above', table('', ''), table('x', ''), 'Below');
    assert.equal(end('Abo|ve', '|x', empty), 'Above|');
    assert.equal(end('Above|', '|x', empty), 'Above|');
  });

  it('ends outside a table where it ended', () => {
    assert.equal(end('Above |words here.', '|Below'), '|Below');
  });
});

describe('the text past a table', () => {
  const doc = docOf('Above', quote('Quoted'), table('A', 'B'), table('C'), 'Below', table('Last'));

  it('is the next one that is in no table', () => {
    const from = tableNextTo(at(doc, 'Quoted|'), 1)!;
    assert.equal(said(textPastTables(doc, from.pos + from.node.nodeSize, 1)), '|Below');
    const above = tableNextTo(at(doc, '|Below'), -1)!;
    assert.equal(above.node.textContent, 'C');
    assert.equal(said(textPastTables(doc, above.pos, -1)), 'Quoted|');
  });

  it('is not there after a table that ends the doc', () => {
    const last = tableNextTo(at(doc, 'Bel|ow'), 1)!;
    assert.equal(textPastTables(doc, last.pos + last.node.nodeSize, 1), null);
  });

  it('is asked for only next to a table', () => {
    assert.equal(tableNextTo(at(doc, 'Above|'), 1), null);
    assert.equal(tableNextTo(at(doc, 'Above|'), -1), null);
  });
});
