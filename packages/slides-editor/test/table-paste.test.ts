import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, serializeNode, serializeRuns, type Run, type TableNode } from '@openartifactsai/slides-core';
import { runsToHtml } from '../src/lib/richtext.ts';
import { cellWords, pastedCells, pastedTable, copyText, tableMarkup } from '../src/lib/table-paste.ts';

describe('table clipboard', () => {
  it('keeps one address across changes of type in a phrase', () => {
    const href = 'https://example.org/?a=x&b=y';
    const runs: Run[] = [
      { text: 'Visit ' },
      { text: 'North', marks: { href, b: true } },
      { text: ' shore', marks: { href, i: true } },
      { text: ' and ' },
      { text: 'North', marks: { href } },
    ];
    const expected = 'Visit <a href="https://example.org/?a=x&amp;b=y"><b>North</b><i> shore</i></a> and <a href="https://example.org/?a=x&amp;b=y">North</a>';
    assert.equal(serializeRuns(runs), expected);
    assert.equal(runsToHtml(runs), expected);
    const result = compileSlide(`<section id="s"><p>${expected}</p></section>`, { id: 's' });
    const node = result.slide.children[0];
    assert.ok(node?.kind === 'text');
    assert.deepEqual(node.runs, runs);
  });

  it('keeps formatted cells next to a spanning label in the right column on paste', () => {
    const html = '<table><tr><th colspan="2">Region</th><th><i>Q1</i></th></tr>' +
      '<tr><td rowspan="2">West</td><td>Jan</td><td>20</td></tr>' +
      '<tr><td>Feb</td><td style="background:#ffcc00"><b>30</b></td></tr></table>';
    const tsv = 'Region\t\tQ1\nWest\tJan\t20\n\tFeb\t30';
    for (const text of [tsv, 'Region Q1 West Jan 20 Feb 30']) {
      const table = pastedTable(text, html);
      assert.ok(table && table !== 'over');
      assert.equal(copyText(table), tsv);
      assert.match(tableMarkup(table, false), /<i>Q1<\/i>/);
      assert.match(tableMarkup(table, false), /<b>30<\/b>/);
      assert.equal(table.rows[2]?.cells[2]?.style.background?.toLowerCase(), '#ffcc00');
    }
    assert.equal(pastedTable('', html.replace('colspan="2"', 'colspan="10000000"')), 'over');
  });

  it('reads table text and keeps marks only where the pasted strings agree', () => {
    const html = '<table><tr><th>Name</th><th>N</th></tr><tr><td><b>Orange</b></td><td><i>13</i></td></tr></table>';
    const table = pastedTable('Name\tN\nOrange\t12', html);
    assert.ok(table && table !== 'over');
    assert.equal(copyText(table), 'Name\tN\nOrange\t12');
    assert.match(tableMarkup(table, true), /<table dir="rtl".*?>/);
    assert.match(tableMarkup(table, false), /<b>Orange<\/b>/);
    assert.doesNotMatch(tableMarkup(table, false), /<i>/);
    assert.equal(pastedTable('Try this', 'Try this' + html), undefined);
  });

  it('reads quoted rows and pipe tables, and leaves bullet lists and single lines alone', () => {
    const data = 'name\tprice\n"Gold\nheavy"\t-4\n"Blue\tink"\t+5\nGreen\t=SUM(A1:A3)';
    const table = pastedTable(data, '');
    assert.ok(table && table !== 'over');
    assert.equal(copyText(table), data.replace('=SUM', "'=SUM"));
    const pipe = pastedTable('Name | N\n---|---:\nTeal | 3', '');
    assert.ok(pipe && pipe !== 'over');
    assert.equal(copyText(pipe), 'Name\tN\nTeal\t3');
    for (const text of ['word\tword', '1.\tFirst\n2.\tSecond', 'word | word', 'word\t10\nend']) {
      assert.equal(pastedTable(text, ''), undefined);
    }
    assert.equal(pastedTable('y\tz\n'.repeat(101), ''), 'over');
  });

  const rowsOf = (text: string, html = ''): string[][] | 'over' | undefined => {
    const table = pastedTable(text, html);
    return table && table !== 'over' ? cellWords(table) : table;
  };

  it('takes the words of a picture where a cell has none', () => {
    const picture = (alt: string): string => `<td><img alt="${alt}" src="x.png"></td>`;
    assert.deepEqual(rowsOf('', `<table><tr>${picture('A red barn')}${picture('Blue lake')}</tr></table>`), [['A red barn', 'Blue lake']]);
    const html = `<table><tr><td>a</td><td>b</td></tr><tr>${picture('Barn')}<td>d<img alt="Lake" src="y.png"></td></tr></table>`;
    assert.deepEqual(rowsOf('', html), [['a', 'b'], ['Barn', 'd']]);
    assert.deepEqual(rowsOf('a\nb\nd', html), [['a', 'b'], ['', 'd']]);
  });

  it('keeps words struck out, however the markup says it', () => {
    const html = '<table><tr><td>a</td><td>b</td></tr><tr><td><s>old</s> new</td><td><span style="text-decoration: line-through">gone</span></td></tr></table>';
    const table = pastedTable('a\tb\nold new\tgone', html);
    assert.ok(table && table !== 'over');
    const written = serializeNode(table);
    assert.equal(written.match(/text-decoration-line:line-through/g)?.length, 2);
    const { slide, diagnostics } = compileSlide(`<section id="s">${written}</section>`, { id: 's' });
    assert.deepEqual(diagnostics.filter((d) => d.level !== 'lint'), []);
    assert.deepEqual((slide.children[0] as TableNode).rows[1]!.cells.map((cell) => cell.runs), table.rows[1]!.cells.map((cell) => cell.runs));
    assert.equal(rowsOf('old new\tgone', '<table><tr><td><s>old</s> new</td><td>gone</td></tr></table>'), undefined);
  });

  it('reads cells that hold paragraphs, lists and boxes', () => {
    const html = '<table><tr><td><p>one</p><p>two</p></td><td><div><b>b</b></div></td></tr><tr><td><ul><li>x</li><li>y</li></ul></td><td style="background:#ffcc00">d</td></tr></table>';
    const table = pastedTable('one\ntwo\nb\nx\ny\nd', html);
    assert.ok(table && table !== 'over');
    assert.deepEqual(cellWords(table), [['one\ntwo', 'b'], ['\u2022 x\n\u2022 y', 'd']]);
    assert.deepEqual(table.rows[0]!.cells[1]!.runs, [{ text: 'b', marks: { b: true } }]);
    assert.equal(table.rows[1]!.cells[1]!.style.background, '#ffcc00');
  });

  it('takes raised digits from the markup and quotes as the application wrote them', () => {
    assert.deepEqual(rowsOf('a\t102\nm2\t"q"', '<table><tr><td>a</td><td>10<sup>2</sup></td></tr><tr><td>m2</td><td>"q"</td></tr></table>'), [['a', '10\u00b2'], ['m2', '"q"']]);
    assert.deepEqual(rowsOf('a\t"q ""r"""\nc\td', '<table><tr><td>a</td><td>q "r"</td></tr><tr><td>c</td><td>d</td></tr></table>'), [['a', 'q "r"'], ['c', 'd']]);
  });

  it('leaves out empty rows and columns around the cells', () => {
    assert.deepEqual(rowsOf('\t\t\n\ta\tb\n\tc\td\n\t\t', ''), [['a', 'b'], ['c', 'd']]);
    assert.deepEqual(rowsOf('a\t\nb\t', ''), [['a', ''], ['b', '']]);
    assert.equal(rowsOf('\u2022\tone\n\u2022\ttwo', ''), undefined);
  });
});

describe('the pictures of copied cells', () => {
  const read = (body: string) => {
    const node = compileSlide(`<section id="s"><table>${body}</table></section>`, { id: 's', lints: false }).slide.children[0];
    assert.ok(node?.kind === 'table');
    return node;
  };
  const table = read('<tr><td><x-icon name="Star"></x-icon></td><td><x-icon name="Star"></x-icon>Gold</td></tr><tr><td><img src="/_blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" alt="Lighthouse"></td><td>4</td></tr>');

  it('are the words that stand for them where a cell has no others', () => {
    assert.equal(copyText(table), 'Star\tGold\nLighthouse\t4');
  });

  it('stay out of the markup for other apps', () => {
    const markup = tableMarkup(table, false);
    assert.doesNotMatch(markup, /<img|<x-icon/);
    assert.deepEqual([...markup.matchAll(/<td[^>]*>([^<]*)</g)].map((match) => match[1]), ['Star', 'Gold', 'Lighthouse', '4']);
  });
});

describe('cells pasted into a grid of any shape', () => {
  it('reads a copied table, and lines of cells that need not be equally long', () => {
    assert.deepEqual(pastedCells('', '<table><tr><td>a</td><td><b>1</b></td></tr><tr><td>b</td><td>2</td></tr></table>'), [['a', '1'], ['b', '2']]);
    assert.deepEqual(pastedCells('a\t1\nb\t2\t9', ''), [['a', '1'], ['b', '2', '9']]);
    assert.deepEqual(pastedCells('a\t1\r\n\r\n', ''), [['a', '1']]);
  });

  it('reads several lines as one column', () => {
    assert.deepEqual(pastedCells('10\n20\n30\n', ''), [['10'], ['20'], ['30']]);
  });

  it('leaves one word to the field', () => {
    assert.equal(pastedCells('10', ''), undefined);
    assert.equal(pastedCells('10\n', '<p>10</p>'), undefined);
    assert.equal(pastedCells('', ''), undefined);
  });

  it('reads a table past the limits of a slide table by its text, and says so when there is none', () => {
    const line = Array.from({ length: 70 }, (_, index) => String(index));
    const html = `<table><tr>${line.map((cell) => `<td>${cell}</td>`).join('')}</tr></table>`;
    assert.deepEqual(pastedCells(line.join('\t'), html), [line]);
    assert.equal(pastedCells('', html), 'over');
  });
});
