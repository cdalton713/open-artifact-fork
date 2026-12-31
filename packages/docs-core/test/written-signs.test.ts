import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Block, blocksToMarkdown, isAtom, newBlock, parseMarkdown, textToInline } from '../src/index.ts';

// A doc written out as Markdown reads back as the doc it was: words that look like signs stay words.

let serial = 0;
const ids = { take: () => `w.${++serial}` };
const line = (text: string, attrs?: Block['attrs']): Block => ({ ...newBlock('paragraph', ids.take()), inline: textToInline(text, ids), ...(attrs && { attrs }) });
const around = (type: string, children: Block[], attrs?: Block['attrs']): Block => ({ id: ids.take(), type, children, ...(attrs && { attrs }) }) as Block;

/** What a block is and says: `list(listItem(paragraph:- a))`. */
const said = (block: Block): string =>
  block.children ? `${block.type}(${block.children.map(said).join(' ')})` : `${block.attrs?.heading ? `h${String(block.attrs.heading)}` : block.type}:${block.inline?.map(item => (isAtom(item) ? '\n' : item.ch)).join('')}`;
const readBack = (block: Block): string => parseMarkdown(blocksToMarkdown([block]), ids).map(said).join(' ');

const SIGNS = ['# a', '#', '###### a', '- a', '-', '+ a', '1. a', '12. a', '1) a', '2025. was', '---', '- - -', '--', '* a', '> a', '===', '#a', '-a', '1.a', 'C #', 'a - b'];

describe('a line that starts with a sign, written out and read back', () => {
  it('is the same words', () => {
    for (const text of SIGNS) assert.equal(readBack(line(text)), `paragraph:${text}`, text);
  });

  it('after a line break, too', () => {
    for (const text of SIGNS) {
      const broken = line('x');
      broken.inline!.push({ id: ids.take(), atom: 'hardBreak' }, ...line(text).inline!);
      assert.equal(readBack(broken), `paragraph:x\n${text}`, text);
    }
  });

  it('in a list, a quote and a heading', () => {
    for (const text of SIGNS) {
      assert.equal(readBack(around('list', [around('listItem', [line(text)])], { kind: 'bullet' })), `list(listItem(paragraph:${text}))`, text);
      assert.equal(readBack(around('blockquote', [line(text)])), `blockquote(paragraph:${text})`, text);
      assert.equal(readBack(line(text, { heading: 2 })), `h2:${text}`, text);
    }
  });

  it('is written with no more than it needs', () => {
    const written = (text: string) => blocksToMarkdown([line(text)]).trim();
    assert.deepEqual(['# a', '- a', '1. a', '1) a', '---'].map(written), ['\\# a', '\\- a', '1\\. a', '1\\) a', '\\---']);
    for (const text of ['#a', '-a', '1.a', 'a # b', 'a - b', 'v1.2']) assert.equal(written(text), text);
    const cell = around('table', [around('tableRow', [around('cell', [line('# a')], { header: true })]), around('tableRow', [around('cell', [line('- a')])])]);
    assert.match(blocksToMarkdown([cell]), /\| # a \|[^]*\| - a \|/);
  });
});
