import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeChartSpec, renderChartSvg, type ChartRenderOptions, type ChartSpec, type RenderedChart } from '../src/index.ts';

/** Text is measured as 7 px a character at 16 px. */
const measure = (text: string, size: number): number => [...text].length * 7 * (size / 16);
const draw = (spec: Partial<ChartSpec>, options: Partial<ChartRenderOptions> = {}): RenderedChart =>
  renderChartSvg(normalizeChartSpec(spec), { width: 640, height: 400, fontSize: 16, measure, locale: 'en', ...options });

interface Mark {
  text: string;
  [attribute: string]: string;
}

/** The elements of one tag, with their attributes and words. */
const marks = ({ svg }: RenderedChart, tag: 'text' | 'line' | 'rect' | 'circle' | 'path'): Mark[] =>
  [...svg.matchAll(new RegExp(`<${tag}\\b([^>]*?)/?>([^<]*)`, 'g'))].map(([, attributes, text]) => ({
    ...Object.fromEntries([...attributes!.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name!, value!])),
    text: text!,
  }));
const words = (drawing: RenderedChart): string[] => marks(drawing, 'text').map(({ text }) => text);
const line = (values: (number | null)[], more: Partial<ChartSpec['series'][number]> = {}): ChartSpec['series'] => [{ name: 's', values, ...more }];
const daysFrom = (first: string, count: number, step: number): string[] =>
  Array.from({ length: count }, (_, i) => new Date(Date.parse(first) + i * step * 86_400_000).toISOString().slice(0, 10));

/** The points of a path, as amounts on axes whose ends are given. */
function pointsOf(path: Mark, { layout }: RenderedChart, x: [number, number], y: [number, number]): [number, number][] {
  const { plot } = layout;
  return [...path.d!.matchAll(/[ML]([\d.-]+) ([\d.-]+)/g)].map(([, px, py]) => [
    x[0] + ((Number(px) - plot.x) / plot.w) * (x[1] - x[0]),
    y[1] - ((Number(py) - plot.y) / plot.h) * (y[1] - y[0]),
  ]);
}
const near = (actual: number, expected: number, message?: string): void => assert.ok(Math.abs(actual - expected) < 0.01, `${message ?? ''} ${actual} is not ${expected}`);

describe('an axis of days', () => {
  const dated = (categories: string[], more: Partial<ChartSpec> = {}) => draw({ kind: 'line', xDates: true, categories, series: line(categories.map((_, i) => i + 1)), ...more });
  const names = (drawing: RenderedChart): string[] => words(drawing).filter((text) => /[A-Z][a-z]{2}/.test(text));

  it('names days up to 90 days, and the same day of each month past that', () => {
    assert.deepEqual(names(dated(['2026-01-05', '2026-01-08', '2026-01-26'])), ['5 Jan', '8 Jan', '11 Jan', '14 Jan', '17 Jan', '20 Jan', '23 Jan', '26 Jan']);
    assert.deepEqual(names(dated(['2026-01-31', '2026-05-31'])), ['31 Jan', '28 Feb', '31 Mar', '30 Apr', '31 May']);
    assert.deepEqual(names(dated(['2026-01-01', '2026-04-01'], { xEvery: 45 })), ['1 Jan', '15 Feb', '1 Apr'], '90 days');
    assert.deepEqual(names(dated(['2026-01-01', '2026-04-02'], { xEvery: 2 })), ['1 Jan', '1 Mar'], '91 days');
  });

  it('sets the rows apart by the time between them', () => {
    const drawing = dated(['2026-01-05', '2026-01-08', '2026-01-26']);
    const days = pointsOf(marks(drawing, 'path')[0]!, drawing, [0, 21], [0, 1]).map(([day]) => Math.round(day * 100) / 100);
    assert.deepEqual(days, [0, 3, 21]);
  });

  it('leaves room for half of its last name', () => {
    const drawing = dated(['2026-01-05', '2026-01-26']);
    const last = marks(drawing, 'text').findLast(({ text }) => text === '26 Jan')!;
    assert.ok(Number(last.x) + measure(last.text, 16) / 2 <= 640);
  });

  it('is written in the format of the chart under columns, and as it stands beside bars', () => {
    const categories = daysFrom('2026-01-05', 2, 7);
    const named = (kind: 'column' | 'bar') => words(draw({ kind, xDates: true, categories, series: line([1, 2]) })).filter((text) => /Jan|2026/.test(text));
    assert.deepEqual(named('column'), ['5 Jan', '12 Jan']);
    assert.deepEqual(named('bar'), categories);
  });

  it('keeps the groups of its rows inside the plot', () => {
    const drawing = dated(daysFrom('2026-01-05', 4, 7), { groups: { 0: 'G', 2: 'H' } });
    const { plot } = drawing.layout;
    const [first, second] = ['G', 'H'].map((name) => Number(marks(drawing, 'text').find(({ text }) => text === name)!.x));
    near(first!, plot.x + plot.w / 4);
    near(second!, plot.x + (plot.w * 3) / 4);
  });
});

describe('values a logarithmic axis cannot show', () => {
  const drawing = (kind: ChartSpec['kind']) => draw({ kind, yLog: true, categories: ['a', 'b', 'c'], series: line([10, -5, 1000]) });

  it('are columns without height, and missing points of a line', () => {
    assert.deepEqual(marks(drawing('column'), 'rect').map(({ height }) => Number(height) > 0), [true, false, true]);
    assert.deepEqual(marks(drawing('line'), 'circle').map((mark) => mark['data-chart-point']), ['0', '2']);
  });

  it('bring an area down to the axis', () => {
    const area = drawing('area');
    const { plot } = area.layout;
    const [, middle] = pointsOf(marks(area, 'path')[0]!, area, [0, 2], [0, 1]);
    near(middle![1], 0);
    assert.ok(plot.h > 0);
    assert.doesNotMatch(area.svg, /NaN/);
  });
});

describe('the trend of a series', () => {
  const trendOf = (drawing: RenderedChart): Mark => marks(drawing, 'path').at(-1)!;

  it('runs over the days between the rows', () => {
    const categories = ['2026-01-01', '2026-01-02', '2026-01-11'];
    const drawing = draw({ kind: 'line', xDates: true, yMin: 0, yMax: 12, categories, series: line([1, 2, 11], { trend: true }) });
    for (const [day, value] of pointsOf(trendOf(drawing), drawing, [1, 11], [0, 12])) near(value, day);
  });

  it('counts the rows from 1 where it takes their logarithm', () => {
    const drawing = draw({ kind: 'line', yMin: 0, yMax: 4, categories: ['a', 'b', 'c'], series: line([1, 3, 2], { trend: true, trendKind: 'log' }) });
    const points = pointsOf(trendOf(drawing), drawing, [0.5, 3.5], [0, 4]);
    // Least squares of 1, 3, 2 over ln 1, ln 2, ln 3.
    for (const [row, value] of [points[0]!, points.at(-1)!]) near(value, 1.3292 + 1.123 * Math.log(row));
  });

  it('passes over points outside the limits of the axis', () => {
    const drawing = draw({ kind: 'scatter', xMin: 1.5, xMax: 5, yMin: 0, yMax: 5, categories: ['1', '2', '3', '4'], series: line([100, 2, 3, 4], { trend: true }) });
    for (const [x, y] of pointsOf(trendOf(drawing), drawing, [1.5, 5], [0, 5])) near(y, x);
  });

  it('averages only points a logarithmic axis can show', () => {
    const drawing = draw({ kind: 'scatter', xLog: true, yMin: 0, yMax: 10, categories: ['-1', '1', '10', '100'], series: line([9, 2, 4, 8], { trend: true, trendKind: 'average', trendOrder: 2 }) });
    assert.deepEqual(pointsOf(trendOf(drawing), drawing, [0, 1], [0, 10]).map(([, y]) => Math.round(y * 100) / 100), [3, 6]);
  });
});

describe('points outside the limits of the axes', () => {
  const rowsDrawn = (spec: Partial<ChartSpec>): string[] => marks(draw({ kind: 'scatter', xMin: 0, xMax: 2_000_000, yMin: 0, yMax: 100, ...spec }), 'circle').flatMap((dot) => dot['data-chart-point'] ?? []);

  it('are left out however close they stand, and points on the limits are drawn', () => {
    assert.deepEqual(rowsDrawn({ categories: ['-3', '0', '2000000', '2000003'], series: line([50, 50, 50, 50]) }), ['1', '2']);
    assert.deepEqual(rowsDrawn({ categories: ['1', '2', '3', '4'], series: line([-0.001, 0, 100, 100.001]) }), ['1', '2']);
  });

  it('are left out as bubbles too', () => {
    const series = [...line([50, 50]), { name: 'size', sizes: true, values: [1, 2] }];
    assert.deepEqual(rowsDrawn({ categories: ['-3', '5'], series }), ['1']);
  });
});

describe('missing values', () => {
  it('leave a waterfall joined across their row', () => {
    const drawing = draw({ kind: 'column', waterfall: 'joined', categories: ['a', 'b', 'c'], series: line([10, null, 20]) });
    const [first, last] = marks(drawing, 'rect');
    const joints = marks(drawing, 'line').filter(({ x1 }) => x1 === String(Number(first!.x) + Number(first!.width)));
    assert.deepEqual(joints.map(({ x2, y1, y2 }) => [x2, y1, y2]), [[last!.x, first!.y, first!.y]]);
  });

  it('count as 0 in a line, never in a scatter chart or a waterfall', () => {
    const drawn = (spec: Partial<ChartSpec>, blanks?: 'zero') => draw({ categories: ['1', '2', '3'], series: line([10, null, 20]), blanks, ...spec }).svg;
    assert.notEqual(drawn({ kind: 'line' }), drawn({ kind: 'line' }, 'zero'));
    assert.equal(drawn({ kind: 'scatter' }), drawn({ kind: 'scatter' }, 'zero'));
    assert.equal(drawn({ kind: 'column', waterfall: 'joined' }), drawn({ kind: 'column', waterfall: 'joined' }, 'zero'));
  });
});

describe('words beside the values', () => {
  it('stand in a part of a stack that is too small for its number', () => {
    const drawn = (points?: Record<number, { label: string }>) =>
      words(draw({ kind: 'column', stack: 'stacked', labels: 'value', categories: ['a'], series: [{ name: 's', values: [3], points }, { name: 't', values: [997] }] }));
    assert.equal(drawn().includes('3'), false);
    assert.equal(drawn({ 0: { label: 'Own' } }).includes('Own'), true);
  });

  it('stand in the data table without the format of the labels, in the ink of its names', () => {
    const table = marks(draw({ kind: 'column', table: true, yColor: '#ff0000', categories: ['a', 'b'], series: line([1, 2], { labelsFormat: '0.00' }) }), 'text');
    const [below] = table.filter(({ text }) => text === '1');
    assert.ok(below);
    assert.notEqual(below.fill, '#ff0000');
    assert.equal(table.filter(({ text }) => text === '0.50')[0]?.fill, '#ff0000');
  });

  it('have room past a stack for its total', () => {
    for (const spec of [{ kind: 'bar' }, { kind: 'column', labelsUpright: true }] as const) {
      const drawing = draw({ ...spec, stack: 'stacked', totals: true, legend: 'none', yMax: 120_000_000, categories: ['a'], series: [{ name: 's', values: [50_000_000] }, { name: 't', values: [70_000_000] }] });
      const { plot } = drawing.layout;
      const room = spec.kind === 'bar' ? 640 - plot.x - plot.w : plot.y;
      assert.ok(room >= measure('120,000,000', 16), `${spec.kind} ${room}`);
    }
  });
});
