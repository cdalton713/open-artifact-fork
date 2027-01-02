import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeChartSpec, type ChartSeriesSpec, type ChartSpec } from '@openartifactsai/slides-core';
import { buildChartXml } from '../src/services/export/chart-pptx.ts';

type Raw = Partial<ChartSpec>;

const written = (chart: Raw): string => buildChartXml(normalizeChartSpec(chart), 'rId1');
/** Every element with this name, as written. */
const all = (xml: string, tag: string): string[] => [...xml.matchAll(new RegExp(`<c:${tag}[ >].*?</c:${tag}>`, 'gs'))].map((match) => match[0]);
const one = (xml: string, tag: string): string => {
  const found = all(xml, tag);
  assert.equal(found.length, 1, `${found.length} of ${tag}`);
  return found[0]!;
};
const settings = (xml: string, tag: string): string[] => [...xml.matchAll(new RegExp(`<c:${tag} val="([^"]*)"/>`, 'g'))].map((match) => match[1]!);
const numbers = (xml: string): string[] => [...xml.matchAll(/<c:pt idx="\d+"><c:v>([^<]*)<\/c:v>/g)].map((match) => match[1]!);

const quarters = ['Q1', 'Q2', 'Q3'];
const sales = { name: 'Sales', values: [30, 45, 60] };
const costs = { name: 'Costs', values: [20, 25, 15] };

describe('the kind of an exported chart', () => {
  it('is a native one for every kind there is', () => {
    const kinds: ReadonlyArray<[Raw, string]> = [
      [{ kind: 'column', categories: quarters, series: [sales] }, 'barChart'],
      [{ kind: 'bar', categories: quarters, series: [sales] }, 'barChart'],
      [{ kind: 'line', categories: quarters, series: [sales] }, 'lineChart'],
      [{ kind: 'area', categories: quarters, series: [sales] }, 'areaChart'],
      [{ kind: 'pie', categories: quarters, series: [sales] }, 'pieChart'],
      [{ kind: 'pie', tilt: 30, categories: quarters, series: [sales] }, 'pie3DChart'],
      [{ kind: 'doughnut', categories: quarters, series: [sales] }, 'doughnutChart'],
      [{ kind: 'scatter', categories: ['1', '2', '3'], series: [sales] }, 'scatterChart'],
      [{ kind: 'scatter', categories: ['1', '2', '3'], series: [sales, { ...costs, sizes: true }] }, 'bubbleChart'],
      [{ kind: 'line', radar: 'lines', categories: quarters, series: [sales] }, 'radarChart'],
      [{ kind: 'column', waterfall: 'joined', categories: quarters, series: [sales] }, 'barChart'],
      [{ kind: 'bar', funnel: true, categories: quarters, series: [sales] }, 'barChart'],
    ];
    for (const [chart, tag] of kinds) assert.equal(all(written(chart), tag).length, 1, tag);
  });

  it('keeps the way bars lie, stand on each other and leave room', () => {
    const bar = one(written({ kind: 'bar', stack: 'stacked', gap: 80, categories: quarters, series: [sales, costs] }), 'barChart');
    assert.deepEqual([settings(bar, 'barDir'), settings(bar, 'grouping'), settings(bar, 'gapWidth'), settings(bar, 'overlap')], [['bar'], ['stacked'], ['80'], ['100']]);
    const column = one(written({ kind: 'column', stack: 'percent', categories: quarters, series: [sales, costs] }), 'barChart');
    assert.deepEqual([settings(column, 'barDir'), settings(column, 'grouping'), settings(column, 'gapWidth')], [['col'], ['percentStacked'], ['60']]);
  });

  it('tilts a pie and leaves a ring its hole', () => {
    assert.match(one(written({ kind: 'pie', tilt: 30, angle: 90, categories: quarters, series: [sales] }), 'view3D'), /rotX val="30".*rotY val="90"/);
    assert.deepEqual(settings(written({ kind: 'doughnut', categories: quarters, series: [sales] }), 'holeSize'), ['60']);
    assert.deepEqual(settings(written({ kind: 'doughnut', hole: 45, categories: quarters, series: [sales] }), 'holeSize'), ['45']);
  });

  it('gives each bubble its size', () => {
    const xml = written({ kind: 'scatter', bubbleBy: 'width', categories: ['1', '2', '3'], series: [sales, { ...costs, sizes: true }] });
    assert.equal(all(xml, 'ser').length, 1);
    assert.deepEqual(numbers(one(xml, 'bubbleSize')), ['20', '25', '15']);
    assert.deepEqual(settings(xml, 'sizeRepresents'), ['w']);
  });

  it('puts a line over columns on an axis of its own', () => {
    const xml = written({ kind: 'column', categories: quarters, series: [sales, { name: 'Share', values: [0.2, 0.3, 0.4], kind: 'line', axis: 'right' }] });
    const [columns, line] = [one(xml, 'barChart'), one(xml, 'lineChart')];
    assert.notDeepEqual(settings(columns, 'axId'), settings(line, 'axId'));
    assert.deepEqual(all(xml, 'valAx').map((axis) => settings(axis, 'axPos')[0]), ['l', 'r']);
    assert.deepEqual(all(xml, 'catAx').map((axis) => settings(axis, 'delete')[0]), ['0', '1']);
  });
});

describe('charts an office program does not have', () => {
  const unpainted = /<\/c:tx><c:spPr><a:noFill\/><a:ln><a:noFill\/><\/a:ln><\/c:spPr>/;

  it('lift the bars of a waterfall on a series nobody sees', () => {
    const [room, bars] = all(written({ kind: 'column', waterfall: 'joined', categories: quarters, series: [{ name: 'Cash', values: [50, 30, -20] }] }), 'ser');
    assert.match(room!, unpainted);
    assert.deepEqual(numbers(one(room!, 'val')), ['0', '50', '60']);
    assert.doesNotMatch(bars!, unpainted);
    assert.deepEqual(numbers(one(bars!, 'val')), ['50', '30', '20']);
  });

  it('centre the bars of a funnel the same way, on an axis as wide as the widest', () => {
    const xml = written({ kind: 'bar', funnel: true, categories: quarters, series: [{ name: 'Leads', values: [100, 60, 20] }] });
    const [room, bars] = all(xml, 'ser');
    assert.match(room!, unpainted);
    assert.deepEqual(numbers(one(room!, 'val')), ['0', '20', '40']);
    assert.deepEqual(numbers(one(bars!, 'val')), ['100', '60', '20']);
    const axis = one(xml, 'valAx');
    assert.deepEqual([settings(axis, 'min'), settings(axis, 'max'), settings(axis, 'delete')], [['0'], ['100'], ['1']]);
  });

  it('write the sums over stacks on a line nobody sees', () => {
    const xml = written({ kind: 'column', stack: 'stacked', totals: true, categories: quarters, series: [sales, costs] });
    const sums = one(xml, 'lineChart');
    assert.match(sums, /<c:spPr><a:ln><a:noFill\/><\/a:ln><\/c:spPr>/);
    assert.deepEqual(numbers(one(sums, 'val')), ['50', '70', '75']);
    assert.deepEqual([settings(sums, 'dLblPos'), settings(sums, 'showVal')], [['t'], ['1']]);
    assert.match(one(xml, 'legendEntry'), /<c:idx val="2"\/><c:delete val="1"\/>/);
  });
});

describe('the axes of an exported chart', () => {
  const ends = (axis: string): string[][] => [settings(axis, 'min'), settings(axis, 'max'), settings(axis, 'majorUnit')];

  it('have the ends and the step the chart asks for', () => {
    assert.deepEqual(ends(one(written({ kind: 'column', yMin: 10, yMax: 90, yStep: 20, categories: quarters, series: [sales] }), 'valAx')), [['10'], ['90'], ['20']]);
  });

  it('are left to the program without them, but for the step', () => {
    assert.deepEqual(ends(one(written({ kind: 'column', categories: quarters, series: [sales] }), 'valAx')), [[], [], ['20']]);
  });

  it('are both written out where there are two, so that their steps stay level', () => {
    const xml = written({ kind: 'column', categories: quarters, series: [sales, { name: 'Share', values: [2, 3, 4], kind: 'line', axis: 'right' }] });
    for (const axis of all(xml, 'valAx')) assert.deepEqual(ends(axis).map((found) => found.length), [1, 1, 1]);
    const [left, right] = all(xml, 'valAx').map((axis) => {
      const [min, max, step] = ends(axis).map((found) => Number(found[0]));
      return Math.round((max! - min!) / step!);
    });
    assert.equal(left, right);
  });

  it('are written out for a waterfall that lies, whose room must not stretch them', () => {
    const axis = one(written({ kind: 'bar', waterfall: 'apart', categories: quarters, series: [{ name: 'Cash', values: [50, 30, -20] }] }), 'valAx');
    assert.deepEqual([settings(axis, 'min'), settings(axis, 'max')], [['0'], ['100']]);
  });

  it('count days, or months over a long time', () => {
    const dated = (categories: string[], xEvery?: number): string =>
      one(written({ kind: 'line', xDates: true, xEvery, categories, series: [sales] }), 'dateAx');
    const [short, long] = [['2026-01-05', '2026-01-09', '2026-01-20'], ['2026-01-05', '2026-06-05', '2027-01-05']];
    assert.deepEqual([settings(dated(short, 2), 'majorUnit'), settings(dated(short, 2), 'majorTimeUnit')], [['2'], ['days']]);
    assert.deepEqual([settings(dated(long, 3), 'majorUnit'), settings(dated(long, 3), 'majorTimeUnit')], [['3'], ['months']]);
    assert.deepEqual(settings(dated(long), 'majorTimeUnit'), []);
  });

  it('run backwards and by powers of ten where the chart does', () => {
    const axis = one(written({ kind: 'column', yReverse: true, yLog: true, categories: quarters, series: [{ name: 'Users', values: [1, 100, 10_000] }] }), 'valAx');
    assert.deepEqual([settings(axis, 'orientation'), settings(axis, 'logBase')], [['maxMin'], ['10']]);
  });
});

describe('labels of an exported chart', () => {
  const labels = (chart: Raw): string => all(written(chart), 'dLbls')[0]!;
  const place = (chart: Raw): string | undefined => settings(labels(chart), 'dLblPos').at(-1);

  it('stand where the slide has them', () => {
    const column: Raw = { kind: 'column', labels: 'value', categories: quarters, series: [sales] };
    assert.equal(place(column), 'outEnd');
    assert.equal(place({ ...column, labelsAt: 'inside' }), 'inEnd');
    assert.equal(place({ ...column, labelsAt: 'center' }), 'ctr');
    assert.equal(place({ ...column, labelsAt: 'below' }), 'inBase');
    assert.equal(place({ ...column, kind: 'line' }), 't');
    assert.equal(place({ ...column, kind: 'line', labelsAt: 'right' }), 'r');
    assert.equal(place({ ...column, kind: 'doughnut' }), undefined);
  });

  it('take a color that reads on what they stand on', () => {
    const inside = (color: string): string => labels({ kind: 'column', labels: 'value', labelsAt: 'inside', categories: quarters, series: [{ ...sales, color }] });
    assert.match(inside('#102030'), /<a:srgbClr val="FFFFFF"\/>/);
    assert.match(inside('#ffe08a'), /<a:srgbClr val="141413"\/>/);
  });

  it('hold the words written for one value', () => {
    const own = all(labels({ kind: 'column', labels: 'value', categories: quarters, series: [{ ...sales, points: { 1: { label: 'Best & last' } } }] }), 'dLbl');
    assert.equal(own.length, 1);
    assert.match(own[0]!, /<c:idx val="1"\/>.*<a:t>Best &amp; last<\/a:t>/s);
  });
});

describe('what else an exported chart carries', () => {
  it('has the trend of a series, which pies, radars and bars that lie cannot have', () => {
    const trend = { trend: true, trendKind: 'poly', trendOrder: 3, trendAfter: 1, trendName: 'Outlook' } as const;
    const xml = one(written({ kind: 'line', categories: quarters, series: [{ ...sales, ...trend }] }), 'trendline');
    assert.match(xml, /<c:name>Outlook<\/c:name>/);
    assert.deepEqual([settings(xml, 'trendlineType'), settings(xml, 'order'), settings(xml, 'forward')], [['poly'], ['3'], ['1']]);
    const without: ReadonlyArray<Partial<Raw>> = [{ kind: 'pie' }, { kind: 'bar' }, { kind: 'line', radar: 'lines' }];
    for (const kind of without) assert.deepEqual(all(written({ categories: quarters, series: [{ ...sales, ...trend }], ...kind }), 'trendline'), []);
  });

  it('has error bars: one reach for all, or one for each value', () => {
    const bars = (series: Partial<ChartSeriesSpec>): string => one(written({ kind: 'column', categories: quarters, series: [{ ...sales, ...series }] }), 'errBars');
    assert.deepEqual([settings(bars({ error: '5' }), 'errValType'), settings(bars({ error: '5' }), 'val')], [['fixedVal'], ['5']]);
    assert.deepEqual([settings(bars({ error: '10%' }), 'errValType'), settings(bars({ error: '10%' }), 'val')], [['percentage'], ['10']]);
    const single = bars({ points: { 1: { error: '2 6' } } });
    assert.deepEqual([numbers(one(single, 'minus')), numbers(one(single, 'plus'))], [['0', '2', '0'], ['0', '6', '0']]);
  });

  it('has the table under the plot, but not one that would list the parts of a waterfall', () => {
    assert.equal(all(written({ kind: 'column', table: true, categories: quarters, series: [sales] }), 'dTable').length, 1);
    assert.equal(all(written({ kind: 'column', table: true, waterfall: 'apart', categories: quarters, series: [sales] }), 'dTable').length, 0);
  });

  it('has the legend on the side the slide has it', () => {
    const side = (chart: Partial<Raw>): string[] => settings(written({ kind: 'column', categories: quarters, series: [sales, costs], ...chart }), 'legendPos');
    assert.deepEqual(side({}), ['t']);
    assert.deepEqual(side({ legend: 'bottom' }), ['b']);
    assert.deepEqual(side({ legend: 'none' }), []);
    assert.deepEqual(side({ series: [sales] }), []);
  });

  it('is written in 24 px dark ink, or in the size, color and font of the slide', () => {
    const chart = normalizeChartSpec({ kind: 'column', title: 'Sales', categories: quarters, series: [sales] });
    assert.match(one(buildChartXml(chart, 'rId1'), 'catAx'), /sz="1200".*srgbClr val="141413"/);
    const shown = { width: 640, height: 400, look: { size: 30, ink: '#ffffff', bold: true, ground: '#102030' }, typeface: 'Lora' };
    assert.match(one(buildChartXml(chart, 'rId1', 'en-US', shown), 'catAx'), /sz="1500" b="1".*srgbClr val="FFFFFF".*typeface="Lora"/);
    const named = one(buildChartXml(chart, 'rId1', 'en-US', { ...shown, boldFace: { font: 'Lora SemiBold', bold: false } }), 'catAx');
    assert.match(named, /sz="1500" b="0".*typeface="Lora SemiBold"/);
  });
});
