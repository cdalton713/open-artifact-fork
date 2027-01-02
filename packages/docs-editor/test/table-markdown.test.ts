import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Node as PMNode } from 'prosemirror-model';
import { schema } from '../src/editor/schema.ts';
import { markdownSlice } from '../src/paste/paste.ts';
import { tableMarkdown } from '../src/tables/table-markdown.ts';

const cell = (content: string | PMNode[], attrs = {}) => schema.node('cell', attrs, schema.node('paragraph', null, typeof content === 'string' ? schema.text(content) : content));
const row = (...cells: PMNode[]) => schema.node('tableRow', null, cells);
const markdown = (...rows: PMNode[]) => tableMarkdown(schema.node('table', null, rows), node => node.attrs.alt ?? node.attrs.label ?? '');

describe('copying a table as Markdown', () => {
  it('keeps the column count and alignment through merges in both directions', () => {
    const wide = cell('Region', { colspan: 2, align: 'center' });
    const tall = cell('\u5317\u533a', { rowspan: 2 });
    assert.equal(
      markdown(row(wide, cell('Count', { align: 'right' })), row(tall, cell('A'), cell('4')), row(cell('B'), cell('8'))),
      '| Region |  | Count |\n| :---: | :---: | ---: |\n| \u5317\u533a | A | 4 |\n|  | B | 8 |',
    );
  });

  it('keeps pipes inside their cell, including in code containing backticks or a backslash', () => {
    const code = (text: string) => schema.text(text, [schema.mark('code')]);
    const examples = cell([code('a|b'), schema.text(' '), code('`foo`'), schema.text(' '), code('x\\|y')]);
    assert.equal(
      markdown(row(cell('A|B'), examples)),
      '| A\\|B | `a\\|b` `` `foo` `` <code>x\\\\\\|y</code> |\n| --- | --- |',
    );
  });

  it('copies links, chip labels and pictures, leaving hard breaks and paragraphs inside the row', () => {
    const link = schema.text('Home', [schema.mark('link', { href: 'https://example.org/a(b)' })]);
    const photo = schema.node('media', { alt: 'A [map]', blob: 'blob/map' });
    const mention = schema.node('mention', { label: '@Kay' });
    const body = schema.node('cell', null, [schema.node('paragraph', null, [link, schema.node('hardBreak'), mention]), schema.node('paragraph', null, photo)]);
    assert.equal(markdown(row(body)), '| [Home](https://example.org/a%28b%29)<br>@Kay<br>![A \\[map\\]](blob/map) |\n| --- |');
  });

  it('follows the usual copy rules for pending edits and joins words split by color', () => {
    const old = schema.text('Red', [schema.mark('suggestDel', { suggestId: 's1' }), schema.mark('bold')]);
    const added = schema.text('Blue', [schema.mark('suggestIns', { suggestId: 's1' })]);
    const next = schema.text('wood', [schema.mark('textColor', { color: 'red' }), schema.mark('bold')]);
    assert.equal(markdown(row(cell([old, added, next]))), '| **Redwood** |\n| --- |');
    assert.equal(markdown(row(cell([added]))), null);
  });

  it('pastes back cell for cell, its pipes where they were', () => {
    const code = (text: string) => schema.text(text, [schema.mark('code')]);
    const formula = schema.text('|x|', [schema.mark('code', { language: 'latex' })]);
    const link = schema.text('t|u', [schema.mark('link', { href: 'https://z.co/a|b' })]);
    const table = [row(cell('A|B'), cell('C')), row(cell([code('x|y')]), cell([link, schema.text(' (p|q)')])), row(cell([formula]), cell('p | q | r'))];
    const words = (rows: readonly PMNode[]) => rows.map(one => one.content.content.map(node => node.textContent));
    const back = markdownSlice(markdown(...table)!)!.content.firstChild!;
    assert.deepEqual(words(back.content.content), [['A|B', 'C'], ['x|y', 't|u (p|q)'], ['$|x|$', 'p | q | r']]);
  });
});
