import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, FONT_SIZE_RANGE, nodeAt, pinnedRectOf, scaleChart, type ChartNode, type ConnectorNode, type ListNode, type NodePath, type Slide, type SlideNode, type TableNode, type TextNode } from '@openartifactsai/slides-core';
import { scaleFontSize, scaleLength } from '../src/lib/scale-content.ts';
import {
  anchorShift,
  formatScale,
  gripAnchor,
  gripFactor,
  gripHold,
  holdOnPage,
  needsMeasure,
  parseScaleInput,
  scaleGrips,
  scaleInRange,
  scaleLengths,
  scaleLimits,
  scaleNode,
  scaleSlide,
  scaleStyle,
  stepScale,
  type Measured,
  type ScaleTarget,
  type ScaleUnit,
} from '../src/lib/scale.ts';

const slide = (): Slide =>
  compileSlide(
    `<section id="scale">
  <h1 style="position:absolute;left:100px;top:100px;width:400px;height:80px;font-size:40px;padding:10px 20px;letter-spacing:0.5px">Title</h1>
  <div data-group style="position:absolute;left:600px;top:200px;width:300px;height:200px;border-radius:12px">
    <p style="position:absolute;left:20px;top:30px;width:200px;height:40px;font-size:20px">Inside</p>
  </div>
  <div style="display:flex;flex-direction:column;gap:16px;padding:40px">
    <p style="font-size:24px">First in the flow</p>
    <p style="font-size:24px">Second in the flow</p>
  </div>
</section>`,
    { id: 'scale', lints: false },
  ).slide;

const node = (s: Slide, path: NodePath): SlideNode => nodeAt(s, path)!;

/** A unit for a pinned element at the slide's top level (its host is the slide). */
function pinnedUnit(s: Slide, path: NodePath, measured = new Map<string, Measured>()): ScaleUnit {
  const rect = pinnedRectOf(node(s, path))!;
  return { path, host: { x: 0, y: 0 }, rect, measured };
}

function targetOf(units: ScaleUnit[]): ScaleTarget {
  const x = Math.min(...units.map((u) => u.host.x + u.rect.x));
  const y = Math.min(...units.map((u) => u.host.y + u.rect.y));
  const right = Math.max(...units.map((u) => u.host.x + u.rect.x + u.rect.w));
  const bottom = Math.max(...units.map((u) => u.host.y + u.rect.y + u.rect.h));
  return { units, box: { x, y, w: right - x, h: bottom - y } };
}

describe('scale input', () => {
  it('reads percentages, multiples and widths in px', () => {
    assert.equal(parseScaleInput('150%'), 1.5);
    assert.equal(parseScaleInput('150'), 1.5);
    assert.equal(parseScaleInput('%150'), 1.5);
    assert.equal(parseScaleInput(' 1.5x '), 1.5);
    assert.equal(parseScaleInput('2×'), 2);
    assert.equal(parseScaleInput('800px', 400), 2);
    assert.equal(parseScaleInput('800px'), null);
  });

  it('reads digits of other scripts and a comma for the decimal point, but not thousands', () => {
    assert.equal(parseScaleInput('１５０％'), 1.5);
    assert.equal(parseScaleInput('١٥٠٪'), 1.5);
    assert.equal(parseScaleInput('1,5x'), 1.5);
    assert.equal(parseScaleInput('1,500%'), null);
  });

  it('refuses what is no positive amount', () => {
    for (const text of ['', 'abc', '0', '-50%', '%150x', '1.5.0', '150%%']) assert.equal(parseScaleInput(text, 400), null, text);
  });

  it('says whether a factor is usable, shows it as a percentage and steps it', () => {
    const limits = { min: 0.5, max: 2 };
    assert.equal(scaleInRange(null, limits), false);
    assert.equal(scaleInRange(0.4, limits), false);
    assert.equal(scaleInRange(2, limits), true);
    assert.equal(formatScale(1.2345), '123.5%');
    assert.equal(stepScale(1, true, false, limits), 1.01);
    assert.equal(stepScale(1, false, true, limits), 0.9);
    assert.equal(stepScale(1.95, true, true, limits), 2);
  });
});

describe('scale lengths', () => {
  it('scales absolute lengths and leaves the rest', () => {
    assert.equal(scaleLengths('10px 20px', 2), '20px 40px');
    assert.equal(scaleLengths('0 2px 4px rgba(0,0,0,.2)', 1.5), '0 3px 6px rgba(0,0,0,.2)');
    assert.equal(scaleLengths('50%', 2), '50%');
    assert.equal(scaleLengths('1.5', 2), '1.5');
    assert.equal(scaleLengths('url(a-10px.png)', 2), 'url(a-10px.png)');
  });
});

describe('scale a selection', () => {
  it('changes nothing at 100%', () => {
    const s = slide();
    assert.equal(scaleSlide(s, targetOf([pinnedUnit(s, [0])]), 1, { x: 0, y: 0 }), s);
  });

  it('scales a pinned element about its top-left, text and spacing included', () => {
    const s = slide();
    const next = scaleSlide(s, targetOf([pinnedUnit(s, [0])]), 1.5, { x: 0, y: 0 });
    const title = node(next, [0]);
    assert.deepEqual(pinnedRectOf(title), { x: 100, y: 100, w: 600, h: 120 });
    assert.equal(title.style['font-size'], '60px');
    assert.equal(title.style.padding, '15px 30px');
    assert.equal(title.style['letter-spacing'], '0.75px');
  });

  it('scales a group and what is inside it, leaving the inner positions relative to the group', () => {
    const s = slide();
    const next = scaleSlide(s, targetOf([pinnedUnit(s, [1])]), 2, { x: 0, y: 0 });
    const group = node(next, [1]);
    assert.deepEqual(pinnedRectOf(group), { x: 600, y: 200, w: 600, h: 400 });
    assert.equal(group.style['border-radius'], '24px');
    const inner = node(next, [1, 0]);
    assert.deepEqual(pinnedRectOf(inner), { x: 40, y: 60, w: 400, h: 80 });
    assert.equal(inner.style['font-size'], '40px');
  });

  it('keeps several elements where they are relative to each other', () => {
    const s = slide();
    const next = scaleSlide(s, targetOf([pinnedUnit(s, [0]), pinnedUnit(s, [1])]), 0.5, { x: 0, y: 0 });
    // The box's top-left (100, 100) stays; the group moves halfway towards it.
    assert.deepEqual(pinnedRectOf(node(next, [0])), { x: 100, y: 100, w: 200, h: 40 });
    assert.deepEqual(pinnedRectOf(node(next, [1])), { x: 350, y: 150, w: 150, h: 100 });
  });

  it('writes a place left of or above the box it is in so that it is kept', () => {
    const s = compileSlide('<section id="i"><div style="position:absolute;left:300px;top:300px;width:600px;height:400px"><p style="position:absolute;left:20px;top:10px;width:200px;height:60px">In</p></div></section>', { id: 'i', lints: false }).slide;
    const unit: ScaleUnit = { path: [0, 0], host: { x: 300, y: 300 }, rect: pinnedRectOf(node(s, [0, 0]))!, measured: new Map() };
    const { left, top } = node(scaleSlide(s, targetOf([unit]), 2, { x: -100, y: -60 }), [0, 0]).style;
    assert.deepEqual([left, top], ['calc(0% - 80px)', 'calc(0% - 50px)']);
  });

  it('scales a place left of its group with the group', () => {
    const s = compileSlide('<section id="g"><div data-group style="position:absolute;left:300px;top:300px;width:600px;height:400px"><p style="position:absolute;left:calc(0% - 40px);top:10px;width:200px">Out</p></div></section>', { id: 'g', lints: false }).slide;
    assert.equal(node(scaleSlide(s, targetOf([pinnedUnit(s, [0])]), 2, { x: 0, y: 0 }), [0, 0]).style.left, 'calc(0% - 80px)');
  });

  it('moves the box by the shift a grip asks for', () => {
    const s = slide();
    const unit = pinnedUnit(s, [0]);
    const target = targetOf([unit]);
    // The top-left grip keeps the bottom-right corner in place.
    const shift = anchorShift(target.box, gripAnchor('nw'), 1, 2);
    assert.deepEqual(shift, { x: -400, y: -80 });
    const next = scaleSlide(s, target, 2, shift);
    assert.deepEqual(pinnedRectOf(node(next, [0])), { x: -300, y: 20, w: 800, h: 160 });
  });

  it('leaves a height the text sets for itself to the text', () => {
    const s = compileSlide(`<section id="t"><p style="position:absolute;left:10px;top:20px;width:200px;font-size:20px">Words</p></section>`, { id: 't', lints: false }).slide;
    const unit: ScaleUnit = { path: [0], host: { x: 0, y: 0 }, rect: { x: 10, y: 20, w: 200, h: 30 }, measured: new Map() };
    const next = node(scaleSlide(s, { units: [unit], box: { x: 10, y: 20, w: 200, h: 30 } }, 2, { x: 0, y: 0 }), [0]);
    assert.equal(next.style.width, '400px');
    assert.equal(next.style.height, undefined);
    assert.equal(next.style.left, '10px');
    assert.equal(next.style['font-size'], '40px');
  });

  it('scales the bubbles and text sizes of a chart, between their limits', () => {
    const s = compileSlide(
      `<section id="c"><x-chart kind="scatter" bubble-diameter="100" labels-size="20" style="position:absolute;left:0px;top:0px;width:400px;height:300px;font-size:20px"><table><tr><th></th><th>A</th><th data-sizes>B</th></tr><tr><td>1</td><td>2</td><td>3</td></tr></table></x-chart></section>`,
      { id: 'c', lints: false },
    ).slide;
    const scaled = (factor: number): ChartNode => node(scaleSlide(s, targetOf([pinnedUnit(s, [0])]), factor, { x: 0, y: 0 }), [0]) as ChartNode;
    const larger = scaled(1.5);
    assert.equal(larger.chart.bubbleDiameter, 150);
    assert.equal(larger.chart.labelsSize, 30);
    assert.equal(larger.style['font-size'], '30px');
    assert.equal(scaled(1.2345).chart.bubbleDiameter, 123.45);
    assert.equal(scaled(0.001).chart.bubbleDiameter, 1);
    assert.equal(scaled(40).chart.bubbleDiameter, 2000);
  });

  it('scales the text of a chart from its usual size, without holding the factor back', () => {
    const chart = (css: string): Slide =>
      compileSlide(`<section id="c"><x-chart style="position:absolute;left:0px;top:0px;width:400px;height:300px${css}"><table><tr><th></th><th>A</th></tr><tr><td>Q</td><td>1</td></tr></table></x-chart></section>`, { id: 'c', lints: false }).slide;
    const text = (s: Slide, factor: number): string | undefined => node(scaleSlide(s, targetOf([pinnedUnit(s, [0])]), factor, { x: 0, y: 0 }), [0]).style['font-size'];
    assert.equal(text(chart(''), 2), '48px');
    assert.equal(text(chart(''), 0.5), '12px');
    assert.equal(text(chart(';font-size:10px'), 0.1), '2px');
    assert.equal(text(chart(';font-size:900px'), 2), '1000px');
    assert.equal(scaleLimits(chart(';font-size:10px'), targetOf([pinnedUnit(chart(''), [0])]), node).min, 0.06);
  });

  it('scales the measured height of a chart that sets none', () => {
    const s = compileSlide(`<section id="c"><x-chart style="position:absolute;left:0px;top:0px;width:400px"><table><tr><th></th><th>A</th></tr><tr><td>Q</td><td>1</td></tr></table></x-chart></section>`, { id: 'c', lints: false }).slide;
    assert.equal(needsMeasure(node(s, [0])).size, true);
    const unit: ScaleUnit = { path: [0], host: { x: 0, y: 0 }, rect: { x: 0, y: 0, w: 400, h: 480 }, measured: new Map([['0', { w: 400, h: 480 }]]) };
    assert.equal(node(scaleSlide(s, { units: [unit], box: unit.rect }, 1.5, { x: 0, y: 0 }), [0]).style.height, '720px');
  });

  it('writes down measured sizes for elements the layout sizes', () => {
    const s = slide();
    const measured = new Map<string, Measured>([['2.0', { fontSize: 24 }], ['2', { fontSize: 16 }]]);
    const unit: ScaleUnit = { path: [2, 0], host: { x: 0, y: 0 }, rect: { x: 40, y: 40, w: 500, h: 30 }, measured };
    const next = scaleSlide(s, { units: [unit], box: { x: 40, y: 40, w: 500, h: 30 } }, 2, { x: 0, y: 0 });
    const first = node(next, [2, 0]);
    assert.equal(first.style['font-size'], '48px');
    assert.equal(first.style.position, undefined, 'an element in the flow stays in the flow');
  });
});

describe('scale grips', () => {
  it('turns with the box: a grip pulled along its own axis', () => {
    assert.equal(gripFactor({ w: 200, h: 100 }, 'se', 200, 100), 2);
    assert.equal(gripFactor({ w: 200, h: 100 }, 'e', 100, 0), 1.5);
    // Turned 90°: dragging the right side down widens it.
    assert.ok(Math.abs(gripFactor({ w: 200, h: 100 }, 'e', 0, 100, 90) - 1.5) < 1e-9);
  });

  it('keeps the turned box’s opposite corner in place', () => {
    const box = { w: 100, h: 50 };
    const shift = anchorShift(box, gripAnchor('se'), 1, 2, 90);
    // Its own top-left corner sits at (75, -25) on the slide, before and after.
    assert.ok(Math.abs(shift.x - -75) < 1e-9 && Math.abs(shift.y - 25) < 1e-9, JSON.stringify(shift));
  });

  it('offers every grip for what is pinned on the slide, and the far one in a flow that keeps the top-left', () => {
    const s = slide();
    assert.equal(scaleGrips(s, [[0]], nodeAt), 'all');
    assert.equal(scaleGrips(s, [[1, 0]], nodeAt), 'all');
    assert.equal(scaleGrips(s, [[2, 0]], nodeAt), 'far');
    assert.equal(scaleGrips(s, [[2, 1]], nodeAt), 'far');
    assert.equal(scaleGrips(s, [[0], [1]], nodeAt), 'all');
    assert.equal(scaleGrips(s, [[0], [2]], nodeAt), 'none');
    assert.equal(scaleGrips(s, [[0], [1, 0]], nodeAt), 'none');
  });

  it('offers none where an auto margin would move the element as it grows', () => {
    const grips = (margin: string, before = ''): string => {
      const s = compileSlide(
        `<section id="m"><div style="position:absolute;left:0px;top:0px;width:900px;height:400px;display:flex;flex-direction:row;align-items:flex-start">${before}<p style="${margin}">Block</p></div></section>`,
        { id: 'm', lints: false },
      ).slide;
      return scaleGrips(s, [[0, before ? 1 : 0]], nodeAt);
    };
    assert.equal(grips(''), 'far');
    assert.equal(grips('margin:0 auto 0 0'), 'far');
    assert.equal(grips('margin:0 0 0 auto'), 'none');
    assert.equal(grips('margin:0 auto'), 'none');
    assert.equal(grips('margin:auto 0'), 'none');
    assert.equal(grips('', '<p style="margin:0 auto 0 0">Before</p>'), 'none');
    assert.equal(grips('', '<p>Before</p>'), 'far');
  });

  it('holds a box on the page from the side it is placed from', () => {
    assert.equal(holdOnPage(-30, 400, 1920, 'start'), 0);
    assert.equal(holdOnPage(1700, 400, 1920, 'end'), 1520);
    assert.equal(holdOnPage(-30, 400, 1920, 'center'), -30);
    assert.equal(holdOnPage(1700, 400, 1920, 'start'), 1700);
    // 400×100 at (10, 200), its bottom edge dragged down to 150%.
    const moved = anchorShift({ w: 400, h: 100 }, gripAnchor('s'), 1, 1.5);
    assert.equal(10 + moved.x, -90);
    assert.equal(holdOnPage(10 + moved.x, 600, 1920, 'start'), 0);
  });

  it('holds only the axis across the edge being dragged', () => {
    const at = (style: string): SlideNode => node(compileSlide(`<section id="h"><p style="position:absolute;width:400px;height:100px;${style}">x</p></section>`, { id: 'h', lints: false }).slide, [0]);
    assert.deepEqual(gripHold(at('left:10px;top:20px'), 's'), { axis: 'x', side: 'start' });
    assert.deepEqual(gripHold(at('right:10px;top:20px'), 'n'), { axis: 'x', side: 'end' });
    assert.deepEqual(gripHold(at('left:10px;bottom:20px'), 'e'), { axis: 'y', side: 'end' });
    assert.deepEqual(gripHold(at('left:50%;top:20px;transform:translateX(-50%)'), 's'), { axis: 'x', side: 'center' });
    assert.equal(gripHold(at('left:10px;top:20px'), 'se'), null);
  });
});

describe('scale what an element holds besides its box', () => {
  const scaled = <T extends SlideNode>(kind: T['kind'], source: string, extra: Partial<T>, factor: number, root = true): T => {
    const made = node(compileSlide(`<section id="c">${source}</section>`, { id: 'c', lints: false }).slide, [0]);
    assert.equal(made.kind, kind);
    return scaleNode({ ...made, ...extra } as T, factor, [0], new Map(), root) as T;
  };
  const text = (extra: Partial<TextNode>, factor: number, style = ''): TextNode => scaled<TextNode>('text', `<p style="font-size:40px;${style}">Words</p>`, extra, factor);

  it('scales the lines of a text: spaces, shifts, columns and tab stops', () => {
    const next = text({ lineSpaces: [0, 10], lineLooks: [null, { shift: 40, end: 20, first: -30 }], columns: { count: 2, gap: 24 }, tabs: [{ at: 300, to: 'r' }] }, 1.5);
    assert.deepEqual(next.lineSpaces, [0, 15]);
    assert.deepEqual(next.lineLooks, [null, { shift: 60, end: 30, first: -45 }]);
    assert.equal(next.columns?.gap, 36);
    assert.equal(next.tabs?.[0]?.at, 450);
    assert.equal(next.style['font-size'], '60px');
  });

  it('stops where the format does, and never shrinks a longer length on the way up', () => {
    const next = text({ lineSpaces: [200], lineLooks: [{ shift: -400 }], columns: { count: 2, gap: 200 } }, 2);
    assert.deepEqual(next.lineSpaces, [256]);
    assert.deepEqual(next.lineLooks, [{ shift: -512 }]);
    assert.equal(next.columns?.gap, 256);
    assert.equal(scaleLength(600, 1.5, 512), 600);
    assert.equal(scaleStyle({ border: '10px solid red' }, 2, true, 'box').border, '16px solid red');
    assert.equal(scaleStyle({ border: '10px solid red' }, 2, true, 'shape').border, '20px solid red');
  });

  it('scales the shifts of a table cell with the table', () => {
    const table = node(compileSlide('<section id="t"><table style="width:600px;font-size:30px"><tr><td>One</td><td>Two</td></tr></table></section>', { id: 't', lints: false }).slide, [0]) as TableNode;
    const rows = table.rows.map((row) => ({ ...row, height: 80, cells: row.cells.map((cell) => ({ ...cell, lineLooks: [{ shift: 40 }] })) }));
    const next = scaleNode({ ...table, colWidths: ['400px', '50%'], rows }, 0.5, [0], new Map(), true) as TableNode;
    assert.deepEqual(next.rows[0]!.cells[0]!.lineLooks, [{ shift: 20 }]);
    assert.equal(next.rows[0]!.height, 40);
    assert.deepEqual(next.colWidths, ['200px', '50%']);
    assert.equal(next.style.width, '300px');
  });

  it('scales the pictures of a table cell with a size of their own', () => {
    const icon = (style: string) => `<x-icon name="Star" style="${style}"></x-icon>`;
    const table = node(compileSlide(`<section id="t"><table style="width:600px;font-size:30px"><tr><td>${icon('width:40px;height:40px')}One</td><td>Two${icon('')}</td></tr></table></section>`, { id: 't', lints: false }).slide, [0]) as TableNode;
    const [one, two] = (scaleNode(table, 0.5, [0], new Map(), true) as TableNode).rows[0]!.cells;
    assert.deepEqual([one!.before?.[0]?.style.width, one!.before?.[0]?.style.height], ['20px', '20px']);
    assert.deepEqual(two!.after?.[0]?.style, table.rows[0]!.cells[1]!.after?.[0]?.style);
  });

  it('scales the levels and the item margins of a list', () => {
    const next = scaled<ListNode>('list', '<ul style="font-size:20px"><li>One</li></ul>', { itemMargin: { top: 4, bottom: 8 }, levels: { 1: { 'font-size': '16px' } }, levelMargins: { 1: { top: 2, bottom: 6 } } }, 2);
    assert.deepEqual(next.itemMargin, { top: 8, bottom: 16 });
    assert.equal(next.levels?.[1]?.['font-size'], '32px');
    assert.deepEqual(next.levelMargins?.[1], { top: 4, bottom: 12 });
  });

  it('scales margins, drops one that comes to nothing and leaves auto alone', () => {
    assert.equal(text({}, 2, 'margin:10px auto 0 5px').style.margin, '20px auto 0 10px');
    assert.equal(text({}, 2, 'margin:0').style.margin, undefined);
    assert.equal(scaleStyle({ margin: '0px 0px' }, 2, false).margin, undefined);
  });

  it('keeps words that are already small at their size, and shrinks no word below the smallest size but them', () => {
    const run = (size: string, factor: number): string | undefined => text({ runs: [{ text: 'tiny', marks: { look: { 'font-size': size } } }] as TextNode['runs'] }, factor).runs[0]!.marks?.look?.['font-size'];
    assert.equal(run('6px', 1), '6px');
    assert.equal(run('6px', 2), '12px');
    assert.equal(scaleFontSize(6, 0.5), Math.max(3, Math.min(6, FONT_SIZE_RANGE.min)));
    assert.equal(scaleFontSize(33.33, 1), 33.3);
  });

  it('scales the bends of a connector with it', () => {
    const line = node(compileSlide('<section id="l"><x-connector x1="10" y1="20" x2="210" y2="120"></x-connector></section>', { id: 'l', lints: false }).slide, [0]);
    assert.ok(line.kind === 'connector');
    const next = scaleNode({ ...line, turn: { first: 'h', at: 50, stops: ['-40px', '60px', '50%'] } }, 2, [0], new Map(), true) as ConnectorNode;
    assert.deepEqual(next.turn?.stops, ['-80px', '120px', '50%']);
  });

  it('scales the sizes a chart sets and leaves the rest to its box', () => {
    const chart: ChartNode['chart'] = { kind: 'line', categories: ['a'], titleSize: 30, series: [{ name: 's', values: [1], markerSize: 8 }] };
    const next = scaleChart(chart, 1.5);
    assert.equal(next.titleSize, 45);
    assert.equal(next.series[0]!.markerSize, 12);
    assert.equal(next.legendSize, undefined);
  });
});

describe('scale limits', () => {
  it('keeps type inside the font size range and the box large enough to grab', () => {
    const s = slide();
    const limits = scaleLimits(s, targetOf([pinnedUnit(s, [0])]), nodeAt);
    // 40px type: 2px at 5%, 1000px at 2500%. The box's 400px side stays at 24px or more (6%).
    assert.deepEqual(limits, { min: 0.06, max: 25 });
  });

  it('always allows 100%', () => {
    const s = compileSlide(`<section id="t"><p style="position:absolute;left:0;top:0;width:10px;height:10px;font-size:1200px">x</p></section>`, { id: 't', lints: false }).slide;
    const limits = scaleLimits(s, targetOf([pinnedUnit(s, [0])]), nodeAt);
    assert.equal(limits.max, 1);
    assert.equal(limits.min, 1);
  });
});
