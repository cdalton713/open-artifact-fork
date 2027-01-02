import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeChartSpec, renderChartSvg, scatterPositions, type ChartRenderOptions, type ChartSpec } from '../src/index.ts';
import { numberedTicks, setColumnNames, setInLines, uncut } from '../src/charts/labels.ts';

/** Every character as wide, so that rooms can be counted in letters. */
const PER_CHAR = 7;
const wide = (text: string): number => [...text].length * PER_CHAR;
const wideAt16 = (text: string, size: number): number => wide(text) * (size / 16);

interface Drawn {
  tag: string;
  text: string;
  [attribute: string]: string;
}

/** The elements of a drawn chart, with their attributes and words. */
function drawn(chart: Partial<ChartSpec>, options: Partial<ChartRenderOptions> = {}): Drawn[] {
  const { svg } = renderChartSvg(normalizeChartSpec(chart), { width: 640, height: 400, fontSize: 16, measure: wideAt16, ...options });
  return [...svg.matchAll(/<(rect|circle|line|text)\b([^>]*?)\/?>(?:([^<]*)<\/text>)?/g)].map(([, tag, attributes, text]) => ({
    ...Object.fromEntries([...attributes!.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name!, value!])),
    tag: tag!,
    text: text ?? '',
  }));
}

const barsOf = (marks: readonly Drawn[]): Drawn[] => marks.filter((m) => m.tag === 'rect' && m['data-chart-point'] !== undefined);
const label = (marks: readonly Drawn[], text: string): Drawn => marks.findLast((m) => m.tag === 'text' && m.text === text)!;
/** The middle of a line of text, from its baseline. */
const middle = (mark: Drawn): number => Number(mark.y) - Number(mark['font-size']) * 0.35;

/** A name in up to five lines, broken inside its words only when it would lose letters otherwise. */
const wrapped = (name: string, room: number, maxLines = 5): string[] =>
  uncut(setInLines(name, room, maxLines, wide), name, room, maxLines, wide);

describe('long names on a chart axis', () => {
  it('breaks a name without spaces between its characters instead of cutting it', () => {
    const name = '\u6771\u4eac\u90fd\u5343\u4ee3\u7530\u533a\u4e38\u306e\u5185';
    const lines = wrapped(name, 60);
    assert.ok(lines.length > 1, lines.join('|'));
    assert.equal(lines.join(''), name);
  });

  it('keeps a minus with its number', () => {
    const lines = wrapped('\u524d\u5e74\u6bd4-3%', 5 * PER_CHAR);
    assert.equal(lines.join(''), '\u524d\u5e74\u6bd4-3%');
    assert.ok(!lines.some((line) => line.endsWith('-')), lines.join('|'));
  });

  it('never starts a line with a small kana or a long-vowel mark', () => {
    const name = '\u30af\u30ea\u30c3\u30af\u30b7\u30e7\u30c3\u30d4\u30f3\u30b0\u30bb\u30f3\u30bf\u30fc';
    for (let room = 2; room <= 9; room++) {
      const lines = setInLines(name, room * PER_CHAR, 20, wide, true);
      for (const line of lines.slice(1)) assert.doesNotMatch(line, /^[\u30c3\u30e7\u30fc]/, `${room}: ${lines.join('|')}`);
    }
  });

  it('breaks after a hyphen only when the name would be cut', () => {
    assert.deepEqual(wrapped('state-of-the-art', 200), ['state-of-the-art']);
    const lines = wrapped('state-of-the-art', 56);
    assert.equal(lines.join(''), 'state-of-the-art');
    assert.ok(lines.slice(0, -1).every((line) => line.endsWith('-')), lines.join('|'));
  });

  it('cuts what no break can shorten', () => {
    assert.deepEqual(setInLines('Internationalization', 56, 3, wide), ['Interna\u2026']);
    assert.deepEqual(setInLines('', 56, 3, wide), ['']);
  });
});

describe('a long word between short names', () => {
  const lines = (...names: string[]): string[][] =>
    setColumnNames(
      { names, every: 1, size: 16, width: (text) => wide(text), centered: false, insidePlot: false },
      { width: 80 * names.length, height: 300, slots: names.length, placed: false, ends: 40, level: true, longest: 120, longestTurned: 120 },
    ).lines;

  it('is written whole where its neighbours leave room', () => {
    assert.deepEqual(lines('Q1', 'Internationalization', 'Q3'), [['Q1'], ['Internationalization'], ['Q3']]);
  });

  it('is cut where the neighbours are as long', () => {
    for (const [line] of lines('Internationalization', 'Internationalization', 'Internationalization')) assert.match(line!, /\u2026$/);
  });
});

describe('numbers along a horizontal value axis', () => {
  const ticks = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  const numbered = (width: number, scale = ticks): number[] =>
    numberedTicks(scale, (tick) => ((tick - scale[0]!) / (scale.at(-1)! - scale[0]!)) * width, (tick) => wide(String(tick)), 16);

  it('all stand where there is room', () => assert.deepEqual(numbered(1000), ticks));

  it('thin out evenly and keep 0', () => {
    for (const scale of [ticks, ticks.map((tick) => tick - 30)]) {
      const shown = numbered(120, scale);
      assert.ok(shown.length > 1 && shown.length < scale.length, shown.join());
      assert.ok(shown.includes(0), shown.join());
      assert.equal(new Set(shown.slice(1).map((tick, i) => tick - shown[i]!)).size, 1, shown.join());
    }
  });

  it('keep every grid line of a bar chart', () => {
    const chart: Partial<ChartSpec> = { kind: 'bar', categories: ['A'], series: [{ name: 's', values: [100] }], yMin: 0, yMax: 100, yStep: 10, yFormat: '$#,##0.00', legend: 'none' };
    const marks = drawn(chart, { width: 320 });
    const numbers = marks.filter((m) => m.tag === 'text' && m.text.startsWith('$'));
    const grid = marks.filter((m) => m.tag === 'line' && m.x1 === m.x2);
    assert.ok(numbers.length > 1 && numbers.length < 11, String(numbers.length));
    assert.ok(grid.length >= 11, String(grid.length));
  });
});

describe('a label inside a column too short for it', () => {
  const chart: Partial<ChartSpec> = {
    kind: 'column',
    categories: ['A', 'B'],
    series: [{ name: 's', values: [100, 2] }],
    labels: 'value',
    labelsAt: 'inside',
    labelsColor: '#ffffff',
    legend: 'none',
  };

  it('stands above the column in a color that reads', () => {
    const marks = drawn(chart, { ground: '#ffffff' });
    const [tall, short] = barsOf(marks);
    const inside = label(marks, '100');
    assert.equal(inside.fill, '#ffffff');
    assert.ok(middle(inside) > Number(tall!.y));
    const beyond = label(marks, '2');
    assert.ok(middle(beyond) < Number(short!.y));
    assert.notEqual(beyond.fill, '#ffffff');
  });

  it('keeps its color where that already reads against the ground', () => {
    assert.equal(label(drawn(chart, { ground: '#14213d' }), '2').fill, '#ffffff');
  });

  it('stays as set once it was moved by hand', () => {
    const moved = drawn({ ...chart, series: [{ name: 's', values: [100, 2], points: { 1: { shift: '0 0' } } }] }, { ground: '#ffffff' });
    assert.equal(label(moved, '2').fill, '#ffffff');
  });
});

describe('a column of 0 on a reversed axis', () => {
  for (const kind of ['column', 'bar'] as const) {
    it(`has its label inside the plot of a ${kind} chart`, () => {
      const marks = drawn({ kind, categories: ['A', 'B'], series: [{ name: 's', values: [5, 0] }], labels: 'value', yReverse: true, yLabels: false, legend: 'none', plot: '0.1 0.1 0.8 0.8' });
      const zero = label(marks, '0');
      if (kind === 'column') assert.ok(middle(zero) > 40 && middle(zero) < 360, zero.y);
      else assert.ok(Number(zero.x) > 64 && Number(zero.x) < 576, zero.x);
    });
  }
});

describe('a plot placed by hand', () => {
  const plotOf = (chart: Partial<ChartSpec>): { left: number; bottom: number } => {
    const lines = drawn({ kind: 'column', series: [{ name: 's', values: [1000000, 500000] }], legend: 'none', yFormat: '0', ...chart }).filter((m) => m.tag === 'line');
    return { left: Number(lines[0]!.x1), bottom: Math.max(...lines.map((m) => Number(m.y1))) };
  };

  it('stays where it is while its names and numbers fit', () => {
    assert.deepEqual(plotOf({ categories: ['A', 'B'], plot: '0.2 0.1 0.6 0.7' }), { left: 128, bottom: 320 });
  });

  it('lets a long name hang past the plot only while the numbers fit beside it', () => {
    const names = ['Internationalization', 'Q1', 'state-of-the-art'];
    const linesOf = (yMax: number): string[] => {
      const { svg } = renderChartSvg(
        { kind: 'column', categories: names, series: [{ name: 's', values: [1, 1, 1] }], plot: '0.1 0.1 0.5 0.5', ySize: 16, xTurn: false, legend: 'none', yFormat: '0', yMin: 0, yMax, yStep: yMax },
        { width: 790, height: 394, fontSize: 16, measure: (text, size) => text.length * size * 0.55 },
      );
      return [...svg.matchAll(/<text[^>]*>(.*?)<\/text>/g)].map((m) => m[1]!.replace(/<[^>]*>/g, ' ').trim());
    };
    assert.ok(linesOf(100).includes('Internationalization'));
    assert.ok(!linesOf(100000000).includes('Internationalization'));
  });

  it('gives way to numbers past the left edge and names past the bottom, by a third at most', () => {
    const { left, bottom } = plotOf({ categories: ['A', 'B'], plot: '0.01 0.1 0.6 0.89' });
    assert.ok(left > 6.4 && left <= 6.4 + (0.6 * 640) / 3, `${left}`);
    assert.ok(bottom < 396 && bottom >= 396 - (0.89 * 400) / 3, `${bottom}`);
  });
});

describe('names beside a reversed value axis', () => {
  const chart: Partial<ChartSpec> = { categories: ['Alpha', 'Beta'], series: [{ name: 's', values: [5, 3] }], legend: 'none', yReverse: true };
  const ground = (marks: readonly Drawn[], side: 'x' | 'y'): number[] => barsOf(marks).map((bar) => Number(bar[side]) + (side === 'x' ? Number(bar.width) : 0));

  it('stand above the columns, which hang from the top', () => {
    const marks = drawn({ ...chart, kind: 'column' });
    for (const top of ground(marks, 'y')) assert.ok(Number(label(marks, 'Alpha').y) < top, `${top}`);
    const back = drawn({ ...chart, kind: 'column', xAt: 'far' });
    for (const bar of barsOf(back)) assert.ok(Number(label(back, 'Alpha').y) > Number(bar.y) + Number(bar.height));
  });

  it('stand right of the bars, clear of a label past the end of a long one', () => {
    const marks = drawn({ ...chart, kind: 'bar', labels: 'value', labelsFormat: '#,##0', yLabels: false, series: [{ name: 's', values: [5000000, 3000000] }] });
    const name = label(marks, 'Alpha');
    assert.equal(name['text-anchor'], 'start');
    for (const right of ground(marks, 'x')) assert.ok(Number(name.x) > right, `${right}`);
    const long = label(marks, '5,000,000');
    const half = wideAt16(long.text, Number(long['font-size'])) / 2;
    assert.ok(Number(long.x) - half >= 0 && Number(long.x) + half <= Number(barsOf(marks)[0]!.x) + 0.01, long.x);
  });
});

describe('scatter charts', () => {
  it('place each point by the number its name holds, else by its place in the list', () => {
    const chart = (...categories: string[]) => normalizeChartSpec({ kind: 'scatter', categories, series: [{ name: 's', values: categories.map(() => 1) }] });
    assert.deepEqual(scatterPositions(chart('1,000', '2K', 'n/a')), [1000, 2000, 3]);
    assert.deepEqual(scatterPositions(chart('0', '-5', '')), [0, -5, 3]);
  });

  const bubbles = (chart: Partial<ChartSpec>): number[] =>
    drawn({
      kind: 'scatter',
      categories: ['1', '2', '3', '4'],
      series: [{ name: 's', values: [10, 20, 30, 40] }, { name: 'size', sizes: true, values: [4, 16, 0, -3] }],
      ...chart,
    }).filter((m) => m.tag === 'circle').map((m) => Number(m.r));

  it('make the largest bubble as wide as asked and draw none for 0 or less', () => {
    assert.deepEqual(bubbles({ bubbleDiameter: 100 }), [25, 50]);
    assert.deepEqual(bubbles({ bubbleDiameter: 100, bubbleBy: 'width' }), [12.5, 50]);
    assert.deepEqual(bubbles({ bubbleDiameter: 100, bubbleScale: 300 }), [25, 50]);
  });

  it('leave room on the axes past the last bubble, and keep the sizes out of the legend', () => {
    const chart: Partial<ChartSpec> = { kind: 'scatter', categories: ['1,000', '2K', '$3.5K'], series: [{ name: 'Sales', values: [5, 8, 3] }, { name: 'Stores', sizes: true, values: [4, 16, 9] }], bubbleDiameter: 60 };
    const marks = drawn(chart);
    const bubbles = marks.filter((m) => m.tag === 'circle');
    assert.equal(bubbles.length, 3);
    for (const { cx, cy, r } of bubbles) {
      assert.ok(Number(cx) - Number(r) >= 0 && Number(cx) + Number(r) <= 640, cx);
      assert.ok(Number(cy) - Number(r) >= 0 && Number(cy) + Number(r) <= 400, cy);
    }
    assert.equal(label(marks, 'Sales'), undefined);
    const listed = drawn({ ...chart, legend: 'top' });
    assert.ok(label(listed, 'Sales'));
    assert.equal(label(listed, 'Stores'), undefined);
  });

  it('number the bubble axes from near the first point, or from 0 where the values reach that far down', () => {
    const numbers = (categories: string[], values: number[]): string[] =>
      drawn({ kind: 'scatter', categories, series: [{ name: 'a', values }, { name: 'b', sizes: true, values: values.map(() => 1) }], xFormat: '0', yFormat: '0' })
        .filter((m) => m.tag === 'text')
        .map((m) => m.text);
    const spread = numbers(['2000', '3500'], [20, 100]);
    assert.ok(spread.includes('0') && !spread.includes('500'), spread.join(' '));
    const bunched = numbers(['2000', '3500'], [1000, 1010]);
    assert.ok(!bunched.includes('0'), bunched.join(' '));
  });

  it('size bubbles by the chart when no width is asked', () => {
    assert.deepEqual(bubbles({}), [25, 50]);
    assert.deepEqual(bubbles({ bubbleScale: 200 }), [50, 100]);
  });
});

describe('chart text', () => {
  const nameSize = (options: Partial<ChartRenderOptions>): number =>
    Number(label(drawn({ kind: 'column', categories: ['A'], series: [{ name: 's', values: [1] }], legend: 'none' }, options), 'A')['font-size']);

  it('follows the font size of the element, however small', () => {
    assert.equal(nameSize({ fontSize: 40 }), 40);
    assert.equal(nameSize({ fontSize: 2 }), 2);
  });

  it('is 24 px when the element names no size, whatever the size of the chart', () => {
    assert.equal(nameSize({ fontSize: undefined }), 24);
    assert.equal(nameSize({ fontSize: undefined, width: 1600, height: 900 }), 24);
  });
});

describe('charts at their limits', () => {
  it('stand left to right on any slide, and show the words that hang over their edge', () => {
    const { svg } = renderChartSvg(normalizeChartSpec({ kind: 'bar', categories: ['a'], series: [{ name: 'a', values: [1] }] }), { width: 640, height: 400 });
    assert.match(svg, /^<svg [^>]*style="[^"]*overflow:visible;direction:ltr;/);
  });

  const kinds = ['column', 'bar', 'line', 'area', 'pie', 'scatter'] as const;
  const values: Record<string, (number | null)[]> = { zeros: [0, 0, 0], equal: [7, 7, 7], negative: [-1, -200, -3], gaps: [null, 5, null], none: [] };
  for (const [name, list] of Object.entries(values)) {
    it(`draw finite positions for ${name}`, () => {
      for (const kind of kinds) for (const stack of [undefined, 'stacked', 'percent'] as const) for (const yReverse of [false, true]) {
        const spec: Partial<ChartSpec> = { kind, stack, yReverse, labels: 'value', labelsAt: 'inside', categories: list.map((_, i) => `Name ${i} Donaudampfschifffahrtsgesellschaft`), series: [{ name: 'a', values: list }, { name: 'b', values: [] }] };
        for (const size of [{ width: 640, height: 400 }, { width: 60, height: 40 }]) {
          const { svg } = renderChartSvg(normalizeChartSpec(spec), size);
          assert.doesNotMatch(svg, /NaN|Infinity/, `${kind} ${stack} ${yReverse} ${size.width}`);
        }
      }
    });
  }
});
