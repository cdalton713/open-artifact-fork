import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DIAGRAM_KINDS,
  applyCellsToChart,
  buildTableSpanGrid,
  buildViewContext,
  chartDisplayKind,
  chartInWords,
  chartLook,
  chartToCells,
  checkSlidesProject,
  compileSlide,
  createSourceDeck,
  displayedNotes,
  editDiagram,
  inkOnFill,
  isMergedCell,
  mapChartColors,
  normalizeChartSpec,
  normalizeDeckGuides,
  normalizeDeckIndex,
  operationSplitsMerge,
  parseDeckSize,
  parseNoteLines,
  patchSourceSlide,
  readSourceSlide,
  readSteps,
  renderChartSvg,
  replaceNoteWords,
  replaceOnSlide,
  routeTurnPoints,
  sampleChart,
  searchSlide,
  serializeDeckIndex,
  serializeNoteLines,
  serializeSlide,
  setChartDisplayKind,
  slideDimensions,
  slideNotShownParts,
  stepTableCell,
  switchChartKind,
  transposeChart,
  unmergeTableCell,
  readPackedRows,
  updateDeckGuide,
  validateViewContext,
  withImageFlip,
  type BoxNode,
  type ChartDisplayKind,
  type ChartNode,
  type ConnectorNode,
  type DiagramEdit,
  type DiagramSetting,
  type ImageNode,
  type ShapeNode,
  type Slide,
  type TableNode,
  type TextNode,
} from '../src/index.ts';

describe('deck sizes, guides, faces, layouts, and moves', () => {
  it('computes dimensions for arbitrary aspect ratios up to 3:1 and rejects extreme ratios', () => {
    assert.deepEqual(slideDimensions('16:9'), { width: 1920, height: 1080 });
    assert.deepEqual(slideDimensions('4:3'), { width: 1440, height: 1080 });
    assert.deepEqual(slideDimensions('9:16'), { width: 1080, height: 1920 });
    assert.deepEqual(slideDimensions('1:1'), { width: 1080, height: 1080 });
    assert.deepEqual(slideDimensions('297:210'), { width: 1527, height: 1080 });
    assert.equal(parseDeckSize('4:1'), undefined);
    assert.equal(parseDeckSize('0:10'), undefined);
  });

  it('normalizes and round-trips guides, moves, layouts, and multi-file faces', () => {
    const idx = normalizeDeckIndex({
      v: 5,
      title: 'Test',
      size: '9:16',
      order: ['s1'],
      guides: { x: [540, 120, 540], y: [960], zero: 'center' },
      moves: { s1: 0.8, 's1->s2': { duration: 1.2, easing: 'ease-out' } },
      layouts: [{ id: 'cover', name: 'Cover', file: 'project/layouts/cover.html' }],
      faces: {
        inter: {
          family: 'Inter',
          files: [
            { src: '/_blob/0123456789abcdef0123456789abcdef', weight: 400, style: 'normal' },
            { src: '/_blob/fedcba9876543210fedcba9876543210', weight: 700, style: 'italic' },
          ],
        },
      },
    });
    assert.deepEqual(idx.guides, { x: [120, 540], y: [960], zero: 'center' });
    assert.equal(idx.faces.inter?.files?.length, 2);
    const updated = updateDeckGuide(idx.guides, 'x', 120, 240);
    assert.deepEqual(updated?.x, [240, 540]);
    const back = normalizeDeckIndex(JSON.parse(serializeDeckIndex(idx)));
    assert.deepEqual(back.guides, idx.guides);
    assert.deepEqual(back.moves, idx.moves);
    assert.deepEqual(back.layouts, idx.layouts);
    assert.equal(normalizeDeckGuides({ x: [] }), undefined);
  });
});

describe('charts compile, serialize, render, edit, and search', () => {
  const sampleHtml = `<section id="c1">
    <x-chart kind="column" legend="bottom" labels="value" grid="on" style="position:absolute;left:100px;top:120px;width:900px;height:520px"><table><caption>Quarterly Revenue</caption><tr><th>Quarter</th><th data-color="#257de0">North</th><th data-color="#f47230">South</th></tr><tr><td>Q1</td><td>120</td><td>80</td></tr><tr><td>Q2</td><td>150</td><td>95</td></tr><tr><td>Q3</td><td>180</td><td>110</td></tr></table></x-chart>
  </section>`;

  it('round-trips <x-chart>, renders SVG across all display kinds, and edits data', () => {
    const res = compileSlide(sampleHtml, { id: 'c1', lints: false });
    assert.equal(res.held, false, JSON.stringify(res.diagnostics));
    const node = res.slide.children[0] as ChartNode;
    assert.equal(node.kind, 'chart');
    assert.equal(node.chart.title, 'Quarterly Revenue');
    assert.equal(node.chart.series.length, 2);
    assert.equal(chartDisplayKind(node.chart), 'column');

    const serialized = serializeSlide(res.slide);
    const res2 = compileSlide(serialized, { id: 'c1', lints: false });
    assert.equal(serializeSlide(res2.slide), serialized);

    for (const kind of ['column', 'stacked-column', 'bar', 'stacked-bar', 'line', 'area', 'combo', 'pie', 'doughnut', 'scatter', 'bubble', 'radar', 'waterfall', 'funnel'] as const) {
      const switched = setChartDisplayKind(node.chart, kind);
      const rendered = renderChartSvg(switched, { width: 800, height: 480 });
      assert.match(rendered.svg, /^<svg\b/);
    }

    const cells = chartToCells(node.chart);
    assert.equal(cells[0]?.[1], 'North');
    cells[1]![1] = '200';
    const edited = applyCellsToChart(node.chart, cells);
    assert.equal(edited?.series[0]?.values[0], 200);
    const transposed = transposeChart(node.chart);
    assert.equal(transposed?.categories[0], 'North');

    const recolored = mapChartColors(node.chart, () => '#112233');
    assert.equal(recolored.series[0]?.color, '#112233');

    const matches = searchSlide(res.slide, 'North');
    assert.equal(matches.length, 1);
    const replaced = replaceOnSlide(res.slide, 'North', 'East', {});
    assert.equal((replaced.slide.children[0] as ChartNode).chart.series[0]?.name, 'East');

    assert.deepEqual(readPackedRows('Q1|120|80; A\\|B|150|'), [['Q1', '120', '80'], ['A|B', '150', '']]);
    assert.deepEqual(readPackedRows('[3,"Q1",120,80,"Q2",150,""]'), [['Q1', '120', '80'], ['Q2', '150', '']]);
  });

  it('keeps the width of the widest bubble in both kinds of slide', () => {
    const bubble = (diameter: string): string =>
      `<section id="c2"><x-chart kind="scatter" bubble-diameter="${diameter}" style="position:absolute;left:100px;top:120px;width:900px;height:520px"><table><tr><th></th><th>Sales</th><th data-sizes>Stores</th></tr><tr><td>1,000</td><td>5</td><td>4</td></tr></table></x-chart></section>`;
    const chartOf = (slide: Slide): ChartNode => slide.children[0] as ChartNode;
    const inline = compileSlide(bubble('100'), { id: 'c2', lints: false });
    assert.equal(chartOf(inline.slide).chart.bubbleDiameter, 100);
    assert.match(serializeSlide(inline.slide), /bubble-diameter="100"/);
    assert.equal(chartOf(inline.slide).chart.series[1]?.sizes, true, 'an option written without a value is on');
    for (const outOfRange of ['0', '0.5', '2001', '-5', 'wide']) {
      assert.equal(chartOf(compileSlide(bubble(outOfRange), { id: 'c2', lints: false }).slide).chart.bubbleDiameter, undefined, outOfRange);
    }

    const deck = createSourceDeck('');
    const { slide } = readSourceSlide(bubble('100'), deck, { id: 'c2', index: 0, lints: false });
    const node = chartOf(slide);
    assert.equal(node.chart.bubbleDiameter, 100);
    assert.equal(node.chart.series[1]?.sizes, true);
    const edited: Slide = { ...slide, children: [{ ...node, chart: { ...node.chart, bubbleDiameter: 150 } }] };
    assert.match(patchSourceSlide(bubble('100'), slide, edited, deck, { id: 'c2', index: 0 }) ?? '', /bubble-diameter="150"/);
  });

  it('sizes the totals of a stack by the chart, not by its first label', () => {
    const draw = (labelSize?: number) => {
      const chart = normalizeChartSpec({
        kind: 'column',
        stack: 'stacked',
        totals: true,
        labels: 'value',
        categories: ['A', 'B'],
        series: [
          { name: 'one', values: [11, 20], ...(labelSize ? { points: { 0: { labelSize } } } : {}) },
          { name: 'two', values: [15, 27] },
        ],
      });
      const { svg, layout } = renderChartSvg(chart, { width: 720, height: 440 });
      const texts = [...svg.matchAll(/<text[^>]*font-size="([\d.]+)"[^>]*>([^<]*)</g)].map((m) => ({ text: m[2], size: m[1] }));
      return { totals: texts.filter(({ text }) => text === '26' || text === '47'), firstLabel: texts.find(({ text }) => text === '11')?.size, plot: layout.plot };
    };
    const plain = draw();
    const large = draw(60);
    assert.equal(plain.totals.length, 2);
    assert.equal(large.firstLabel, '60');
    assert.deepEqual(large.totals, plain.totals);
    assert.deepEqual(large.plot, plain.plot);
  });

  it('writes on a fill in white or dark ink, dark where neither is better or the fill is unknown', () => {
    assert.equal(inkOnFill('#1a1a1a'), '#ffffff');
    assert.equal(inkOnFill('#ffe08a'), '#141413');
    assert.equal(inkOnFill('var(--accent)'), '#141413');
    assert.equal(inkOnFill('rgba(20, 20, 60, 0.2)'), '#ffffff', 'the fill counts as opaque');
  });

  it('takes its size, ink and ground from the element, then the slide', () => {
    assert.deepEqual(chartLook([{ background: '#101820' }, {}]), { size: 24, ink: '#ffffff', bold: false, ground: '#101820' });
    assert.deepEqual(chartLook([{ background: '#ffffff' }, {}]), { size: 24, ink: '#141413', bold: false, ground: '#ffffff' });
    assert.deepEqual(chartLook([{ background: '#101820', color: '#e0f0ff' }, { 'font-size': '40px', 'font-weight': '700' }]), { size: 40, ink: '#e0f0ff', bold: true, ground: '#101820' });
    assert.equal(chartLook([{}, { color: 'rgba(10, 20, 30, 0.5)' }]).ink, '#0a141e', 'the ink is opaque');
    assert.equal(chartLook([{ background: 'linear-gradient(90deg, #000000, #101010)' }, {}]).ground, '#ffffff');
    assert.equal(chartLook([{ background: 'url("a.png")' }, {}]).ground, '#ffffff');
    assert.equal(chartLook([{ background: '#101820' }, { background: '#fff4e0' }]).ground, '#fff4e0');
    assert.equal(chartLook([{ background: '#101820' }, { background: 'transparent' }]).ground, '#101820');
  });

  it('is spoken as its kind, title, description and values', () => {
    const chart = normalizeChartSpec({ kind: 'column', title: 'Sales\n2026', categories: ['A', 'B', 'C'], series: [{ name: 'Rev', values: [3, null, 5] }, { name: 'Cost', values: [1, 2, 3] }], format: '$0.0' });
    assert.equal(chartInWords(chart, 'Bar chart', 'Sales by quarter.', 'en'), 'Bar chart: Sales 2026. Sales by quarter. Rev: A $3.0, C $5.0. Cost: A $1.0, B $2.0, C $3.0.');
    assert.equal(chartInWords({ ...chart, title: undefined, series: chart.series.slice(0, 1) }, 'Horizontal bar chart'), 'Horizontal bar chart. Rev: A $3.0, C $5.0.');
    const pie = normalizeChartSpec({ kind: 'pie', categories: ['A'], series: [{ name: 'One', values: [1] }, { name: 'Two', values: [2] }] });
    assert.equal(chartInWords(pie, 'Pie chart'), 'Pie chart. One: A 1.');
  });

  it('is spoken in 2000 characters at most, in whole ones', () => {
    const rows = Array.from({ length: 600 }, (_, i) => `r${i}`);
    const full = normalizeChartSpec({ kind: 'line', categories: rows, series: Array.from({ length: 5 }, (_, i) => ({ name: `s${i}`, values: rows.map(() => 1) })) });
    assert.equal(chartInWords(full, 'Line chart').length, 2000);
    assert.equal(chartInWords(full, 'Line chart', 'x'.repeat(1987) + '\u{1F600}').length, 1999);
  });

  it('starts labels and layout afresh for another type, except from bars to bars', () => {
    const chart = normalizeChartSpec({
      kind: 'column',
      stack: 'percent',
      labels: 'none',
      labelsAt: 'inside',
      legendAt: '0.1 0.1',
      plot: '0.1 0.1 0.8 0.8',
      categories: ['a', 'b'],
      series: [
        { name: 'x', values: [1, 2], color: '#112233', points: { 0: { color: '#ff0000', shift: '4 4' } } },
        { name: 'y', values: [3, 4] },
      ],
    });
    const palette = ['#112233', '#445566'];
    const bars = switchChartKind(chart, 'stacked-column', 'stacked-bar', palette);
    assert.deepEqual([bars.kind, bars.stack, bars.labels, bars.legendAt, bars.plot, bars.labelsAt], ['bar', 'percent', 'none', undefined, undefined, undefined]);
    assert.deepEqual(bars.series.map((series) => series.color), ['#112233', '#445566']);
    assert.deepEqual(bars.series[0]!.points, { 0: { color: '#ff0000' } });
    assert.equal(switchChartKind(chart, 'stacked-column', 'column', palette).legendAt, '0.1 0.1');

    const pie = switchChartKind(chart, 'stacked-column', 'pie', palette);
    assert.deepEqual([pie.labels, pie.legendAt, pie.stack], ['name percent', undefined, undefined]);
    assert.deepEqual(pie.series[0]!.points, { 0: { color: '#ff0000' }, 1: { color: '#112233' } });
    const line = switchChartKind(pie, 'pie', 'line', palette);
    assert.deepEqual([line.labels, line.series[0]!.points], [undefined, undefined]);
    assert.deepEqual(switchChartKind(chart, 'stacked-column', 'combo', palette).series.map((series) => series.axis), [undefined, 'right']);
  });

  it('starts every type from a sample the format takes as it is', () => {
    const names = { series: (n: number) => `Series ${n}`, item: (n: number) => `Item ${n}` };
    const kinds: ChartDisplayKind[] = [
      'column', 'stacked-column', 'bar', 'stacked-bar', 'combo', 'line', 'area',
      'pie', 'doughnut', 'scatter', 'radar', 'waterfall', 'funnel', 'bubble',
    ];
    for (const kind of kinds) {
      const chart = sampleChart(kind, names);
      assert.equal(chartDisplayKind(chart), kind);
      assert.deepEqual(normalizeChartSpec(JSON.parse(JSON.stringify(chart))), JSON.parse(JSON.stringify(chart)), kind);
    }
    const line = sampleChart('line', names);
    assert.deepEqual(line.categories, ['Item 1', 'Item 2', 'Item 3', 'Item 4']);
    assert.deepEqual(line.series, [
      { name: 'Series 1', values: [45, 30, 60, 75], color: '#257de0' },
      { name: 'Series 2', values: [25, 40, 35, 55], color: '#f47230' },
    ]);
    assert.deepEqual(sampleChart('pie', names).series.map((series) => series.name), ['Series 1']);
    assert.equal(sampleChart('pie', names).labels, 'name percent');
    assert.equal(sampleChart('doughnut', names).series.length, 1);
    const scatter = sampleChart('scatter', names);
    assert.deepEqual([scatter.categories, scatter.series.length], [['10', '20', '30', '40'], 1]);
    assert.deepEqual(sampleChart('combo', names).series.map(({ kind, axis }) => [kind, axis]), [[undefined, undefined], ['line', 'right']]);
  });
});

describe('editable diagrams', () => {
  it('compiles data-diagram, adds/moves/indents/removes steps, and reflows all 9 kinds', () => {
    const html = `<section id="d1">
      <div data-group data-diagram="steps" style="position:absolute;left:80px;top:160px;width:1600px;height:600px">
        <div id="step-1" style="position:absolute;left:0;top:0;width:300px;height:140px"><p>Discover</p></div>
        <div id="step-2" style="position:absolute;left:360px;top:0;width:300px;height:140px"><p>Design</p></div>
        <div id="step-3" style="position:absolute;left:720px;top:0;width:300px;height:140px"><p>Deliver</p></div>
      </div>
    </section>`;
    const res = compileSlide(html, { id: 'd1', lints: false });
    assert.equal(res.held, false);
    let box = res.slide.children[0] as BoxNode;
    assert.equal(box.diagram, 'steps');
    assert.deepEqual(readSteps(box).map(({ words }) => words), ['Discover', 'Design', 'Deliver']);

    const edit = (what: DiagramEdit): void => {
      box = editDiagram(box, what, setting)?.diagram ?? box;
    };
    edit({ do: 'add', step: [2] });
    edit({ do: 'say', step: [3], words: 'Launch' });
    assert.equal(readSteps(box).length, 4);
    edit({ do: 'indent', step: [1] });
    assert.deepEqual(readSteps(box)[1]?.place, [0, 0]);
    edit({ do: 'earlier', step: [2] });
    assert.deepEqual(readSteps(box).map(({ words }) => words), ['Discover', 'Design', 'Launch', 'Deliver']);
    edit({ do: 'remove', step: [1] });
    assert.equal(readSteps(box).length, 3);

    for (const kind of DIAGRAM_KINDS) {
      const drawn = editDiagram(box, { do: 'draw as', kind }, setting)?.diagram;
      assert.equal(drawn?.diagram, kind);
      assert.deepEqual(readSteps(drawn!).map(({ words }) => words), ['Discover', 'Design', 'Deliver']);
    }
  });

  const setting: DiagramSetting = { taken: new Set(), background: { r: 255, g: 255, b: 255, a: 1 }, accent: '#2563eb', starter: 'Text' };
  const step = (n: number, more = '', at = `left:${(n - 1) * 520}px;top:200px;width:420px;height:200px`): string =>
    `<x-shape id="step-${n}" kind="rounded" data-item="${n}" style="position:absolute;${at};background:#1d4ed8" ${more}><p>Step ${n}</p></x-shape>`;
  const diagramOf = (inside: string): BoxNode =>
    compileSlide(`<section id="d1"><div data-group data-diagram="row" style="position:absolute;left:80px;top:160px;width:1460px;height:600px">${inside}</div></section>`, { id: 'd1', lints: false }).slide.children[0] as BoxNode;
  const removedAndAdded = (box: BoxNode, n: number): BoxNode | undefined => {
    const without = editDiagram(box, { do: 'remove', step: [n] }, setting)?.diagram;
    return without && editDiagram(without, { do: 'add', step: [n - 1] }, setting)?.diagram;
  };

  it('keeps what someone put in the diagram by hand as it is, and does not take it for a step', () => {
    const picture = '<img id="photo" src="assets/a.png" alt="A team" style="position:absolute;left:1300px;top:480px;width:120px;height:90px">';
    const line = '<x-connector id="hand" x1="40" y1="560" x2="700" y2="500" style="color:#16a34a"></x-connector>';
    const box = diagramOf(step(1) + step(2) + step(3) + picture + line);
    const both = [box.children[3], box.children[4]];
    const after = removedAndAdded(box, 2)!;
    assert.deepEqual(readSteps(after).map(({ words }) => words), ['Step 1', 'Step 2', 'Text']);
    assert.deepEqual(after.children.slice(-2), both);
    const drawn = editDiagram(box, { do: 'draw as', kind: 'cycle' }, setting)!.diagram;
    assert.deepEqual(drawn.children.filter(({ id }) => id === 'photo' || id === 'hand'), both);
    assert.equal(readSteps(drawn).length, 3);
  });

  it('cannot be edited where a drawing could neither be kept nor thrown away', () => {
    const scattered = ['left:0;top:0;width:200px;height:200px', 'left:900px;top:380px;width:300px;height:120px', 'left:60px;top:420px;width:90px;height:90px', 'left:420px;top:120px;width:260px;height:300px'];
    const inside = (kind: string): string => scattered.map((at, i) => step(i + 1, '', at).replace('kind="rounded"', `kind="${kind}"`)).join('');
    const signs = diagramOf(inside('arrow-right'));
    assert.equal(editDiagram(signs, { do: 'add', step: [3] }, setting), null);
    assert.notEqual(editDiagram(signs, { do: 'say', step: [3], words: 'Other' }, setting), null);
    assert.notEqual(editDiagram(diagramOf(inside('rect')), { do: 'add', step: [3] }, setting), null);
  });

  it('keeps the charts beside steps, each with its own data', () => {
    const chart = (n: number, value: number, more = ''): string =>
      `<x-chart id="chart-${n}" kind="bar" ${more} style="position:absolute;left:${(n - 1) * 520}px;top:420px;width:420px;height:160px"><table><tr><th></th><th>S</th></tr><tr><th>A</th><td>${value}</td></tr></table></x-chart>`;
    const box = diagramOf(step(1) + chart(1, 11) + step(2) + chart(2, 22));
    const values = (of: BoxNode): Array<[string | undefined, number | null | undefined]> => of.children.flatMap((child) => (child.kind === 'chart' ? [[child.id, child.chart.series[0]?.values[0]] as [string | undefined, number | null | undefined]] : []));
    assert.deepEqual(values(box), [['chart-1', 11], ['chart-2', 22]]);
    const after = removedAndAdded(box, 1)!;
    assert.deepEqual(readSteps(after).map(({ words }) => words), ['Step 1', 'Text']);
    assert.deepEqual(values(after), values(box));

    const own = diagramOf(step(1) + chart(1, 11, 'data-item="1@"') + step(2) + chart(2, 22, 'data-item="2@"'));
    const { children } = editDiagram(own, { do: 'draw as', kind: 'cycle' }, setting)!.diagram;
    const charts = children.filter(({ kind }) => kind === 'chart');
    assert.deepEqual(charts, own.children.filter(({ kind }) => kind === 'chart').map(({ diagramPart: _mark, ...chart }) => chart));
  });
});

describe('rich text, UnicodeMath, timing, transitions, and speaker notes', () => {
  it('round-trips sup/sub, math, mailto, data-href, timing, transitions, advance, loop, and kept-markup', () => {
    const html = `<section id="t1" data-transition-style="wipe left 600ms" data-advance="8s" data-loop data-not-shown="&lt;canvas width=&quot;10&quot;&gt;&lt;/canvas&gt;">
      <p id="p1" data-timing="effect:rise;step:1;duration:500ms;easing:ease-out" data-href="#t2" data-columns="2 40" data-tabs="300 r900" data-space="16" data-lines="align:center | shift:24" style="position:absolute;left:100px;top:100px;width:800px;align-content:center">H<sub>2</sub>O and x<sup>2</sup> <span data-words="math">a/b</span> <a href="mailto:team@example.org">Email</a></p>
      <aside>
        **Opening** with *emphasis*
        - Point one
          - Subpoint
        1. Next step
      </aside>
    </section>`;
    const res = compileSlide(html, { id: 't1', lints: false });
    assert.equal(res.held, false, JSON.stringify(res.diagnostics));
    assert.equal(res.slide.transitionStyle?.as, 'wipe');
    assert.equal(res.slide.advance, 8);
    assert.equal(res.slide.loop, true);
    assert.equal(slideNotShownParts(res.slide).length, 1);

    const p = res.slide.children[0] as TextNode;
    assert.equal(p.link, '#t2');
    assert.equal(p.columns?.count, 2);
    assert.equal(p.tabs?.length, 2);
    assert.equal(p.runs.some((r) => r.marks?.sub), true);
    assert.equal(p.runs.some((r) => r.marks?.sup), true);
    assert.equal(p.runs.some((r) => r.marks?.math), true);
    assert.equal(p.runs.some((r) => r.marks?.href === 'mailto:team@example.org'), true);

    const serialized = serializeSlide(res.slide);
    assert.equal(serializeSlide(compileSlide(serialized, { id: 't1', lints: false }).slide), serialized);

    const noteLines = parseNoteLines(res.slide.notes);
    assert.equal(noteLines.length, 4);
    assert.equal(noteLines[0]?.runs[0]?.bold, true);
    assert.equal(noteLines[2]?.level, 1);
    assert.equal(serializeNoteLines(noteLines).includes('**Opening**'), true);
    assert.equal(displayedNotes(res.slide.notes).text.includes('Opening with emphasis'), true);
    const rep = replaceNoteWords(res.slide.notes, 'Opening', 'Intro');
    assert.equal(rep.replaced, 1);
    assert.equal(rep.text.includes('**Intro**'), true);
  });
});

describe('rich tables with merges, custom shapes, connectors, media, and view context', () => {
  it('compiles merged <table data-cells>, navigates spans, detects split merges, and unmerges', () => {
    const html = `<section id="m1">
      <table data-cells style="position:absolute;left:80px;top:80px;width:900px">
        <colgroup><col style="width:300px"><col style="width:300px"><col style="width:300px"></colgroup>
        <tr height="60"><th colspan="2" style="vertical-align:middle;border-bottom:2px solid #333333">Merged</th><th>Right</th></tr>
        <tr><td>A</td><td>B</td><td>C</td></tr>
      </table>
    </section>`;
    const res = compileSlide(html, { id: 'm1', lints: false });
    assert.equal(res.held, false, JSON.stringify(res.diagnostics));
    const table = res.slide.children[0] as TableNode;
    assert.equal(table.ownCells, true);
    assert.deepEqual(table.colWidths, ['300px', '300px', '300px']);
    assert.equal(table.rows[0]?.height, 60);
    assert.equal(isMergedCell(table.rows[0]?.cells[0]), true);

    const grid = buildTableSpanGrid(table);
    assert.equal(grid.cols, 3);
    assert.equal(operationSplitsMerge(table, 'col', 'insert-before', 1), true);
    assert.deepEqual(stepTableCell(table, [0, 0], 'Tab', false), [0, 1]);
    const unmerged = unmergeTableCell(table, 0, 0);
    assert.equal(unmerged.rows[0]?.cells.length, 3);
    assert.equal(isMergedCell(unmerged.rows[0]?.cells[0]), false);
  });

  it('supports freeform shapes, connector turns/heads, picture flip/effects, and sound files', () => {
    const html = `<section id="g1">
      <x-shape kind="rect" outline="M0 0 L100 0 L50 100 Z" dash="6 3" text-inset="10 15 10 15" aria-label="Triangle" style="position:absolute;left:40px;top:40px;width:200px;height:150px;background:#257de0"></x-shape>
      <x-connector x1="100" y1="100" x2="500" y2="300" head-start="dot" head-end="diamond" head-size="1.5 2" dash="4 2" turn="h 50 curved" style="color:#111111;border-width:3px"></x-connector>
      <img src="/_blob/0123456789abcdef0123456789abcdef" alt="Photo" data-flip="x" data-crop="1.5 2 20% 40%" data-reflection="30" data-contact-shadow="40" data-outline="M0 0 L100 0 L100 100 L0 100 Z" style="position:absolute;left:600px;top:40px;width:300px;height:200px;object-fit:fill">
      <img alt="Narration" data-video="project/sound/intro.mp3" data-video-hidden data-video-after="1" data-video-trim="2.5 15" style="position:absolute;left:40px;top:400px;width:64px;height:64px">
    </section>`;
    const res = compileSlide(html, { id: 'g1', lints: false });
    assert.equal(res.held, false, JSON.stringify(res.diagnostics));
    const [shape, conn, img, sound] = res.slide.children as [ShapeNode, ConnectorNode, ImageNode, ImageNode];
    assert.equal(shape.outline, 'M0 0 L100 0 L50 100 Z');
    assert.deepEqual(shape.dash, [6, 3]);
    assert.equal(conn.headStart, 'dot');
    assert.equal(conn.headEnd, 'diamond');
    assert.equal(routeTurnPoints(100, 100, 500, 300, conn.turn!).length, 4);
    assert.equal(img.crop?.down, 2);
    assert.equal(img.reflection, 30);
    const flipped = withImageFlip(img, undefined);
    assert.equal(flipped.flip, undefined);
    assert.equal(flipped.crop?.x, 80);
    assert.equal(sound.video?.src, 'project/sound/intro.mp3');
    assert.equal(sound.video?.hidden, true);
    assert.equal(sound.video?.trim?.from, 2.5);
  });

  it('publishes and validates extended view-context fields and checks project assets', () => {
    const ctx = buildViewContext({
      mode: 'grid',
      slideId: 's1',
      slideIndex: 1,
      slideCount: 4,
      dirty: false,
      selected: [],
      sections: ['sec1'],
      sectionEntries: [{ id: 'sec1', label: 'Opening' }],
      embeds: true,
      codeFrames: true,
      skippedSlides: ['s3', 's4'],
    });
    assert.equal(ctx.embeds, true);
    assert.equal(ctx.codeFrames, true);
    assert.deepEqual(ctx.skippedSlides, ['s3', 's4']);
    assert.equal(ctx.skippedCount, 2);
    assert.equal(ctx.selection?.[0]?.kind, 'section');
    assert.ok(validateViewContext(ctx));

    const deck = createSourceDeck('section{background:#ffffff}');
    assert.equal(readSourceSlide('<section id="s1"><p>Hi</p></section>', deck, { id: 's1' }).held, false);
    const files = new Map<string, string>([
      ['deck.json', JSON.stringify({ v: 5, title: 'D', size: '9:16', order: ['s1'], sections: {}, faces: {}, designSystems: [], attachments: {} })],
      ['slides/s1.html', '<section id="s1"><p>Hello</p></section>'],
    ]);
    const problems = checkSlidesProject(files, { lints: false });
    assert.equal(problems.filter((p) => p.level === 'error').length, 0);
  });
});
