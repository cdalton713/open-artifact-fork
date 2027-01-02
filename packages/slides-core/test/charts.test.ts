import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  LIMITS,
  applyCellsToChart,
  chartEditFits,
  chartFitsLimits,
  chartNumberFormat,
  chartToCells,
  compileSlide,
  countSlideCells,
  createSourceDeck,
  formatChartValue,
  normalizeChartSpec,
  parseChartNumber,
  pasteIntoChart,
  patchSourceSlide,
  readPackedRows,
  readSourceSlide,
  removeChartRow,
  removeChartSeries,
  renderChartSvg,
  serializeSlide,
  tableAsCells,
  transposeChart,
  typeIntoChart,
  updateNodeAt,
  withAutoLabels,
  withSeriesKind,
  withSeriesOnAxis,
  type ChartNode,
  type ChartSpec,
} from '../src/index.ts';

const TABLE = '<table><tr><th>Quarter</th><th>North</th></tr><tr><td>Q1</td><td>12</td></tr></table>';
const compiled = (html: string): ReturnType<typeof compileSlide> => compileSlide(html, { id: 'c', lints: false });
const savedWith = (node: ChartNode): string =>
  serializeSlide({ ...compiled('<section id="c"></section>').slide, children: [node] });
const chartOf = (html: string): ChartNode => {
  const node = compiled(html).slide.children[0];
  assert.ok(node?.kind === 'chart');
  return node;
};

describe('chart alt text', () => {
  it('survives a save, on one line and within the length a picture keeps', () => {
    const node = chartOf(`<section id="c"><x-chart kind="bar" alt="  two\n words ">${TABLE}</x-chart></section>`);
    assert.equal(node.alt, 'two words');
    const saved = savedWith(node);
    assert.match(saved, / alt="two words"/);
    assert.equal(chartOf(saved).alt, 'two words');

    const typed = savedWith({ ...node, alt: `a\nb ${'x'.repeat(LIMITS.alt)}` });
    assert.match(typed, new RegExp(` alt="a b x{${LIMITS.alt - 4}}"`));
    assert.equal(serializeSlide(compiled(typed).slide), typed);
  });

  it('stays out of the markup until the chart has one', () => {
    const node = chartOf(`<section id="c"><x-chart>${TABLE}</x-chart></section>`);
    assert.equal(node.alt, undefined);
    assert.doesNotMatch(savedWith(node), / alt=/);
  });

  it('is kept when a source slide moves the chart, and written back when it changes', () => {
    const deck = createSourceDeck('');
    const html = `<section id="c">\n  <x-chart kind="column" alt="Sales  by quarter" style="position:absolute;left:100px;top:120px;width:900px;height:520px">${TABLE}</x-chart>\n</section>`;
    const { slide } = readSourceSlide(html, deck, { id: 'c', lints: false });
    const moved = updateNodeAt(slide, [0], (node) => ({ ...node, style: { ...node.style, left: '140px' } }));
    assert.match(patchSourceSlide(html, slide, moved, deck, { id: 'c', index: 0 }) ?? '', /alt="Sales  by quarter" style="[^"]*left:\s*140px/);
    const renamed = updateNodeAt(slide, [0], (node) => (node.kind === 'chart' ? { ...node, alt: 'Sales' } : node));
    assert.match(patchSourceSlide(html, slide, renamed, deck, { id: 'c', index: 0 }) ?? '', / alt="Sales"/);
  });
});

/** An `<x-chart>` of one row per entry, its cells separated by `|`. */
const chartOfRows = (rows: readonly string[], attributes = 'kind="column"'): string =>
  `<section id="c"><x-chart ${attributes}><table>${rows
    .map((row, index) => `<tr>${row.split('|').map((cell) => (index === 0 ? `<th>${cell}</th>` : `<td>${cell}</td>`)).join('')}</tr>`)
    .join('')}</table></x-chart></section>`;
const specOf = (rows: readonly string[], attributes?: string): ChartSpec => chartOf(chartOfRows(rows, attributes)).chart;
const valuesOf = (chart: ChartSpec | null): Array<Array<number | null>> => chart!.series.map((series) => series.values);
const messagesOf = (html: string): Array<[string, string]> =>
  compiled(html).diagnostics.map(({ level, message }) => [level, message.replace('slide "c": ', '')]);

describe('numbers in chart cells', () => {
  it('reads units, signs and separators, and keeps the format they were written in', () => {
    const cases: Array<[string[], number[], string | undefined]> = [
      [['$1.2M', '$950K'], [1200000, 950000], '"$"#,##0.0,,"M"'],
      [['$1.2M', '$3M'], [1.2, 3], '"$"#,##0.0"M"'],
      [['\u20ac1.234', '\u20ac2.500'], [1234, 2500], '"\u20ac"#,##0'],
      [['12%', '7.5%'], [12, 7.5], '#,##0.0"%"'],
      [['(500)', '\u22123'], [-500, -3], undefined],
      [['\u20b912,34,567'], [1234567], '"\u20b9"#,##0'],
      [['1.234,5', '2'], [1234.5, 2], undefined],
    ];
    for (const [cells, values, format] of cases) {
      const chart = specOf(['|Sales', ...cells.map((cell, row) => `r${row}|${cell}`)]);
      assert.deepEqual([valuesOf(chart)[0], chart.format], [values, format], cells.join(' '));
    }
  });

  it('gives series in different units a format each', () => {
    const chart = specOf(['|Sales|Margin', 'Q1|$1,200|12%', 'Q2|$900|9%']);
    assert.equal(chart.format, undefined);
    assert.deepEqual(chart.series.map((series) => series.labelsFormat), ['"$"#,##0', '#,##0"%"']);
    assert.deepEqual(valuesOf(chart), [[1200, 900], [12, 9]]);
  });

  it('settles a lone separator by the language of the slide', () => {
    const grid = (cell: string): string[][] => [['', 'a'], ['x', cell]];
    const empty = specOf(['|a', 'x|0']);
    assert.deepEqual(valuesOf(applyCellsToChart(empty, grid('1.234'), 'de-DE')), [[1234]]);
    assert.deepEqual(valuesOf(applyCellsToChart(empty, grid('1,234'), 'de-DE')), [[1.234]]);
    assert.deepEqual(valuesOf(applyCellsToChart(empty, grid('1,234'), 'en-US')), [[1234]]);
    assert.equal(chartToCells(specOf(['|a', 'x|1234.5']), 'de-DE')[1]![1], '1234,5');
  });

  it('shares its reading with numbers that come without a table', () => {
    assert.equal(parseChartNumber('$1.2M'), 1200000);
    assert.equal(parseChartNumber('12%'), 12);
    assert.equal(parseChartNumber('n/a'), null);
  });

  it('formats values the way their units say, grouped as the language writes them', () => {
    assert.equal(formatChartValue(1200000, '"$"#,##0.0,,"M"'), '$1.2M');
    assert.equal(formatChartValue(7.5, '#,##0.0"%"'), '7.5%');
    assert.equal(formatChartValue(0.075, '0.0%'), '7.5%');
    assert.equal(formatChartValue(-1234567, '#,##0', 'de-DE'), '-1.234.567');
    assert.equal(formatChartValue(-1234567, '"$"#,##0', 'it-IT'), '-$1.234.567');
  });
});

describe('text in chart cells', () => {
  const numbers: Array<[string, number]> = [
    ['<s>5</s> 7', 7],
    ['42<sup>2</sup>', 42],
    ['5<sup>1</sup>', 5],
    ['1<br>2', 12],
  ];
  const words: Array<[string, string]> = [
    ['10<sup>6</sup>', '10\u2076'],
    ['3 m<sup>2</sup>', '3 m\u00b2'],
  ];

  it('leaves struck words and note marks out of a number', () => {
    for (const [cell, value] of numbers) {
      assert.deepEqual(valuesOf(specOf(['|a', `x|${cell}`])), [[value]], cell);
      assert.deepEqual(messagesOf(chartOfRows(['|a', `x|${cell}`])), [], cell);
    }
  });

  it('reports a power or a unit as words, and leaves the point out', () => {
    for (const [cell, said] of words) {
      assert.deepEqual(messagesOf(chartOfRows(['|a', `x|${cell}`])), [
        ['unsupported', `<x-chart> cell "${said}" is not a number \u2014 write a number or leave it empty`],
      ]);
      assert.deepEqual(valuesOf(specOf(['|a', `x|${cell}`])), [[null]]);
    }
  });

  it('writes raised letters of a name as characters, and keeps its lines', () => {
    const chart = specOf(['|m<sup>2</sup>', 'x<sup>-1</sup>|1', 'North<br>  East|2']);
    assert.equal(chart.series[0]!.name, 'm\u00b2');
    assert.deepEqual(chart.categories, ['x\u207b\u00b9', 'North\nEast']);
  });

  it('keeps six lines of two hundred characters, and never half a character', () => {
    const chart = normalizeChartSpec({
      kind: 'column',
      title: Array.from({ length: 8 }, (_, line) => `line ${line}`).join('\n'),
      categories: [`${'x'.repeat(199)}\u{1f600}`],
      series: [{ name: 'a', values: [1] }],
    });
    assert.equal(chart.title!.split('\n').length, 6);
    assert.equal(chart.categories[0], 'x'.repeat(199));
  });
});

describe('what an <x-chart> is told about its table', () => {
  it('asks for headings when the first row is numbers', () => {
    const html = '<section id="c"><x-chart kind="column"><table><tr><td>a</td><td>1</td></tr><tr><td>b</td><td>2</td></tr></table></x-chart></section>';
    assert.deepEqual(messagesOf(html), [
      ['error', '<x-chart> needs a first row of <th> headings, one for each column, the names column included'],
    ]);
    assert.deepEqual(valuesOf(chartOf(html).chart), [[2]]);
  });

  it('asks for plain cells, and still draws the chart', () => {
    const message = '<x-chart> holds one <table> of plain cells \u2014 put notes beside it, and merge no cells';
    for (const extra of ['<tr><td colspan="2">a</td></tr>', '<tr><td>a</td><td rowspan="2">1</td></tr>']) {
      const html = `<section id="c"><x-chart kind="column"><table><tr><th></th><th>n</th></tr>${extra}</table></x-chart></section>`;
      assert.deepEqual(messagesOf(html), [['error', message]]);
      assert.equal(chartOf(html).chart.categories.length, 1);
    }
    assert.deepEqual(messagesOf(`<section id="c"><x-chart kind="column">${TABLE}<p>Source: sales</p></x-chart></section>`), [['error', message]]);
  });

  it('names the shape of rows written as text', () => {
    const html = '<section id="c"><x-chart kind="column"><table><tr><th></th><th>n</th></tr><tr><td colspan="2" data-rows>a|1; b</td></tr></table></x-chart></section>';
    assert.deepEqual(messagesOf(html), [
      ['error', '<x-chart> data-rows holds name|number rows with ; between them, and \\ before a | or ; in a name'],
    ]);
    assert.deepEqual(valuesOf(chartOf(html).chart), [[1, null]]);
  });

  it('draws nothing without a table of data', () => {
    for (const inside of ['', '<table><tr><th>a</th></tr><tr><td>b</td></tr></table>']) {
      const html = `<section id="c"><x-chart kind="column">${inside}</x-chart></section>`;
      assert.match(messagesOf(html)[0]![1], /^<x-chart> holds a <table> of its data/);
      assert.equal(compiled(html).slide.children.length, 0);
    }
  });

  it('quotes an unknown kind, setting and heading', () => {
    const html = '<section id="c"><x-chart kind="pyramid" legend="middle"><table><tr><th></th><th data-axis="up" data-foo="1">n</th></tr><tr><td>a</td><td>1</td></tr></table></x-chart></section>';
    const said = messagesOf(html);
    assert.deepEqual(said.map(([level]) => level), ['unsupported', 'unsupported', 'unsupported', 'unsupported']);
    assert.match(said[0]![1], /^<x-chart kind="pyramid"> \u2014 one of column, .*; drawn as column$/);
    assert.equal(said[1]![1], '<x-chart> legend="middle" is not a value it takes \u2014 dropped');
    assert.equal(said[2]![1], '<x-chart> heading data-axis="up" is dropped: not a value it takes');
    assert.match(said[3]![1], /^<x-chart> heading data-foo="1" is dropped \u2014 a series takes data-/);
  });

  it('refuses more data than a chart holds', () => {
    const rows = (count: number, group: string): string =>
      Array.from({ length: count }, (_, row) => `<tr><td${group}>r${row}</td><td>${row}</td></tr>`).join('');
    const html = (count: number, group: string): string =>
      `<section id="c"><x-chart kind="column"><table><tr><th></th><th>n</th></tr>${rows(count, group)}</table></x-chart></section>`;
    const tooLarge = (source: string): boolean => messagesOf(source).some(([level, message]) => level === 'error' && message.includes('KB of data, in 200 series at most'));
    assert.equal(tooLarge(html(2100, ' data-group="g"')), true);
    assert.equal(tooLarge(html(100, ' data-group="g"')), false);
    assert.equal(tooLarge(html(2100, '')), false);
    assert.equal(chartFitsLimits(18980, 1), true);
    assert.equal(chartFitsLimits(18981, 1), false);
    assert.equal(chartFitsLimits(1, 201), false);
  });

  it('counts what a chart holds with the cells of its slide', () => {
    const result = compiled(chartOfRows(['|n', 'a|1', 'b|2']));
    assert.equal(result.cells, 9);
    assert.equal(countSlideCells(result.slide), 9);
  });
});

describe('the styles of a chart', () => {
  const styled = (style: string) => compileSlide(`<section id="c"><x-chart kind="bar" style="${style}">${TABLE}</x-chart></section>`, { id: 'c' });
  const kept = {
    padding: '10px 20px',
    background: '#fff4e0',
    color: '#112233',
    'font-size': '30px',
    'font-weight': '700',
    border: '2px solid #ff0000',
    'border-radius': '12px',
    'box-shadow': '0 2px 4px #000000',
  };
  const written = Object.entries(kept).map(([property, value]) => `${property}: ${value}`).join('; ');

  it('are those of its frame and its text, kept through a save', () => {
    const { slide, diagnostics } = styled(written);
    assert.deepEqual(slide.children[0]!.style, kept);
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(chartOf(serializeSlide(slide)).style, kept);
  });

  it('come from the classes of a source slide too', () => {
    const { slide } = readSourceSlide(`<section id="c"><x-chart class="card" kind="bar">${TABLE}</x-chart></section>`, createSourceDeck(`.card { ${written} }`), { id: 'c', lints: false });
    assert.deepEqual(slide.children[0]!.style, kept);
  });

  it('take text down to 2 px, also in the font shorthand', () => {
    const sizes = ['font-size: 1px', 'font-size: 2px', 'font: 700 2px sans-serif'].map((style) => styled(style).slide.children[0]!.style['font-size']);
    assert.deepEqual(sizes, ['2px', '2px', '2px']);
  });

  it('leave out what a chart sets itself, without a word about it', () => {
    const { slide, diagnostics } = styled('font: italic 700 30px/1.5 sans-serif; font-style: italic; line-height: 2; letter-spacing: 1px; text-align: center; text-transform: uppercase; white-space: nowrap; text-wrap: balance');
    assert.deepEqual(slide.children[0]!.style, { 'font-weight': '700', 'font-size': '30px', 'font-family': 'sans-serif' });
    assert.deepEqual(diagnostics.map(({ message }) => message), ['slide "c": <x-chart> font shorthand expanded']);
  });
});

describe('series of a chart', () => {
  const chart = normalizeChartSpec({
    kind: 'column',
    format: '$#,##0',
    yFormat: '$0',
    categories: ['a', 'b'],
    series: [{ name: 'x', values: [1, 2] }, { name: 'y', values: [0.3, 0.4], labelsFormat: '0%', width: 6 }],
  });

  it('take their number format to the axis that measures them', () => {
    const right = withSeriesOnAxis(chart, 1, 'right');
    assert.deepEqual(right.series.map(({ axis, labelsFormat }) => [axis, labelsFormat]), [[undefined, undefined], ['right', undefined]]);
    assert.deepEqual([right.format, right.y2Format, right.yFormat], ['$#,##0', '0%', '$0']);
    const back = withSeriesOnAxis(right, 1, 'left');
    assert.deepEqual(back.series.map(({ axis, labelsFormat }) => [axis, labelsFormat]), [[undefined, '$#,##0'], [undefined, '0%']]);
    assert.deepEqual([back.format, back.y2Format], [undefined, undefined]);
  });

  it('keep the width of their line only while they stay lines', () => {
    const line = withSeriesKind(chart, 1, 'line');
    assert.deepEqual([line.series[1]!.kind, line.series[1]!.width], ['line', undefined]);
    const thick = { ...line, series: [line.series[0]!, { ...line.series[1]!, width: 6 }] };
    assert.equal(withSeriesKind(thick, 1, 'line').series[1]!.width, 6);
    const bars = withSeriesKind(thick, 1, 'column');
    assert.deepEqual([bars.series[1]!.kind, bars.series[1]!.width], [undefined, undefined], 'the kind of the chart itself');
    assert.equal(line.series[0], chart.series[0]);
  });
});

describe('the ways a chart can be written', () => {
  const twoSeries = ['|Sales|Margin', 'Q1|10|1', 'Q2|20|2'];

  it('takes settings that stand for several others', () => {
    assert.equal(specOf(twoSeries, 'kind="bar" stacked="on"').stack, 'stacked');
    assert.equal(specOf(twoSeries, 'kind="bar" stacked="percent"').stack, 'percent');
    assert.deepEqual(specOf(twoSeries, 'kind="line" smooth="on"').series.map((series) => series.smooth), [true, true]);
    assert.deepEqual(specOf(twoSeries, 'kind="column" right-series="Margin" line-series="2"').series.map(({ axis, kind }) => [axis, kind]), [[undefined, undefined], ['right', 'line']]);
    assert.equal(specOf(twoSeries, 'kind="column" axis-y="Revenue"').yTitle, 'Revenue');
    assert.equal(specOf(twoSeries, 'kind="column" grid="off"').yGrid, false);
    assert.equal(specOf(twoSeries, 'kind="waterfall"').waterfall, 'joined');
    assert.equal(specOf(twoSeries, 'kind="radar"').radar, 'lines');
    assert.equal(specOf(twoSeries, 'kind="funnel"').funnel, true);
    assert.equal(specOf(twoSeries, 'kind="column" title="Sales"').title, 'Sales');
  });

  it('writes them back as the settings themselves', () => {
    const node = chartOf(chartOfRows(twoSeries, 'kind="waterfall" stacked="on" axis-y="Revenue"'));
    const saved = savedWith(node);
    assert.match(saved, /kind="column"/);
    assert.doesNotMatch(saved, /stacked=|axis-y=/);
    assert.deepEqual(chartOf(saved).chart, node.chart);
  });

  it('keeps the groups of its rows', () => {
    const html = '<section id="c"><x-chart kind="column"><table><tr><th></th><th>n</th></tr><tr><td data-group=" H1 ">Q1</td><td>1</td></tr><tr><td>Q2</td><td>2</td></tr></table></x-chart></section>';
    const node = chartOf(html);
    assert.deepEqual(node.chart.groups, { 0: 'H1' });
    assert.match(savedWith(node), /<td data-group="H1">Q1<\/td>/);
    assert.deepEqual(chartOf(savedWith(node)).chart, node.chart);
  });

  it('writes long runs of plain rows as text, and reads them back', () => {
    const chart = normalizeChartSpec({
      kind: 'line',
      categories: Array.from({ length: 400 }, (_, row) => (row === 3 ? 'a|b;c\\d' : `r${row}`)),
      groups: { 5: 'Later' },
      series: [{ name: 'n', values: Array.from({ length: 400 }, (_, row) => (row === 7 ? null : row / 4)) }],
    });
    const node: ChartNode = { ...chartOf(chartOfRows(['|n', 'a|1'])), chart };
    const saved = savedWith(node);
    assert.equal(saved.match(/<tr>/g)!.length, 4);
    assert.deepEqual(chartOf(saved).chart, chart);
    assert.deepEqual(readPackedRows('[2,"a",1,"b",null]'), [['a', '1'], ['b', '']]);
  });

  it('is written out in full when a source slide changes its data', () => {
    const deck = createSourceDeck('');
    const html = chartOfRows(['|Sales', 'Q1|$1.2M', 'Q2|$950K'], 'kind="waterfall" stacked="on" title="Sales" style="position:absolute;left:100px;top:120px;width:900px;height:520px"');
    const { slide } = readSourceSlide(html, deck, { id: 'c', lints: false });
    const typed = updateNodeAt(slide, [0], (node) =>
      node.kind === 'chart' ? { ...node, chart: typeIntoChart(node.chart, { row: 1, column: 1 }, [['$2M']])! } : node,
    );
    const patched = patchSourceSlide(html, slide, typed, deck, { id: 'c', index: 0 }) ?? '';
    assert.doesNotMatch(patched, /stacked=|title="Sales"/);
    assert.match(patched, /<caption>Sales<\/caption>/);
    const again = chartOf(patched).chart;
    assert.deepEqual(valuesOf(again), [[2000000, 950000]]);
    assert.equal(again.format, '"$"#,##0.0,,"M"');
    assert.equal(again.waterfall, 'joined');
  });
});

describe('typing and pasting into a chart', () => {
  const chart = specOf(['|a|b', 'x|1|2', 'y|3|4']);

  it('keeps the formats and reads typed text in them', () => {
    const shares = normalizeChartSpec({ ...chart, format: '0%' });
    assert.equal(typeIntoChart(shares, { row: 1, column: 1 }, [['5']])!.series[0]!.values[0], 0.05);
    assert.equal(chartToCells(typeIntoChart(shares, { row: 1, column: 1 }, [['5']])!)[1]![1], '5%');
  });

  it('leaves the chart as it was when a cell is given words', () => {
    assert.equal(typeIntoChart(chart, { row: 1, column: 1 }, [['soon']]), chart);
    assert.equal(typeIntoChart(chart, { row: 1, column: 1 }, [['']])!.series[0]!.values[0], null);
  });

  it('adds the row or series a cell past the edge needs', () => {
    const wider = typeIntoChart(chart, { row: 3, column: 3 }, [['9']])!;
    assert.deepEqual(wider.categories, ['x', 'y', '']);
    assert.deepEqual(wider.series[2]!.values, [null, null, 9]);
    assert.equal(typeIntoChart(chart, { row: 1, column: 201 }, [['9']]), null);
  });

  it('takes a table with names as the data, and one without as cells', () => {
    const replaced = pasteIntoChart(chart, { row: 0, column: 0 }, [['', 'Sales'], ['Q1', '$5'], ['Q2', '$6']])!;
    assert.deepEqual([replaced.categories, valuesOf(replaced), replaced.format], [['Q1', 'Q2'], [[5, 6]], '"$"#,##0']);
    const filled = pasteIntoChart(chart, { row: 1, column: 1 }, [['7', '8']])!;
    assert.deepEqual(valuesOf(filled), [[7, 3], [8, 4]]);
  });

  it('is as wide as the first row of what is pasted', () => {
    const pasted = pasteIntoChart(chart, { row: 1, column: 0 }, [['a', '1'], ['b', '2', '9']])!;
    assert.equal(pasted.series.length, 2);
    assert.deepEqual(tableAsCells([['1', '2'], ['3', '4']]), [['', '', ''], ['1', '1', '2'], ['2', '3', '4']]);
  });

  it('removes a row with its marks, and the last series down to an empty one', () => {
    const marked = normalizeChartSpec({ ...chart, groups: { 0: 'H1' }, series: chart.series.map((series) => ({ ...series, points: { 1: { color: '#ff0000' } } })) });
    const shorter = removeChartRow(marked, 0);
    assert.deepEqual(shorter.groups, { 0: 'H1' });
    assert.deepEqual(shorter.series[0]!.points, { 0: { color: '#ff0000' } });
    assert.deepEqual(removeChartSeries(removeChartSeries(chart, 0), 0).series, [{ name: '', values: [null, null] }]);
  });

  it('turns rows into series', () => {
    const turned = transposeChart(chart)!;
    assert.deepEqual(turned.categories, ['a', 'b']);
    assert.deepEqual(turned.series.map((series) => [series.name, series.values]), [['x', [1, 2]], ['y', [3, 4]]]);
  });

  it('takes an edit the slide has room for, and one that makes a full chart no larger', () => {
    const wider = typeIntoChart(chart, { row: 3, column: 1 }, [['5']])!;
    assert.equal(chartEditFits(chart, wider, 4), true);
    assert.equal(chartEditFits(chart, wider, 3), false);
    assert.equal(chartEditFits(chart, chart, -50), true);
    assert.equal(chartEditFits(wider, chart, -50), true);
    const wordy = { ...chart, categories: chart.categories.map(() => 'w'.repeat(200_000)) };
    assert.equal(chartEditFits(chart, wordy, 100), false);
    assert.equal(chartEditFits(wordy, { ...wordy, title: undefined }, 100), true);
  });

  it('names the format each series is shown in', () => {
    const mixed = normalizeChartSpec({ ...chart, format: '#,##0', y2Format: '0%', series: [{ ...chart.series[0]!, labelsFormat: '0.0' }, { ...chart.series[1]!, axis: 'right' }] });
    assert.deepEqual(mixed.series.map((series) => chartNumberFormat(mixed, series)), ['0.0', '0%']);
    assert.equal(chartNumberFormat(chart, chart.series[0]!), undefined);
  });
});

describe('labels that suit the data', () => {
  const sized = (kind: ChartSpec['kind'], rows: number, series: number, more: Partial<ChartSpec> = {}): ChartSpec =>
    normalizeChartSpec({
      kind,
      categories: Array.from({ length: rows }, (_, row) => `r${row}`),
      series: Array.from({ length: series }, (_, index) => ({ name: `s${index}`, values: Array.from({ length: rows }, () => 1) })),
      ...more,
    });
  const labelled = (chart: ChartSpec): Array<string | boolean | undefined> => {
    const next = withAutoLabels(chart);
    return [next.labels, next.yLabels, next.yGrid];
  };

  it('prints the numbers of a few bars in place of the axis', () => {
    assert.deepEqual(labelled(sized('column', 16, 1)), ['value', false, false]);
    assert.deepEqual(labelled(sized('column', 17, 1)), [undefined, undefined, undefined]);
    assert.deepEqual(labelled(sized('column', 4, 2)), ['value', false, false]);
    assert.deepEqual(labelled(sized('column', 5, 2)), [undefined, undefined, undefined]);
    assert.deepEqual(labelled(sized('column', 8, 2, { stack: 'stacked' })), ['value', false, false]);
    assert.deepEqual(labelled(sized('bar', 8, 2)), ['value', false, false]);
    assert.deepEqual(labelled(sized('line', 2, 1, { labels: 'value', yGrid: false })), [undefined, undefined, undefined]);
  });

  it('labels a pie and a ring with shares, and keeps the format of the numbers', () => {
    const pie = withAutoLabels(sized('pie', 3, 1, { labels: 'value', labelsFormat: '$#,##0', legend: 'top' }));
    assert.deepEqual([pie.labels, pie.format, pie.legend], ['name percent', '$#,##0', undefined]);
    assert.equal(withAutoLabels(sized('doughnut', 3, 1)).labels, 'percent');
  });
});

describe('labels that can be typed over', () => {
  const targets = (chart: ChartSpec): unknown[] =>
    renderChartSvg(chart, { width: 720, height: 440 }).hits.map((hit) => hit.target).filter((target) => target.part === 'value');

  it('offers the number of every bar, point and slice that shows one', () => {
    const rows = ['|a|b', 'x|1|2', 'y|3|4'];
    const all = [[0, 0], [0, 1], [1, 0], [1, 1]].map(([series, index]) => ({ part: 'value', series, index }));
    for (const kind of ['column', 'bar', 'line']) {
      const found = targets(specOf(rows, `kind="${kind}" labels="value"`));
      assert.equal(found.length, 4, kind);
      for (const target of all) assert.ok(found.some((one) => JSON.stringify(one) === JSON.stringify(target)), kind);
      assert.deepEqual(targets(specOf(rows, `kind="${kind}"`)), [], kind);
    }
    assert.equal(targets(specOf(['|n', 'x|1', 'y|3'], 'kind="pie" labels="name percent"')).length, 2);
  });

  it('offers the name where a label shows only that', () => {
    const chart = specOf(['|n', 'x|1', 'y|3'], 'kind="pie" labels="name" legend="none"');
    assert.deepEqual(targets(chart), []);
    const names = renderChartSvg(chart, { width: 720, height: 440 }).hits.filter((hit) => hit.target.part === 'category');
    assert.deepEqual(names.map((hit) => hit.text), ['x', 'y']);
  });

  it('draws the words written for one value in place of its number, or nothing', () => {
    const cells = (attributes: string, mode = 'value'): ChartSpec =>
      chartOf(`<section id="c"><x-chart kind="column" labels="${mode}"><table><tr><th></th><th>a</th></tr><tr><td>x</td><td ${attributes}>1</td></tr><tr><td>y</td><td>3</td></tr></table></x-chart></section>`).chart;
    const drawn = (chart: ChartSpec): Array<[string, string]> =>
      renderChartSvg(chart, { width: 720, height: 440 }).hits.filter((hit) => hit.target.part === 'value' || hit.target.part === 'label').map((hit) => [hit.target.part, hit.text]);
    assert.deepEqual(drawn(cells('data-label="Best &amp; first"')), [['label', 'Best & first'], ['value', '3']]);
    assert.deepEqual(drawn(cells('data-label="none"')), [['value', '3']]);
    assert.deepEqual(drawn(cells('data-label=""', 'none')), [['value', '1']], 'one value labelled in a chart without labels');
  });

  it('keeps the words written for one value through a save', () => {
    for (const label of ['Best & first', '', null]) {
      const chart = normalizeChartSpec({ kind: 'column', categories: ['x'], series: [{ name: 'a', values: [1], points: { 0: { label } } }] });
      assert.deepEqual(chart.series[0]!.points, { 0: { label } });
      const html = savedWith({ ...chartOf(chartOfRows(['|a', 'x|1'])), chart });
      assert.equal(chartOf(html).chart.series[0]!.points?.[0]?.label, label);
      const deck = createSourceDeck('');
      const source = chartOfRows(['|a', 'x|1']);
      const { slide } = readSourceSlide(source, deck, { id: 'c', lints: false });
      const changed = updateNodeAt(slide, [0], (node) => (node.kind === 'chart' ? { ...node, chart: { ...node.chart, series: chart.series } } : node));
      const written = patchSourceSlide(source, slide, changed, deck, { id: 'c', index: 0 }) ?? '';
      assert.equal(chartOf(written).chart.series[0]!.points?.[0]?.label, label);
    }
  });
});
