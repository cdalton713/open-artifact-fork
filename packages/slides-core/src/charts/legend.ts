/** A chart's title and its legend: how large they are, where they stand, and how much of the chart they take. */

import { CHART_LINE, CUT, clipLine, setInLines } from './labels.ts';
import { markerMark } from './markers.ts';
import { seriesColor, type ChartSeriesSpec, type ChartSpec } from './model.ts';
import {
  cut,
  esc,
  greatest,
  nameAttributes,
  num,
  placedAt,
  rectMark,
  sum,
  textBlock,
  within,
  type Box,
  type Sheet,
  type Side,
} from './sheet.ts';
import { drawnSeries, drawsLine, drawsMarkers, drawsTrend, isListed, isRound, isStacked, isWaterfall, legendPlace, pointColor, rowName, seriesKind } from './shown.ts';

/** Draws the title and takes its room. Returns where it stands. */
export function drawTitle(sheet: Sheet): Box | undefined {
  const { chart, room, centered } = sheet;
  if (!chart.title) return undefined;
  const size = chart.titleSize ?? sheet.size * 1.25;
  const bold = chart.titleBold !== false;
  if (centered) cut(room, 'top', size / 2);
  const widthOf = (line: string): number => sheet.measure(line, size, bold);
  const width = Math.max(1, centered ? room.w - 2 * size : room.w);
  const lines = setInLines(chart.title, width, chart.title.split('\n').length + 2, widthOf);
  const box: Box = { x: room.x, y: room.y, w: greatest(lines.map(widthOf)), h: lines.length * size * CHART_LINE };
  if (centered) box.x += (room.w - box.w) / 2;
  const at = placedAt(sheet, chart.titleAt);
  if (at) {
    box.x = within(at.x + size * 0.3, 0, Math.max(0, sheet.width - box.w));
    box.y = within(at.y + size * 0.3, 0, Math.max(0, sheet.height - box.h));
  }
  sheet.labels.push(
    textBlock(lines, centered ? box.x + box.w / 2 : box.x, box.y + box.h / 2, { size, bold, color: chart.titleColor ?? sheet.ink, anchor: centered ? 'middle' : 'start' }, 'data-chart-part="title"'),
  );
  sheet.hits.push({ target: { part: 'title' }, text: chart.title, ...box });
  const above = at !== undefined && at.y < sheet.height / 8 ? Math.max(0, box.y - room.y) : 0;
  cut(room, 'top', box.h + (centered ? size * 0.3 : sheet.size / 2) + above);
  return box;
}

interface Entry {
  words: string;
  color: string;
  edge?: string;
  /** Width of the edge of a swatch. */
  edgeWidth?: number;
  /** A swatch, or a stroke with or without the series' marker on it. */
  symbol: { swatch: true } | { stroke?: { dashed: boolean }; dot?: ChartSeriesSpec };
  target?: { part: 'series' | 'category'; index: number };
}

function seriesEntry(chart: ChartSpec, series: ChartSeriesSpec, index: number): Entry {
  const kind = seriesKind(chart, series);
  const base = { words: series.name, color: seriesColor(chart, index), edge: series.edgeColor, edgeWidth: series.width, target: { part: 'series', index } } as const;
  const dot = drawsMarkers(chart, series) ? series : undefined;
  if ((kind !== 'line' && kind !== 'scatter') || !(dot || drawsLine(chart, series))) return { ...base, symbol: { swatch: true } };
  return { ...base, symbol: { ...(drawsLine(chart, series) && { stroke: { dashed: series.dashed === true } }), dot } };
}

function legendEntries(sheet: Sheet): Entry[] {
  const { chart } = sheet;
  if (isRound(chart)) {
    const series = chart.series[0];
    return chart.categories.map((_, row) => ({
      words: rowName(chart, row, sheet.locale),
      color: pointColor(chart, 0, row),
      edge: series?.points?.[row]?.edgeColor ?? series?.edgeColor,
      edgeWidth: series?.width,
      symbol: { swatch: true },
      target: { part: 'category', index: row },
    }));
  }
  const listed = drawnSeries(chart).filter((i) => isListed(chart.series[i]!));
  if (listed.length === 0) return [];
  const trends = chart.series.flatMap((series, i): Entry[] => {
    if (!drawsTrend(chart, series) || series.trendName === undefined) return [];
    return [{ words: series.trendName, color: series.trendColor ?? seriesColor(chart, i), symbol: { stroke: { dashed: series.trendDashed !== false } } }];
  });
  return [...listed.map((i) => seriesEntry(chart, chart.series[i]!, i)), ...trends];
}

interface Item {
  entry: Entry;
  lines: string[];
  /** Of the words. */
  width: number;
  /** How wide its symbol is, and the column it stands in the middle of. */
  symbol: number;
  slot: number;
  x: number;
  end: number;
}

interface Setting {
  rows: Item[][];
  w: number;
  h: number;
  /** Entries there is no room for, and names that had to be cut. */
  hidden: number;
  shortened: number;
  columns: number;
}

interface LegendRoom {
  width: number;
  height: number;
  /** The widest a name is set. */
  name: number;
  /** The names may take up to this many lines. */
  lines: number;
  /** The size is the chart's own wish, not up to the entries. */
  fixed: boolean;
  upright: boolean;
}

/** Sets the entries in `columns` columns, or, with none, one after the other in as many rows as they need. */
function setEntries(sheet: Sheet, entries: readonly Entry[], em: number, columns: number, room: LegendRoom): Setting {
  const { chart, centered } = sheet;
  const widthOf = (line: string): number => sheet.measure(line, em, chart.legendBold);
  const symbolOf = (entry: Entry): number => ('stroke' in entry.symbol && entry.symbol.stroke ? em * (centered ? 2 : 1.3) : em * 0.7);
  const most = Math.max(1, Math.floor(room.height / (em * 1.5) + 0.01)) * (columns || 99);
  const shown = entries.slice(0, Math.min(120, most));
  const inColumn = (of: (entry: Entry) => number): number[] =>
    Array.from({ length: columns || 1 }, (_, c) => greatest(shown.filter((_, i) => columns === 0 || i % columns === c).map(of)));

  const symbols = inColumn(symbolOf);
  const natural = inColumn((entry) => greatest(entry.words.split('\n').map(widthOf)));
  const budget = room.width - (columns ? sum(symbols) + em * (1.4 * columns - 1) : em * 2.4);
  const widest = Math.min(room.name, budget);
  const tries = Array.from({ length: 20 }, (_, i) => widest * (1 - i / 20));
  const wrap = tries.find((width) => sum(natural.map((own) => Math.min(own, width))) <= budget + 0.01) ?? budget / (columns || 1);

  const items = shown.map((entry): Item => {
    const lines = centered ? setInLines(entry.words, wrap, room.lines, widthOf) : [clipLine(entry.words, wrap, widthOf)];
    return { entry, lines, width: greatest(lines.map(widthOf)), symbol: symbolOf(entry), slot: symbolOf(entry), x: 0, end: 0 };
  });

  const rows: Item[][] = [];
  if (columns) {
    const texts = inColumn(() => 0);
    items.forEach((item, i) => (texts[i % columns] = Math.max(texts[i % columns]!, item.width)));
    items.forEach((item, i) => {
      const before = i % columns;
      item.x = sum(symbols.slice(0, before)) + sum(texts.slice(0, before)) + before * em * 1.4;
      item.slot = symbols[before]!;
      item.end = item.x + item.slot + em * 0.4 + texts[before]!;
      if (before === 0) rows.push([]);
      rows.at(-1)!.push(item);
    });
  } else {
    let x = Infinity;
    for (const item of items) {
      const width = item.slot + em * 0.4 + item.width;
      if (x + width > room.width) {
        rows.push([]);
        x = 0;
      }
      item.x = x;
      item.end = x + width;
      rows.at(-1)!.push(item);
      x = item.end + em;
    }
  }
  const heights = rows.map((row) => em * (0.3 + CHART_LINE * greatest(row.map((item) => item.lines.length))));
  while (rows.length > 1 && sum(heights) > room.height + 0.01) {
    rows.pop();
    heights.pop();
  }
  const kept = rows.flat();
  const w = greatest(kept.map((item) => item.end));
  const h = sum(heights);
  const shortened = kept.filter(({ entry, lines }) => !entry.words.includes(CUT) && lines.some((line) => line.endsWith(CUT))).length;
  const broken = w > room.width + 0.01 || h > room.height + 0.01 || (shortened > 0 && wrap < em * 5);
  return { rows, w, h, columns, shortened, hidden: entries.length - kept.length + (broken ? entries.length : 0) };
}

/** Whether setting `a` shows the legend better than `b`: more of it, then in less space. */
function isBetter(a: Setting, b: Setting, room: LegendRoom): boolean {
  const cost = (setting: Setting): number[] => {
    const extra = sum(setting.rows.flat().map((item) => item.lines.length - 1));
    const size = room.fixed ? Math.max(setting.w / room.width, setting.h / room.height) + (setting.columns ? 0 : 1) : setting.h;
    return [setting.hidden, setting.shortened, ...(room.upright && !room.fixed ? [setting.columns] : [extra, size])];
  };
  const [mine, other] = [cost(a), cost(b)];
  const at = mine.findIndex((value, i) => Math.abs(value - other[i]!) > 0.001);
  return at >= 0 && mine[at]! < other[at]!;
}

function drawSymbol({ color, edge, edgeWidth = 1.5, symbol }: Entry, x: number, middle: number, width: number, em: number): string {
  if ('swatch' in symbol) {
    const side = em * 0.7;
    return rectMark({ x, y: middle - side / 2, w: side, h: side }, { fill: color, ...(edge !== undefined && { stroke: edge, width: edgeWidth }) });
  }
  let out = '';
  if (symbol.stroke) {
    const dash = symbol.stroke.dashed ? `${num(em / 3)} ${num(em / 4)}` : undefined;
    out += `<line x1="${num(x)}" y1="${num(middle)}" x2="${num(x + width)}" y2="${num(middle)}" stroke="${esc(color)}" stroke-width="${num(em / 6)}"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  }
  if (symbol.dot) {
    const paint = { fill: symbol.dot.markerColor ?? color, ...(edge !== undefined && { stroke: edge, width: Math.max(1, em / 20) }) };
    out += markerMark(symbol.dot, [x + width / 2, middle], em * 0.28, paint);
  }
  return out;
}

/** The side of the room a legend that lies over it covers least of, and how much that is. */
function coveredSide(room: Box, over: Box, gap: { x: number; y: number }): { side: Side; amount: number; share: number } {
  const sides: [Side, number][] = [
    ['top', over.y + over.h - room.y + gap.y],
    ['bottom', room.y + room.h - over.y + gap.y],
    ['left', over.x + over.w - room.x + gap.x],
    ['right', room.x + room.w - over.x + gap.x],
  ];
  return sides
    .map(([side, amount]) => ({ side, amount, share: amount / (side === 'left' || side === 'right' ? room.w : room.h) }))
    .reduce((least, one) => (one.share < least.share ? one : least));
}

/** Draws the legend and takes its room. Names written at the ends of lines are none of it. */
export function drawLegend(sheet: Sheet, title: Box | undefined): Box | undefined {
  const { chart, room, centered } = sheet;
  const place = legendPlace(chart);
  if (place === 'none' || place === 'end') return undefined;
  let entries = legendEntries(sheet);
  if (entries.length === 0) return undefined;
  const upright = place === 'left' || place === 'right';
  const climbs =
    upright && (chart.kind === 'column' || chart.kind === 'area') && !isWaterfall(chart) && !chart.yReverse && chart.series.some((series) => isStacked(chart, series));
  if (climbs) entries = [...entries.filter((entry) => entry.target).reverse(), ...entries.filter((entry) => !entry.target)];

  const at = placedAt(sheet, chart.legendAt);
  const fixed = at !== undefined && at.w > 0 && at.h > 0;
  const size = chart.legendSize ?? sheet.size;
  const outer = centered ? size / 2 : 0;
  const card = chart.legendBackColor !== undefined || chart.legendEdgeColor !== undefined;
  const settle = (em: number): { setting: Setting; space: LegendRoom; pad: [number, number]; em: number } => {
    const pad: [number, number] = card ? [em * 0.4, fixed ? 0 : em * 0.2] : [0, 0];
    const space: LegendRoom = {
      width: (fixed ? at.w : upright ? room.w / 2 : room.w - 2 * outer) - 2 * pad[0],
      height: (fixed ? at.h : upright ? room.h - 2 * outer : room.h / 3) - 2 * pad[1],
      name: 0,
      lines: 1,
      fixed,
      upright,
    };
    space.name = fixed ? space.width : room.w * (upright ? 0.35 : 0.8);
    const counts = Array.from({ length: Math.max(1, Math.min(entries.length, 12, Math.floor(space.width / (em * 2)))) }, (_, i) => i + 1);
    const columns = !centered && !fixed ? [upright ? 1 : 0] : upright && !fixed ? counts : [...counts, 0];
    let best: Setting | undefined;
    for (const lines of centered ? [4, 2, 1] : [1]) {
      for (const count of columns) {
        const setting = setEntries(sheet, entries, em, count, { ...space, lines });
        if (!best || isBetter(setting, best, space)) best = setting;
      }
    }
    return { setting: best!, space, pad, em };
  };
  let chosen = settle(size);
  for (const share of fixed ? [0.9, 0.8, 0.7] : []) {
    if (chosen.setting.hidden + chosen.setting.shortened === 0) break;
    chosen = settle(size * share);
  }
  const { setting, pad, em } = chosen;

  const box: Box = { x: room.x, y: room.y, w: fixed ? at.w : setting.w + 2 * pad[0], h: fixed ? at.h : setting.h + 2 * pad[1] };
  if (place === 'left') box.x += outer;
  else if (place === 'right') box.x += room.w - outer - box.w;
  else if (centered) box.x += (room.w - box.w) / 2;
  if (upright) box.y += (room.h - box.h) / 2;
  else if (place === 'bottom') box.y += room.h - outer - box.h;
  else if (!title) box.y += outer;
  if (at) {
    box.x = within(at.x, 0, Math.max(0, sheet.width - box.w));
    box.y = within(at.y, 0, Math.max(0, sheet.height - box.h));
  }

  if (card) sheet.labels.push(rectMark(box, { fill: chart.legendBackColor, ...(chart.legendEdgeColor !== undefined && { stroke: chart.legendEdgeColor, width: sheet.hair }) }));
  let y = box.y + (box.h - setting.h) / 2;
  const look = { size: em, color: chart.legendColor ?? sheet.quiet, bold: chart.legendBold };
  for (const row of setting.rows) {
    const height = em * (0.3 + CHART_LINE * greatest(row.map((item) => item.lines.length)));
    const middle = y + height / 2;
    const wide = centered && setting.columns === 0 ? row.at(-1)!.end : setting.w;
    const left = box.x + (box.w - wide) / 2;
    for (const { entry, lines, width, symbol, slot, x } of row) {
      sheet.labels.push(drawSymbol(entry, left + x + (slot - symbol) / 2, middle, symbol, em));
      const start = left + x + slot + em * 0.4;
      sheet.labels.push(textBlock(lines, start, middle, look, entry.target ? nameAttributes(entry.target.part, entry.target.index) : ''));
      if (entry.target) sheet.hits.push({ target: entry.target, text: entry.words, x: left + x, y, w: slot + em * 0.4 + width, h: height });
    }
    y += height;
  }

  if (chart.legendOver) return box;
  const gap = { x: size * (centered ? 0.5 : 1), y: size * 0.4 };
  if (at) {
    const { side, amount, share } = coveredSide(room, box, gap);
    if (share <= 0.5) cut(room, side, Math.max(0, amount));
  } else if (upright) cut(room, place, (place === 'left' ? box.x + box.w - room.x : room.x + room.w - box.x) + gap.x);
  else cut(room, place, (place === 'top' ? box.y + box.h - room.y : room.y + room.h - box.y) + gap.y);
  return box;
}
