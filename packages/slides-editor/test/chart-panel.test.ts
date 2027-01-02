import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CHART_TEXT_SIZE_RANGE, chartLook, compileSlide, normalizeChartSpec, type ChartSpec } from '@openartifactsai/slides-core';
import { settleTypedText } from '@openartifactsai/ui/number-entry';
import { chartPaints, coloringSample, withColoring } from '../src/lib/chart-colors.ts';
import {
  axisFactor,
  canGoRight,
  canHaveTable,
  canHaveTotals,
  canStack,
  chartExtras,
  labelMode,
  labelModes,
  labelPlaces,
  legendPlaces,
  numberFormats,
  seriesCombine,
  spareRoom,
  withDataTable,
  withExtra,
  withLabelMode,
  withLabelPlace,
  withLegend,
  withLegendShown,
  withNumberFormat,
} from '../src/lib/chart-edits.ts';
import { chartLookAt } from '../src/lib/chart-look.ts';
import { chartKindOptions } from '../src/lib/chart-names.ts';
import { chartDoubleClick, clickedPart, editableSeries, colorOfPart, partLabelled, withPartColor, withPartLabel, withWrittenLabel, withoutPart } from '../src/lib/chart-parts.ts';
import { chartPicture } from '../src/lib/chart-pictures.ts';
import { nextChoice, nextInGrid } from '../src/lib/choice-steps.ts';
import { pickPart, pickedPart, selectedAlone, useChartFocus } from '../src/state/chart-focus.ts';
import { useView } from '../src/state/view.ts';

const chartOf = (spec: Partial<ChartSpec>): ChartSpec =>
  normalizeChartSpec({ kind: 'column', categories: ['a', 'b', 'c'], series: [{ name: 'x', values: [1, 5, 2] }, { name: 'y', values: [3, 4, 6] }], ...spec });
const one = [{ name: 'x', values: [1, 5, 2] }];
const KINDS: Record<string, Partial<ChartSpec>> = {
  column: {},
  single: { series: one },
  stacked: { stack: 'stacked' },
  percent: { stack: 'percent' },
  bar: { kind: 'bar' },
  line: { kind: 'line' },
  area: { kind: 'area' },
  pie: { kind: 'pie' },
  doughnut: { kind: 'doughnut' },
  scatter: { kind: 'scatter', categories: ['1', '2', '3'] },
  radar: { kind: 'line', radar: 'lines' },
  waterfall: { waterfall: 'joined', series: one },
  funnel: { kind: 'bar', funnel: true, series: one },
};
const kindsWhere = (test: (chart: ChartSpec) => boolean): string[] => Object.keys(KINDS).filter((kind) => test(chartOf(KINDS[kind]!)));

describe('font size field of the chart panel', () => {
  const typed = (text: string) => settleTypedText(text, CHART_TEXT_SIZE_RANGE)?.value;

  it('takes sizes from 2 to 96 px', () => {
    assert.deepEqual(['2', '12.5', '96'].map(typed), [2, 12.5, 96]);
  });

  it('brings other numbers to the nearer end and takes no words', () => {
    assert.deepEqual(['1', '0', '97', 'big'].map(typed), [2, 2, 96, undefined]);
  });
});

describe('chart types on offer', () => {
  it('lists the common ones first', () => {
    assert.deepEqual(chartKindOptions().map(({ value }) => value), [
      'column', 'stacked-column', 'bar', 'stacked-bar', 'combo', 'line', 'area', 'pie', 'doughnut', 'scatter',
      'radar', 'waterfall', 'funnel', 'bubble',
    ]);
  });

  it('each have a picture of their own, without words', () => {
    const pictures = chartKindOptions().map(({ value }) => chartPicture(value));
    assert.equal(new Set(pictures).size, pictures.length);
    for (const picture of pictures) {
      assert.match(picture, /^<svg /);
      assert.doesNotMatch(picture, /<text|NaN/);
    }
  });

  it('are stepped through with the arrow keys, round the ends', () => {
    const last = chartKindOptions().length - 1;
    assert.deepEqual([nextChoice('ArrowRight', 0, last + 1), nextChoice('ArrowDown', last, last + 1), nextChoice('ArrowLeft', 0, last + 1), nextChoice('ArrowUp', 3, last + 1)], [1, 0, last, 2]);
    assert.deepEqual([nextChoice('ArrowRight', 1, 5, true), nextChoice('ArrowLeft', 1, 5, true), nextChoice('ArrowDown', 1, 5, true)], [0, 2, 2]);
    assert.equal(nextChoice('Tab', 1, 5), null);
  });

  it('are stepped through by row and column in the insert menu, up to the edges', () => {
    const at = (key: string, index: number, rtl = false) => nextInGrid(key, index, 14, 5, rtl);
    assert.deepEqual([at('ArrowRight', 0), at('ArrowRight', 4), at('ArrowRight', 13), at('ArrowLeft', 0)], [1, 5, 13, 0]);
    assert.deepEqual([at('ArrowDown', 1), at('ArrowDown', 9), at('ArrowDown', 12), at('ArrowUp', 6), at('ArrowUp', 3)], [6, 13, 12, 1, 3]);
    assert.deepEqual([at('ArrowRight', 3, true), at('ArrowLeft', 3, true)], [2, 4]);
    assert.equal(at('Enter', 3), null);
  });
});

describe('the text of a chart on its slide', () => {
  const lookIn = (section: string, chart = '') => {
    const { slide } = compileSlide(
      `<section id="s" style="${section}"><x-chart kind="column" style="${chart}"><table><tr><th></th><th>a</th></tr><tr><td>x</td><td>1</td></tr></table></x-chart></section>`,
      { id: 's', lints: false },
    );
    return chartLookAt(slide!, [0]);
  };

  it('is 24 px where the chart names no size', () => {
    assert.equal(lookIn('background: #ffffff').size, 24);
    assert.equal(lookIn('background: #ffffff', 'font-size: 40px').size, 40);
  });

  it('is told from the ground, which is white under a gradient', () => {
    assert.deepEqual([lookIn('background: #101820').ground, lookIn('background: #101820').ink], ['#101820', '#ffffff']);
    assert.equal(lookIn('background: linear-gradient(90deg, #000000, #101010)').ground, '#ffffff');
  });
});

describe('controls that fit the chart', () => {
  it('stack values where several series stand on one axis', () => {
    assert.deepEqual(kindsWhere(canStack), ['column', 'stacked', 'percent', 'bar', 'line', 'area']);
  });

  it('set the hole of a ring and the gap between bars', () => {
    assert.deepEqual(spareRoom(chartOf(KINDS.doughnut!)), { key: 'hole', percent: 60, min: 10, max: 90 });
    assert.deepEqual(spareRoom(chartOf({ gap: 30 })), { key: 'gap', percent: 30, min: 0, max: 500 });
    assert.deepEqual(kindsWhere((chart) => spareRoom(chart) === null), ['line', 'area', 'pie', 'scatter', 'radar']);
    assert.equal(spareRoom(chartOf({ kind: 'line', series: [...one, { name: 'y', values: [3, 4, 6], kind: 'column' }] }))?.key, 'gap');
  });

  it('show a data table under upright charts, and totals over stacks', () => {
    assert.deepEqual(kindsWhere(canHaveTable), ['column', 'single', 'stacked', 'percent', 'line', 'area', 'waterfall']);
    assert.deepEqual(kindsWhere(canHaveTotals), ['stacked']);
  });

  it('put the legend at the line ends only where every series is a line', () => {
    assert.deepEqual(legendPlaces(chartOf({})), ['none', 'top', 'bottom', 'left', 'right']);
    assert.deepEqual(kindsWhere((chart) => legendPlaces(chart).includes('end')), ['line', 'radar']);
  });

  it('show shares only where the values make up a whole', () => {
    assert.deepEqual(labelModes(chartOf({})), ['none', 'value', 'name', 'name value']);
    assert.deepEqual(kindsWhere((chart) => labelModes(chart).includes('percent')), ['stacked', 'percent', 'pie', 'doughnut']);
  });

  it('show and hide the parts the type has', () => {
    const parts = (chart: ChartSpec) => chartExtras(chart).map(({ extra, shown }) => (shown ? extra : `no ${extra}`));
    assert.deepEqual(parts(chartOf({})), ['no title', 'legend', 'no labels', 'axis', 'gridlines']);
    assert.deepEqual(parts(chartOf({ kind: 'pie', labels: 'name percent' })), ['no title', 'no legend', 'labels']);
    assert.deepEqual(parts(chartOf(KINDS.funnel!)), ['no title', 'no legend', 'no labels', 'gridlines']);
    for (const kind of Object.keys(KINDS)) {
      const chart = chartOf(KINDS[kind]!);
      for (const { extra, shown } of chartExtras(chart)) {
        const pressed = withExtra(chart, extra, !shown, 'Sales');
        assert.equal(chartExtras(pressed).find((part) => part.extra === extra)?.shown, !shown, `${kind} ${extra}`);
      }
    }
    assert.equal(withExtra(chartOf({}), 'title', true, 'Sales').title, 'Sales');
    assert.deepEqual([withExtra(chartOf({}), 'labels', true, '').labels, withExtra(chartOf({ kind: 'pie' }), 'labels', true, '').labels], ['value', 'percent']);
  });
});

describe('the series that can be set', () => {
  it('are those drawn as series of their own', () => {
    assert.deepEqual(editableSeries(chartOf({})), [0, 1]);
    assert.deepEqual(editableSeries(chartOf({ kind: 'pie' })), [0]);
    assert.deepEqual(editableSeries(chartOf({ kind: 'doughnut' })), [0]);
    const bubbles = chartOf({ kind: 'scatter', series: [{ name: 'x', values: [1, 2, 3] }, { name: 'size', values: [1, 2, 3], sizes: true }] });
    assert.deepEqual(editableSeries(bubbles), [0]);
  });

  it('take another kind or axis beside others only, one staying on the left', () => {
    assert.equal(seriesCombine(chartOf({})), true);
    assert.equal(seriesCombine(chartOf({ series: one })), false);
    assert.equal(seriesCombine(chartOf({ kind: 'bar' })), false);
    assert.equal(seriesCombine(chartOf({ kind: 'line', radar: 'lines' })), false);
    const right = chartOf({ series: [{ name: 'x', values: [1] }, { name: 'y', values: [2], axis: 'right' }] });
    assert.deepEqual([canGoRight(right, 0), canGoRight(right, 1)], [false, true]);
  });
});

describe('a selected part of a chart', () => {
  it('is the series first, then its value, and the value at once where there is nothing between', () => {
    const chart = chartOf({});
    assert.deepEqual(clickedPart(chart, null, { series: 1, row: 2 }), { series: 1 });
    assert.deepEqual(clickedPart(chart, { series: 0 }, { series: 1, row: 2 }), { series: 1 });
    assert.deepEqual(clickedPart(chart, { series: 1 }, { series: 1, row: 2 }), { series: 1, row: 2 });
    assert.deepEqual(clickedPart(chart, { series: 1, row: 0 }, { series: 1, row: 2 }), { series: 1, row: 2 });
    assert.deepEqual(clickedPart(chart, { series: 1, row: 0 }, { series: 1 }), { series: 1 });
    assert.deepEqual(clickedPart(chartOf({ series: one }), null, { series: 0, row: 1 }), { series: 0, row: 1 });
    assert.deepEqual(clickedPart(chartOf({ kind: 'pie' }), null, { series: 0, row: 1 }), { series: 0, row: 1 });
    assert.equal(clickedPart(chart, { series: 1 }, null), null);
    assert.equal(clickedPart(chart, null, { series: 7 }), null);
  });

  it('takes a color and a label of its own', () => {
    const chart = chartOf({ series: [{ name: 'x', values: [1, 5, 2], color: '#112233', fadeColor: '#ffffff', markerColor: '#000000', points: { 0: { color: '#ff0000' } } }] });
    const colored = withPartColor(chart, { series: 0 }, '#445566');
    assert.deepEqual([colored.series[0]!.color, colored.series[0]!.fadeColor, colored.series[0]!.markerColor], ['#445566', undefined, undefined]);
    assert.equal(colorOfPart(colored, { series: 0, row: 0 }), '#ff0000');
    assert.equal(colorOfPart(withPartColor(chart, { series: 0, row: 1 }, '#00FF00'), { series: 0, row: 1 }), '#00ff00');

    const labelled = withPartLabel(chart, { series: 0, row: 1 }, true);
    assert.deepEqual([0, 1].map((row) => partLabelled(labelled, { series: 0, row })), [false, true]);
    const all = withPartLabel(labelled, { series: 0 }, true);
    assert.deepEqual([all.series[0]!.labels, all.series[0]!.points?.[1]], ['value', {}]);
    assert.equal(partLabelled(withPartLabel(all, { series: 0, row: 1 }, false), { series: 0, row: 1 }), false);
    assert.equal(partLabelled(withPartLabel(all, { series: 0 }, false), { series: 0 }), false);
  });

  it('takes words of its own on one label', () => {
    const chart = chartOf({ labels: 'value', series: [{ name: 'x', values: [1, 5, 2], points: { 1: { color: '#ff0000' } } }] });
    assert.deepEqual(withWrittenLabel(chart, { series: 0, row: 1 }, 'Best').series[0]!.points, { 1: { color: '#ff0000', label: 'Best' } });
    assert.deepEqual(chart.series[0]!.points, { 1: { color: '#ff0000' } });
  });

  it('is selected until the selection, the slide or the shape of the data changes', () => {
    const chart = chartOf({});
    useView.setState({ current: 's', selection: [[0]] });
    assert.deepEqual([selectedAlone('s', [0]), selectedAlone('s', [1]), selectedAlone('t', [0]), selectedAlone(null, [0])], [true, false, false, false]);
    pickPart(chart, { series: 1, row: 2 });
    assert.deepEqual(pickedPart(chart), { series: 1, row: 2 });
    assert.deepEqual(pickedPart(withPartColor(chart, { series: 1, row: 2 }, '#ff0000')), { series: 1, row: 2 });
    assert.equal(pickedPart(chartOf({ series: one })), null);
    useChartFocus.setState({ dataAsked: true });
    useView.setState({ selection: [[0]] });
    assert.deepEqual([pickedPart(chart), useChartFocus.getState().dataAsked], [{ series: 1, row: 2 }, true], 'the same element again');
    useView.setState({ selection: [[0], [1]] });
    assert.deepEqual([pickedPart(chart), useChartFocus.getState().dataAsked, selectedAlone('s', [0])], [null, false, false]);
  });

  it('is removed: a series while another is left, a value emptied', () => {
    const chart = chartOf({});
    assert.deepEqual(withoutPart(chart, { series: 0 })?.series.map(({ name }) => name), ['y']);
    assert.equal(withoutPart(chartOf({ series: one }), { series: 0 }), null);
    assert.deepEqual(withoutPart(chart, { series: 0, row: 1 })?.series[0]!.values, [1, null, 2]);
  });

  it('opens the data by a double click on a chart that was selected alone', () => {
    const state = { alone: true, editable: true, locked: false };
    assert.equal(chartDoubleClick(state), 'open');
    assert.equal(chartDoubleClick({ ...state, alone: false }), 'nothing');
    assert.equal(chartDoubleClick({ ...state, editable: false }), 'nothing');
    assert.equal(chartDoubleClick({ ...state, locked: true }), 'refuse');
  });
});

describe('labels of a chart', () => {
  it('can stand where its type has room for them', () => {
    const places = (spec: Partial<ChartSpec>) => labelPlaces(chartOf({ labels: 'value', ...spec }));
    assert.deepEqual(places({}), { value: 'outside', options: ['outside', 'inside', 'center', 'below'] });
    assert.deepEqual(places({ stack: 'stacked' }), { value: 'center', options: ['inside', 'center', 'below'] });
    assert.deepEqual(places({ stack: 'stacked', waterfall: 'joined' })?.options, ['outside', 'inside', 'center', 'below']);
    assert.deepEqual(places({ kind: 'pie' }), { value: 'center', options: ['outside', 'inside', 'center'] });
    assert.deepEqual(places({ kind: 'pie', labelsAt: 'fit' }), { value: 'fit', options: ['fit', 'outside', 'inside', 'center'] });
    assert.deepEqual(places({ kind: 'line', labelsAt: 'left' }), { value: 'left', options: ['left', 'outside', 'center', 'below'] });
    assert.deepEqual(places({ kind: 'line', labelsAt: 'inside' }), { value: 'outside', options: ['outside', 'center', 'below'] });
    assert.equal(places({ kind: 'doughnut' }), null);
    assert.equal(places({ kind: 'line', radar: 'lines' }), null);
    assert.equal(places({ labels: 'none' }), null);
  });

  it('all move to the place that is picked, and those moved by hand with them', () => {
    const chart = chartOf({ series: [{ name: 'x', values: [1, 5, 2], labelsAt: 'below', points: { 0: { shift: '0.1 0.1', labelAt: 'left', color: '#ff0000' } } }, { name: 'y', values: [3, 4, 6] }] });
    const moved = withLabelPlace(chart, 'inside');
    assert.equal(moved.labelsAt, 'inside');
    assert.deepEqual(moved.series.map(({ labelsAt, points }) => [labelsAt, points]), [[undefined, { 0: { color: '#ff0000' } }], [undefined, undefined]]);
  });

  it('show one thing in the whole chart once a mode is picked', () => {
    const chart = chartOf({ series: [{ name: 'x', values: [1, 5, 2], labels: 'percent', labelsFormat: '0.0%', points: { 0: { label: 'top' } } }, { name: 'y', values: [3, 4, 6] }] });
    assert.equal(labelMode(chart), 'percent');
    assert.equal(labelMode(chartOf({ series: [{ name: 'x', values: [1, 5, 2], points: { 0: { label: '' } } }] })), 'value');
    const plain = withLabelMode(chart, 'value');
    assert.deepEqual([plain.labels, plain.series[0]!.labels, plain.series[0]!.labelsFormat, plain.series[0]!.points], ['value', undefined, undefined, { 0: {} }]);
    const shares = withLabelMode(chartOf({ labels: 'value', labelsFormat: '$0' }), 'percent');
    assert.deepEqual([shares.format, shares.labelsFormat], ['$0', '$0']);
    assert.equal(withLabelMode(chartOf({ labels: 'percent', labelsFormat: '0.0%' }), 'value').labelsFormat, undefined);
  });
});

describe('layout by hand', () => {
  const placed = chartOf({ legendAt: '0.1 0.1', legendOver: true, plot: '0.1 0.1 0.8 0.8', xTitleAt: '0.5 0.9', yTitleAt: '0.1 0.5', y2TitleAt: '0.9 0.5' });
  const kept = ({ legendAt, legendOver, plot, xTitleAt, yTitleAt, y2TitleAt }: ChartSpec) => [legendAt, legendOver, plot, xTitleAt, yTitleAt, y2TitleAt];

  it('of the legend outlasts the data table, that of the plot and the axis titles does not', () => {
    const table = withDataTable(placed, true);
    assert.deepEqual([table.table, ...kept(table)], [true, '0.1 0.1', true, undefined, undefined, undefined, undefined]);
    assert.equal(withDataTable(table, false).table, undefined);
  });

  it('ends when the legend is given a side, hidden or shown', () => {
    const gone = [undefined, undefined, undefined, undefined, undefined, undefined];
    assert.deepEqual([withLegend(placed, 'left').legend, ...kept(withLegend(placed, 'left'))], ['left', ...gone]);
    assert.deepEqual([withLegendShown(placed, false).legend, ...kept(withLegendShown(placed, false))], ['none', ...gone]);
    assert.equal(withLegendShown({ ...placed, legend: 'none' }, true).legend, undefined);
    assert.equal(withLegendShown(chartOf({ series: one, legend: 'none' }), true).legend, 'top');
    assert.equal(withLegendShown(chartOf({ kind: 'pie', labels: 'name percent', legend: 'none' }), true).legend, 'right');
  });
});

describe('number formats of a chart', () => {
  it('are shown by a number of the chart, each look once', () => {
    const labels = numberFormats(undefined, 1200).map(({ label }) => label);
    assert.deepEqual(labels.slice(0, 7), ['1,200', '1,200.0', '1,200.00', '1200%', '120000%', '120000.0%', '$1,200']);
    assert.deepEqual(numberFormats('0', 5).filter(({ label }) => label === '5'), [{ value: '0', label: '5' }]);
  });

  it('replace those of the axis and of every label', () => {
    const chart = withNumberFormat(chartOf({ yFormat: '0%', labelsFormat: '0', series: [{ name: 'x', values: [1], labelsFormat: '$0' }] }), '#,##0');
    assert.deepEqual([chart.format, chart.yFormat, chart.labelsFormat, chart.series[0]!.labelsFormat], ['#,##0', undefined, undefined, undefined]);
  });

  it('give the limits of an axis in percent where it counts in percent', () => {
    assert.deepEqual([axisFactor(chartOf({ stack: 'percent' }), 'y'), axisFactor(chartOf({ format: '0"%"' }), 'y'), axisFactor(chartOf({ y2Format: '0.0%' }), 'y2')], [100, 1, 100]);
  });
});

describe('chart colors', () => {
  const white = chartLook([{ background: 'linear-gradient(90deg, #000000, #101010)' }, {}]);

  it('are made for the ground, white where it cannot be told', () => {
    assert.equal(white.ground, '#ffffff');
    const paints = chartPaints(['#ffffff', '#808080', '#0050ff', '#0052ff', '#00800080'], white);
    assert.deepEqual(paints.colors.slice(0, 2), ['#0050ff', '#f47230'], 'greys, faint and like colors are left out');
    assert.deepEqual(coloringSample('deck', paints), paints.colors.slice(0, 3));
    assert.deepEqual(coloringSample('shades', paints), ['#0050ff', '#5389ff', '#a6c2ff']);
    assert.deepEqual(coloringSample('highlight', paints), ['#d5d5d4', '#0050ff', '#afafae']);
    assert.deepEqual(coloringSample('highlight', chartPaints(['#0050ff'], { ink: '#ffffff', ground: '#000000' }))[0], '#2e2e2e');
  });

  it('go over the series, the slices of a pie, or the one value that stands out', () => {
    const paints = chartPaints([], white);
    const [first, second] = paints.colors;
    const colors = (chart: ChartSpec) => chart.series.map(({ color }) => color);
    const points = (chart: ChartSpec, series = 0) => [0, 1, 2].map((row) => chart.series[series]!.points?.[row]?.color);
    const dirty = chartOf({ series: [{ name: 'x', values: [1, 5, 2], points: { 0: { color: '#ff0000' } }, markerColor: '#ff0000' }, { name: 'y', values: [3, 4, 6] }] });
    assert.deepEqual(colors(withColoring(dirty, 'deck', paints)), [first, second]);
    assert.deepEqual(points(withColoring(dirty, 'deck', paints)), [undefined, undefined, undefined]);
    assert.equal(withColoring(dirty, 'deck', paints).series[0]!.markerColor, undefined);
    assert.equal(colors(withColoring(dirty, 'highlight', paints))[1], first, 'the last series');
    assert.equal(colors(withColoring(dirty, 'highlight', paints, { series: 0 }))[0], first);
    assert.deepEqual(points(withColoring(chartOf({ series: one }), 'highlight', paints)), [undefined, first, undefined], 'the largest value');
    assert.deepEqual(points(withColoring(dirty, 'highlight', paints, { series: 1, row: 0 }), 1), [first, undefined, undefined]);
    assert.deepEqual(points(withColoring(chartOf({ kind: 'pie', series: one }), 'deck', paints)), paints.colors.slice(0, 3));
  });
});
