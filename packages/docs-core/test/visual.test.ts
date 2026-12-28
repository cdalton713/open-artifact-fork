import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderVisual, setVisualText, type VisualChart, type VisualMark, type VisualRow } from '../src/index.ts';

function graph(
  marks: VisualMark[],
  changes: Partial<VisualChart> = {},
  rows: VisualRow[] = [
    { week: 'W1', amount: 4, actual: 6, region: 'East', cost: 3 },
    { week: 'W2', amount: 8, actual: 12, region: 'West', cost: 5 },
  ],
) {
  const definition: VisualChart = {
    kind: 'chart',
    source: 'rows',
    title: 'Sales',
    axes: { x: [{ type: 'band', column: 'week', title: 'Week' }] },
    marks,
    ...changes,
  };
  return { definition, sources: { rows: { kind: 'data', data: rows } } };
}
const bar: VisualMark = { type: 'bar', y: 'amount' };
const chart = graph([bar]);
const draw = (elements: string, attrs = '') => ({ svg: `<svg viewBox="0 0 760 178" aria-label="Plan" ${attrs}>${elements}</svg>` });

/** Every word a chart draws, with its place. */
const words = (svg: string) =>
  [...svg.matchAll(/<text x="([^"]+)" y="([^"]+)" text-anchor="(\w+)" font-size="(\d+)"[^>]*>([^<]*)</g)].map(([, x, y, anchor, size, text]) => ({
    x: Number(x),
    y: Number(y),
    anchor,
    size: Number(size),
    text: text!,
  }));
/** The legend's entries: where each swatch starts, its line, and its words. */
const legend = (svg: string) =>
  [...svg.matchAll(/<rect x="([^"]+)" y="([^"]+)" width="10" height="10"[^>]*\/><text [^>]*>([^<]*)</g)].map(([, x, y, text]) => ({
    x: Number(x),
    y: Number(y),
    text: text!,
  }));
/** The numbers along the left axis from the bottom up; `x` 702 is the right one of two. */
const ticks = (svg: string, x = 61) =>
  words(svg)
    .filter(w => w.x === x && w.size === 12)
    .sort((a, b) => b.y - a.y);
const tickWords = (svg: string, x?: number) => ticks(svg, x).map(w => w.text);
const amounts = (...values: number[]): VisualRow[] => values.map((amount, i) => ({ week: `W${i}`, amount }));

describe('drawings in a document', () => {
  it('carries a standalone SVG and the source row and column of a plotted value', () => {
    const result = renderVisual(chart);
    assert.equal(result.title, 'Sales');
    assert.match(result.svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"[^>]+role="img"/);
    assert.match(result.svg, /data-text-id="title"/);
    assert.match(result.svg, /data-source="rows" data-column="amount" data-row="1"/);
    assert.deepEqual(renderVisual(chart), result);
  });

  it('renders bars, lines, points, bands, tiles and a reference value', () => {
    const mixed = graph(
      [
        { type: 'bar', y: ['cost', 'amount'], labels: [{ kind: 'column', column: 'amount' }] },
        { type: 'line', y: 'actual', title: 'Actual', whisker: ['cost', 'actual'] },
        { type: 'point', y: 'cost', size: 'amount' },
        { type: 'area', y: ['amount', 'actual'] },
      ],
      { annotations: [{ kind: 'rule', axis: 'y', value: 'cost', labels: [{ kind: 'text', text: 'Limit' }] }] },
    );
    const { svg } = renderVisual(mixed);
    assert.match(svg, /<polygon /);
    assert.match(svg, /<circle /);
    assert.match(svg, /stroke-dasharray=/);
    assert.match(svg, />Limit</);
    assert.match(renderVisual(graph([{ type: 'tile', y: 'region', shade: 'amount' }])).svg, />East</);
    assert.match(renderVisual(graph([bar], { orient: 'horizontal' })).svg, /data-column="amount"/);
    assert.match(renderVisual(graph([bar], { columns: [{ by: 'region' }], wrap: 2 })).svg, /data-anchor="panel-1"/);
  });

  it('orders bands, gives split series a legend, and handles divergent stacks with missing cells', () => {
    const spec = graph(
      [{ ...bar, stack: { by: 'region' } }],
      { axes: { x: [{ type: 'band', column: 'week', order: { kind: 'list', values: ['W2', 'W1'] } }] } },
      [
        { week: 'W1', amount: 3, region: 'West' },
        { week: 'W2', amount: null, region: 'East' },
        { week: 'W1', amount: -2, region: 'East' },
      ],
    );
    const { svg } = renderVisual(spec);
    assert.ok(svg.indexOf('>W2<') < svg.indexOf('>W1<'));
    assert.match(svg, />East</);
    assert.doesNotMatch(svg, /data-column="amount" data-row="1"/);
    assert.doesNotMatch(svg, /NaN|Infinity/);
  });

  it('accepts separate units, time labels and a logarithmic scale', () => {
    const spec = graph(
      [
        { type: 'line', y: 'cost' },
        { type: 'point', y: 'ratio', axis: 1 },
      ],
      {
        axes: {
          x: [{ type: 'time', column: 'when', format: { kind: 'time', spec: '%b %Y' } }],
          y: [
            { type: 'log', title: 'Cost', format: { kind: 'number', prefix: '$' } },
            { side: 'after', title: 'Share', format: { kind: 'number', spec: '.1%' } },
          ],
        },
      },
      [
        { when: '2026-03-01', cost: 25, ratio: 0.04 },
        { when: '2026-05-01', cost: 50, ratio: 0.08 },
      ],
    );
    const { svg } = renderVisual(spec);
    assert.match(svg, />Mar 2026</);
    assert.match(svg, />8\.0%</);
    assert.match(svg, />Share</);
  });

  it('keeps a missing month open in a monthly series', () => {
    const { svg } = renderVisual(
      graph(
        [bar],
        {
          axes: { x: [{ type: 'time', column: 'date', period: 'month', format: { kind: 'time', spec: '%b' } }] },
        },
        [
          { date: '2026-01-01', amount: 3 },
          { date: '2026-03-01', amount: 5 },
        ],
      ),
    );
    assert.match(svg, />Feb</);
    assert.equal((svg.match(/<rect [^>]*data-column="amount"/g) ?? []).length, 2);
  });

  it('a stat has a single row; a table has a single value per position', () => {
    const single = {
      definition: { kind: 'stat', title: 'Orders', source: 'rows', column: 'amount', deltas: [{ column: 'trend' }] },
      sources: { rows: { kind: 'data', data: [{ amount: 48, trend: 5 }] } },
    };
    assert.match(renderVisual(single).svg, />48</);
    assert.match(renderVisual(single).svg, />[+]5 /);
    assert.throws(() => renderVisual({ ...single, sources: chart.sources }), /one row/);
    const table = {
      sources: chart.sources,
      definition: { kind: 'table', source: 'rows', rows: [{ by: 'region' }], cells: [{ kind: 'column', column: 'amount', title: 'Sales' }] },
    };
    assert.match(renderVisual(table).svg, />West</);
    assert.match(renderVisual(table).svg, /data-text-id="cell-0"/);
  });

  it('keeps label changes separate from data and refuses unknown ids', () => {
    const input = graph([{ ...bar, title: 'Count' }]);
    const renamed = setVisualText(input, 'mark-0', 'Views');
    assert.match(renderVisual(renamed).svg, />Views</);
    assert.match(renderVisual(input).svg, />Count</);
    assert.match(renderVisual(setVisualText(input, 'x-title', 'Week number')).svg, />Week number</);
    assert.throws(() => setVisualText(input, 'amount', '0'), /No label/);
    assert.throws(() => setVisualText(input, 'title', 'a'.repeat(41)), /title/);
  });

  it('escapes row data, titles and source names even in attributes', () => {
    const input = graph([bar], { title: 'A & "B" <C>' }, [{ week: '<script/>', amount: 1 }]);
    input.definition.source = 'x"><img/>';
    const result = renderVisual({ ...input, sources: { [input.definition.source]: input.sources.rows } });
    assert.doesNotMatch(result.svg, /<(?:script|img)/i);
    assert.match(result.svg, /A &amp; &quot;B&quot; &lt;C&gt;/);
    assert.match(result.svg, /data-source="x&quot;&gt;&lt;img\/&gt;"/);
  });

  it('validates keys, references, bounds and row counts before drawing', () => {
    const wrong = (patch: object) => renderVisual({ ...chart, definition: { ...chart.definition, ...patch } });
    assert.throws(() => wrong({ sort: true }), /sort/);
    assert.throws(() => wrong({ marks: [{ ...bar, color: 'red' }] }), /color/);
    assert.throws(() => wrong({ marks: [{ ...bar, y: 'missing' }] }), /missing/);
    assert.throws(() => wrong({ marks: [{ ...bar, source: 'constructor' }] }), /Missing source/);
    assert.throws(() => wrong({ axes: { ...chart.definition.axes, y: [{ max: 1 }] } }), /maximum/);
    assert.throws(() => wrong({ marks: [{ ...bar, axis: 1 }] }), /second/);
    assert.throws(() => wrong({ axes: { x: [{ type: 'band', column: 'week', order: { kind: 'list', values: ['W1'] } }] } }), /all categories/);
    assert.throws(() => renderVisual(graph([bar], {}, Array(5001).fill({ amount: 2, week: 'W' }))), /5000/);
    assert.throws(() => renderVisual(graph([bar], {}, [{ week: 'W', amount: Infinity }])), /numbers/);
    assert.throws(() => renderVisual({ svg: '<svg/>', definition: chart.definition }), /definition/);
  });

  it('gives Chinese, Japanese and Korean legend names the room they take, and leaves Latin ones where they were', () => {
    const split = (names: string[]) =>
      legend(
        renderVisual(
          graph(
            [{ ...bar, stack: { by: 'plan' } }],
            {},
            names.map(plan => ({ week: 'W1', amount: 1, plan })),
          ),
        ).svg,
      );
    const apart = (entries: ReturnType<typeof legend>) =>
      entries.forEach((entry, i) => {
        // A wide character is as wide as the 12px font, the words start 15px after the swatch.
        const end = entry.x + 15 + [...entry.text].reduce((sum, char) => sum + (char > '\u2e80' ? 12 : 7), 0);
        const next = entries[i + 1];
        assert.ok(end <= 736 && (!next || next.y > entry.y || end < next.x), `${entry.text} ends at ${end}, before ${JSON.stringify(next)}`);
      });
    const plans = split(['个人版', '团队版', '企业版']);
    assert.deepEqual(
      plans.map(e => e.text),
      ['个人版', '团队版', '企业版'],
    );
    apart(plans);
    apart(split(['スタンダード', '기업용 요금제', 'Team 团队版', '华东大区企业级客户年度续约金额合计', '华南大区', '华北大区企业级客户年度续约']));
    const two = graph([
      { ...bar, title: '注册数（左轴）' },
      { type: 'line', y: 'actual', title: '付费转化率（右轴）' },
    ]);
    assert.equal(legend(renderVisual(two).svg).length, 2);
    apart(legend(renderVisual(two).svg));
    assert.deepEqual(
      split(['Personal', 'Team', 'Enterprise']).map(e => e.x),
      [24, 108, 164],
    );
  });

  it('cuts a name that is too long by its own width', () => {
    const name = '华东大区企业级客户年度续约金额合计';
    const rows = [{ week: name, amount: 3, region: name.repeat(5) }];
    const sideways = renderVisual(graph([bar], { orient: 'horizontal' }, rows)).svg;
    // 114px hold eight characters of 12px and the ellipsis, sixteen Latin letters fill 112px.
    assert.ok(words(sideways).some(w => w.text === '华东大区企业级客…'));
    assert.match(renderVisual(graph([bar], { orient: 'horizontal' }, [{ week: 'Sixteen letters!', amount: 3 }])).svg, />Sixteen letters!</);
    assert.match(renderVisual(graph([bar], { orient: 'horizontal' }, [{ week: 'Seventeen letters', amount: 3 }])).svg, />Seventeen lette…</);
    const [entry] = legend(renderVisual(graph([{ ...bar, group: { by: 'region' } }], {}, rows)).svg);
    assert.match(entry!.text, /^华东.+…$/);
    assert.ok(39 + (entry!.text.length - 1) * 12 + 12 <= 736, `${entry!.text.length} characters`);
    const cells = renderVisual({
      sources: { rows: { kind: 'data', data: rows } },
      definition: { kind: 'table', source: 'rows', rows: [{ by: 'week' }], cells: ['a', 'b', 'c'].map(() => ({ kind: 'column', column: 'region' })) },
    }).svg;
    for (const cell of words(cells).filter(w => w.text.startsWith('华东'))) assert.ok(cell.text.endsWith('…') && cell.text.length * 13 <= 178, cell.text);
  });

  it('puts ticks on round values that cover the data', () => {
    const y = (marks: VisualMark[], axis: object, ...values: number[]) =>
      tickWords(renderVisual(graph(marks, { axes: { x: chart.definition.axes.x, y: [axis] } }, amounts(...values))).svg);
    const short = { format: { kind: 'number', spec: '~s' } };
    assert.deepEqual(y([bar], short, 21000, 55300), ['0', '10k', '20k', '30k', '40k', '50k', '60k']);
    assert.deepEqual(y([bar], {}, 900, 1830), ['0', '500', '1000', '1500', '2000']);
    assert.deepEqual(y([bar], {}, -9, 110), ['-20', '0', '20', '40', '60', '80', '100', '120']);
    assert.deepEqual(y([bar], {}, -7, -31), ['-40', '-30', '-20', '-10', '0']);
    assert.deepEqual(y([{ type: 'line', y: 'amount' }], {}, 97.2, 101.4, 104.1), ['96', '98', '100', '102', '104', '106']);
    assert.deepEqual(y([{ type: 'line', y: 'amount' }], {}, 0.1, 0.30000000000000004), ['0.1', '0.15', '0.2', '0.25', '0.3']);
    assert.deepEqual(y([{ type: 'line', y: 'amount' }], {}, 50), ['50', '51', '52', '53', '54', '55']);
    // No finer than the format shows: a step of a half would read 0, 1, 1, 2, 2.
    assert.deepEqual(y([bar], { format: { kind: 'number', spec: ',d' } }, 1, 2), ['0', '1', '2']);
    assert.deepEqual(y([bar], { format: { kind: 'number', spec: '.0%' } }, 0.012, 0.018), ['0%', '1%', '2%']);
    assert.deepEqual(y([{ type: 'line', y: 'amount' }], short, 100000, 100900), ['100k', '101k']);
    // The grid spans the plot: the first and the last tick are its ends.
    const { svg } = renderVisual(graph([bar], {}, amounts(900, 1830)));
    const lines = [...svg.matchAll(/<line x1="68" y1="([^"]+)" x2="734"/g)].map(m => Number(m[1]));
    assert.equal(Math.max(...lines) - Math.min(...lines), 240);
  });

  it('rounds the ticks of a numeric x axis to the room there is, and leaves time and tiles alone', () => {
    const along = (svg: string, y: number) =>
      words(svg)
        .filter(w => w.anchor === 'middle' && w.y === y && w.size === 12)
        .map(w => w.text);
    const rows = [
      { cost: 1200, keep: 0.31, office: 'A' },
      { cost: 9800, keep: 0.52, office: 'B' },
    ];
    const points: VisualMark[] = [{ type: 'point', y: 'keep' }];
    const axes: VisualChart['axes'] = { x: [{ type: 'linear', column: 'cost', format: { kind: 'number', spec: ',d' } }] };
    assert.deepEqual(along(renderVisual(graph(points, { axes }, rows)).svg, 276), ['0', '2,000', '4,000', '6,000', '8,000', '10,000']);
    assert.deepEqual(along(renderVisual(graph(points, { axes, columns: [{ by: 'office' }], wrap: 3 }, rows)).svg, 306), Array(2).fill(['0', '5,000', '10,000']).flat());
    const dates = [
      { when: '2026-01-03', amount: 4 },
      { when: '2026-02-11', amount: 8 },
    ];
    const line = renderVisual(graph([{ type: 'line', y: 'amount' }], { axes: { x: [{ type: 'time', column: 'when' }] } }, dates)).svg;
    assert.deepEqual(
      [...line.matchAll(/<circle cx="([^"]+)"/g)].map(m => Number(m[1])),
      [68, 734],
    );
    const tiles = renderVisual(graph([{ type: 'tile', y: 'region', shade: 'amount' }], {}, [
      { week: 'W1', region: 'East', amount: 4.3 },
      { week: 'W2', region: 'East', amount: 9.1 },
    ])).svg;
    assert.deepEqual(
      [...tiles.matchAll(/ opacity="([^"]+)"/g)].map(m => Number(m[1])),
      [0.11, 0.99],
    );
  });

  it('keeps the limits it is given and the ticks of a logarithmic axis', () => {
    const y = (marks: VisualMark[], axis: object, ...values: number[]) =>
      renderVisual(graph(marks, { axes: { x: chart.definition.axes.x, y: [axis] } }, amounts(...values))).svg;
    const line: VisualMark[] = [{ type: 'line', y: 'amount' }];
    assert.deepEqual(tickWords(y([bar], { min: 0, max: 60000 }, 21000, 55300)), ['0', '15000', '30000', '45000', '60000']);
    assert.deepEqual(tickWords(y(line, { min: 37, max: 83 }, 40, 80)), ['37', '48.5', '60', '71.5', '83']);
    assert.deepEqual(tickWords(y([bar], { min: 0 }, 900, 1830)), ['0', '500', '1000', '1500', '2000']);
    // A round step that ends on the limit is taken when there is one: 15, not 10 or 20.
    assert.deepEqual(tickWords(y([bar], { max: 75 }, 20, 71)), ['0', '15', '30', '45', '60', '75']);
    // With none, the axis still ends at the limit, above its last tick: a bar of 66 fills 66/73 of the plot's 240px.
    const uneven = y([bar], { max: 73 }, 66);
    assert.deepEqual(tickWords(uneven), ['0', '20', '40', '60']);
    assert.match(uneven, new RegExp(`height="${Number(((66 / 73) * 240).toFixed(2))}" fill="#2867be"`));
    assert.deepEqual(tickWords(y(line, { type: 'log' }, 1, 10000)), ['1', '10', '100', '1000', '10000']);
    assert.throws(() => y([bar], { max: 50 }, 66), /maximum/);
  });

  it('sets the numbers of a second axis on the grid of the first', () => {
    const rows = [0, 1, 2, 3, 4, 5].map(i => ({ week: `W${i}`, amount: 900 + i * 186, rate: 0.032 + i * 0.0043 }));
    const two = (left: object, right: object, second: VisualMark = { type: 'line', y: 'rate', axis: 1 }) => {
      const { svg } = renderVisual(
        graph(
          [bar, second],
          {
            axes: {
              x: chart.definition.axes.x,
              y: [
                { title: 'Signups', format: { kind: 'number', spec: ',d' }, ...left },
                { side: 'after', title: 'Conversion', format: { kind: 'number', spec: '.1%' }, ...right },
              ],
            },
          },
          rows,
        ),
      );
      assert.deepEqual(
        ticks(svg, 702).map(w => w.y),
        ticks(svg).map(w => w.y),
      );
      return [tickWords(svg), tickWords(svg, 702)];
    };
    const thousands = ['0', '500', '1,000', '1,500', '2,000'];
    assert.deepEqual(two({}, {}), [thousands, ['3.0%', '3.6%', '4.2%', '4.8%', '5.4%']]);
    assert.deepEqual(two({}, { min: 0 }), [thousands, ['0.0%', '1.5%', '3.0%', '4.5%', '6.0%']]);
    assert.deepEqual(two({}, {}, { type: 'bar', y: 'rate', axis: 1 })[1], ['0.0%', '1.5%', '3.0%', '4.5%', '6.0%']);
    // Limits on one axis settle four steps for both.
    assert.deepEqual(two({ min: 0, max: 4000 }, {})[0], ['0', '1,000', '2,000', '3,000', '4,000']);
    assert.deepEqual(two({}, { min: 0, max: 0.08 }), [thousands, ['0.0%', '2.0%', '4.0%', '6.0%', '8.0%']]);
  });

  it('keeps the words of a bubble off it, whatever its size', () => {
    const rows = [
      { week: 'W1', amount: 30, users: 1, name: 'Small' },
      { week: 'W2', amount: 50, users: 100, name: 'Large' },
    ];
    const labels = [{ kind: 'column' as const, column: 'name' }];
    const circles = (svg: string) => [...svg.matchAll(/<circle cx="([^"]+)" cy="([^"]+)" r="([^"]+)"/g)].map(m => m.slice(1).map(Number) as [number, number, number]);
    const named = (svg: string) => words(svg).filter(w => w.text === 'Small' || w.text === 'Large');
    const upright = renderVisual(graph([{ type: 'point', y: 'amount', size: 'users', labels }], {}, rows)).svg;
    const [small, large] = circles(upright);
    assert.deepEqual([small![2], large![2]], [1.3, 13]);
    assert.deepEqual(
      named(upright).map((w, i) => Number((circles(upright)[i]![1] - w.y).toFixed(2))),
      [8, 17],
    );
    const sideways = renderVisual(graph([{ type: 'point', y: 'amount', size: 'users', labels }], { orient: 'horizontal' }, rows)).svg;
    assert.deepEqual(
      named(sideways).map((w, i) => Number((w.x - circles(sideways)[i]![0]).toFixed(2))),
      [6, 17],
    );
    // A plain point and a bar keep their labels where they were.
    const plain = renderVisual(graph([{ type: 'point', y: 'amount', labels }], {}, rows)).svg;
    assert.equal(circles(plain)[0]![1] - named(plain)[0]!.y, 8);
  });

  it('says each mark as the axes write it: where it is, its series and its value', () => {
    const said = (svg: string) => [...svg.matchAll(/aria-label="([^"]*)"/g)].slice(1).map(m => m[1]!);
    const month = { type: 'time' as const, column: 'week', period: 'month' as const, format: { kind: 'time' as const, spec: '%b' } };
    const rows = [{ week: '2026-01-01', amount: 120, cost: 90, region: 'East' }];
    assert.deepEqual(said(renderVisual(graph([{ type: 'line', y: 'amount', title: 'Signups' }], { axes: { x: [month] } }, rows)).svg), ['Jan, Signups 120']);
    assert.deepEqual(said(renderVisual(graph([{ ...bar, group: { by: 'region' } }], {}, rows)).svg), ['2026-01-01, East 120']);
    assert.deepEqual(said(renderVisual(graph([{ type: 'bar', y: ['cost', 'amount'] }], {}, rows)).svg), ['2026-01-01, 90–120']);
    assert.deepEqual(said(renderVisual(graph([{ type: 'tile', y: 'region', shade: 'amount' }], {}, rows)).svg), ['2026-01-01, East: 120']);
    const bubble = graph([{ type: 'point', y: 'amount', size: 'cost', labels: [{ kind: 'column', column: 'region' }] }], { axes: { x: [{ type: 'linear', column: 'cost', title: 'Effort' }] } }, rows);
    assert.deepEqual(said(renderVisual(bubble).svg), ['East: Effort 90, amount 120, cost 90']);
    const goal = graph([bar], { axes: { x: [month] }, annotations: [{ kind: 'rule', axis: 'y', value: 'amount', labels: [{ kind: 'text', text: 'Goal' }] }, { kind: 'rule', axis: 'x', value: 'week' }] }, rows);
    assert.deepEqual(said(renderVisual(goal).svg).slice(0, 2), ['Goal: 120', 'week: Jan']);
  });

  it('leaves a whisker clear of its label, and the plot itself no part to pick', () => {
    const rows = [{ week: 'East', amount: 12, low: 10, high: 14, region: 'North' }];
    const marks: VisualMark[] = [{ type: 'bar', y: 'amount', whisker: ['low', 'high'], labels: [{ kind: 'column', column: 'amount' }] }];
    const end = (svg: string) => [...svg.matchAll(/<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)" stroke="#[0-9a-f]+" data-source/g)].map(m => m.slice(1).map(Number))[0]!;
    const number = (svg: string) => words(svg).find(w => w.text === '12' && w.size === 12 && w.anchor !== 'end')!;
    const sideways = renderVisual(graph(marks, { orient: 'horizontal' }, rows)).svg;
    assert.ok(number(sideways).x > Math.max(end(sideways)[0]!, end(sideways)[2]!));
    const upright = renderVisual(graph(marks, {}, rows)).svg;
    assert.ok(number(upright).y < Math.min(end(upright)[1]!, end(upright)[3]!));
    assert.match(upright, /<g data-anchor="panel-0" data-backdrop="">/);
    // In small multiples a panel's name is a part of its own.
    assert.match(renderVisual(graph([bar], { columns: [{ by: 'region' }] }, rows)).svg, /<text [^>]*data-anchor="panel-0-name">North</);
  });

  it('prints a diagram from checked geometry, local arrows and editable lines', () => {
    const input = draw(`<defs><marker id="arrow" orient="auto" markerWidth="5" markerHeight="5"><path d="M0 0L5 5L0 5z"/></marker></defs>
      <g data-anchor="work" transform="translate(3, 9)"><rect x="5" y="0" width="10" height="8" fill="#eee"/>
        <line x1="5" y1="5" x2="5" y2="10" marker-end="url(#arrow)"/>
        <text data-text-id="title" x="2" y="3">Plan</text>
        <text><tspan data-text-id="line">Now &amp; then</tspan></text>
      </g>`);
    const { svg, height, width, title } = renderVisual(input);
    assert.deepEqual([width, height, title], [760, 178, 'Plan']);
    assert.match(svg, /xmlns="http:\/\/www.w3.org\/2000\/svg"/);
    assert.match(svg, /data-anchor="work"/);
    assert.equal(renderVisual({ svg }).svg, svg);
    const updated = setVisualText(input, 'title', 'Flight');
    assert.equal(renderVisual(updated).title, 'Flight');
    assert.match(renderVisual(updated).svg, /Now &amp; then/);
    assert.match(renderVisual(setVisualText(input, 'line', '<script>&"')).svg, /&lt;script&gt;&amp;&quot;/);
    assert.throws(() => setVisualText(input, 'missing', 'Other'), /No label/);
  });

  it('keeps hover words inside their part, and both names of a computed label', () => {
    const input = draw(`<g data-anchor="mau-1"><title>January: 8.2</title><circle cx="5" cy="5" r="3" fill="#888"/></g>
      <text data-text-id="share" data-anchor="share-of-visitors" x="2" y="30">25% of visitors</text>`);
    const { svg } = renderVisual(input);
    assert.match(svg, /<g data-anchor="mau-1"><title>January: 8.2<\/title><circle/);
    assert.match(svg, /<text data-text-id="share" data-anchor="share-of-visitors" x="2" y="30">25% of visitors<\/text>/);
  });

  it('refuses active elements, style, external URLs, invalid markup and ambiguous labels', () => {
    for (const snippet of [
      '<script>run()</script>',
      '<image href="https://example.org"/>',
      '<use href="#item"/>',
      '<foreignObject/>',
      '<style/>',
      '<animate/>',
      '<g onload="run()"/>',
      '<g style="cursor:url(x)"/>',
      '<g xmlns="http://www.w3.org/1999/xhtml"/>',
      '<g transform="url(#svg)"/>',
      '<rect fill="url(https://example.org)"/>',
      '<path marker-end="url(#abc)"/>',
      '<defs><marker id="abc"><path marker-end="url(#abc)"/></marker></defs>',
      '<!DOCTYPE svg>',
      '<text data-text-id="x">&external;</text>',
      '<g></rect>',
      '<g>',
      '<svg/>',
      '</svg><svg>',
      '<g role="img" role="img"/>',
      '<text>missing id</text>',
      '<text data-text-id="a">a</text><text data-text-id="a">b</text>',
      '<text data-text-id="x"><tspan data-text-id="y">A</tspan></text>',
      '<text data-text-id="x">a\\u0000</text>'.replace('\\u0000', '\0'),
      '<g>'.repeat(33),
      '<path/>'.repeat(3001),
      ' '.repeat(262144),
    ])
      assert.throws(() => renderVisual(draw(snippet)), Error, snippet.slice(0, 60));
    assert.throws(() => renderVisual({ svg: '<svg aria-label="x" viewBox="0 0 50000 20"/>' }), /viewBox/);
  });
});
