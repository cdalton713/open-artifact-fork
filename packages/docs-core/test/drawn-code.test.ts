import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Block, type ExportNote, ExportNotes, leftToDraw, liveKind, noteLeft, pageToDraw, placeDrawings, previewBlocks, previewHtml, toDrawHtml } from '../src/index.ts';

const textOf = (block: Block): string => [...(block.inline ?? []).map(item => ('ch' in item ? item.ch : '')), ...(block.children ?? []).map(textOf)].join('');
const shape = (block: Block): unknown => (block.children?.length ? [block.type, ...block.children.map(shape)] : block.type);

test('a language is known by any of its names', () => {
  assert.deepEqual(['mermaid', 'TeX', 'md', 'csv', 'ts', undefined].map(liveKind), ['mermaid', 'latex', 'markdown', 'csv', null, null]);
});

test('CSV becomes a table of real cells, quoted commas and all, and Markdown the blocks it stands for', () => {
  const [table] = previewBlocks('csv', 'Name,Note\nNorth,"up, a lot"\n', 'b1');
  assert.deepEqual(shape(table!), ['table', ['tableRow', ['cell', 'paragraph'], ['cell', 'paragraph']], ['tableRow', ['cell', 'paragraph'], ['cell', 'paragraph']]]);
  assert.deepEqual(table!.children!.map(row => row.children!.map(cell => cell.attrs?.header === true)), [[true, true], [false, false]]);
  assert.equal(textOf(table!), 'NameNoteNorthup, a lot');
  const blocks = previewBlocks('markdown', '# Head\n\n- one\n- [x] two\n\n3. three\n\n> said\n\n<script>alert(1)</script>', 'b2');
  assert.equal(blocks[0]!.type, 'paragraph', 'a heading in a block stays out of the outline');
  assert.equal(blocks.map(textOf).join('|').includes('<script>'), true, 'markup in the source is text');
  const ids = blocks.flatMap(function all(block: Block): string[] {
    return [block.id, ...(block.children ?? []).flatMap(all)];
  });
  assert.equal(new Set(ids).size, ids.length, 'every block has an id of its own');
  assert.doesNotMatch(previewHtml('markdown', '<script>alert(1)</script>'), /<script/);
});

test('drawings go where their sources were; what was not drawn keeps its mark and is noted, what can’t be is plain', () => {
  const page = `<style>p{}</style><img src="data:image/png;base64,AAAA">${toDrawHtml('mermaid', 'graph LR\n A-->B')}<p>${toDrawHtml('latex', '\\frac{1}{2', ' id="f"')}</p>${toDrawHtml('latex', 'x < y')}`;
  assert.deepEqual(leftToDraw(page), ['mermaid', 'latex', 'latex']);
  assert.doesNotMatch(pageToDraw(page), /base64/);
  const placed = placeDrawings(page, { blocks: [{ state: 'drawn', html: '<figure>$& drawn</figure>' }, { state: 'broken' }, { state: 'waiting' }], css: '.k{content:"$1"}' });
  assert.match(placed, /<figure>\$& drawn<\/figure><p><pre id="f"><code>\\frac\{1\}\{2<\/code><\/pre><\/p>/);
  assert.match(placed, /\.k\{content:"\$1"\}\n<\/style>/);
  assert.match(placed, /base64,AAAA/);
  assert.deepEqual(leftToDraw(placed), ['latex']);
  const notes = new ExportNotes();
  noteLeft(placed, notes);
  assert.deepEqual(notes.list(), [{ code: 'kept_as_text', what: 'formula (its source)', count: 1 }] satisfies ExportNote[]);
});
