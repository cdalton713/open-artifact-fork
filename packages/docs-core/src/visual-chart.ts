import {
  check,
  type VisualAxis,
  type VisualAnnotation,
  type VisualChart,
  type VisualChartCell,
  type VisualDefinition,
  type VisualFormat,
  type VisualLabel,
  type VisualMark,
  type VisualRow,
  type VisualSources,
  type VisualStat,
  type VisualStatCell,
  type VisualTable,
  type VisualTone,
} from './visual-definition.ts';
import { sansWidth, textWidth } from './text-width.ts';
import { clearOfNext, clearOfShortBars, layNames, NAME_LINE, NAME_SIZE, onBars, type Box, type ValueLabel } from './visual-labels.ts';
import { escapeSvg as esc, type RenderedVisual } from './visual-svg.ts';

const INK = '#23272d';
const MUTED = '#555f70';
const RULE = '#d8dde3';
const SERIES = ['#2867be', '#427c72', '#855ea5', '#b66b27', '#b94b69', '#616d37', '#427fa0', '#88534b'];
const width = 760;
const num = (n: number) => {
  check(Number.isFinite(n), 'A chart coordinate is out of range.');
  return Number(n.toFixed(2));
};

interface Datum {
  row: VisualRow;
  source: string;
  index: number;
}
const location = (d: Datum, column: string) => ` data-source="${esc(d.source)}" data-column="${esc(column)}" data-row="${d.index}"`;
const textId = (id: string) => ` data-text-id="${id}"`;
const attribute = (name: string, value: string) => ` ${name}="${esc(value)}"`;
const label = (x: number, y: number, value: string, anchor = 'start', size = 13, fill = INK, attrs = '') =>
  `<text x="${num(x)}" y="${num(y)}" text-anchor="${anchor}" font-size="${size}" fill="${fill}"${attrs}>${esc(value)}</text>`;
/** A name under its slot. On more than one line it is still one label, that reads and is picked as a whole. */
const nameUnder = (x: number, y: number, lines: string[], attrs: string) =>
  lines.length > 1
    ? `<text text-anchor="middle" font-size="${NAME_SIZE}" fill="${MUTED}"${attrs}>${lines.map((line, i) => `<tspan x="${num(x)}" y="${num(y + i * NAME_LINE)}">${esc(line)}</tspan>`).join(' ')}</text>`
    : label(x, y, lines[0] ?? '', 'middle', NAME_SIZE, MUTED, attrs);
/** A name that climbs to its slot, and ends there. */
const nameSlanted = (x: number, y: number, name: string, attrs: string) => label(x, y, name, 'end', NAME_SIZE, MUTED, `${attrs} transform="rotate(-45 ${num(x)} ${num(y)})"`);
const rect = (x: number, y: number, w: number, h: number, color: string, attrs = '') =>
  `<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" fill="${color}"${attrs}/>`;
const line = (x: number, y: number, x2: number, y2: number, stroke: string, attrs = '') =>
  `<line x1="${num(x)}" y1="${num(y)}" x2="${num(x2)}" y2="${num(y2)}" stroke="${stroke}"${attrs}/>`;
/** How wide a name or a value on a chart is, in pixels. */
const nameWidth = (s: string) => sansWidth(s) * NAME_SIZE;
/** How wide a label is at a font size, in pixels. */
const labelWidth = (s: string, size: number) => textWidth(s, size, 7);
/** One line of at most `pixels`, its end replaced with … when it is longer. */
const fit = (s: string, pixels: number, size = 13) => {
  if (labelWidth(s, size) <= Math.max(7, pixels)) return s;
  let kept = '';
  for (const char of s) {
    if (labelWidth(kept + char + '…', size) > pixels) break;
    kept += char;
  }
  return kept + '…';
};
const value = (d: Datum, key: string) => {
  check(Object.hasOwn(d.row, key), `Missing ${key} in ${d.source} row ${d.index}.`);
  return d.row[key]!;
};
const number = (d: Datum, key: string) => {
  const n = value(d, key);
  check(typeof n === 'number', `${key} must hold numbers.`);
  return n;
};
const category = (d: Datum, key: string) => {
  const v = value(d, key);
  check(v !== null, `${key} needs a category.`);
  return String(v);
};
function instant(v: string): number {
  check(/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.test(v), 'Use ISO dates or timestamps with a time zone.');
  const t = Date.parse(v);
  check(Number.isFinite(t) && (v.length !== 10 || new Date(t).toISOString().startsWith(v)), `Invalid date ${v}.`);
  return t;
}
/** Time buckets retain their empty slots. A missing month is a gap and never shortens the distance between its neighbours. */
function timeSlots(names: string[], period: VisualChart['axes']['x'][0]['period']) {
  const dates = names.map(instant).sort((a, b) => a - b);
  if (!period) return [...names].sort((a, b) => instant(a) - instant(b));
  const slots: string[] = [];
  const labels = new Map(names.map(name => [instant(name), name]));
  const cursor = new Date(dates[0]!);
  const stop = dates.at(-1)!;
  while (cursor.getTime() <= stop) {
    check(slots.length < 5000, 'Choose a wider time period.');
    slots.push(labels.get(cursor.getTime()) ?? cursor.toISOString());
    if (period === 'year') cursor.setUTCFullYear(cursor.getUTCFullYear() + 1);
    else if (period === 'month' || period === 'quarter') cursor.setUTCMonth(cursor.getUTCMonth() + (period === 'month' ? 1 : 3));
    else if (period === 'hour') cursor.setUTCHours(cursor.getUTCHours() + 1);
    else cursor.setUTCDate(cursor.getUTCDate() + (period === 'week' ? 7 : 1));
  }
  const seen = new Set(slots);
  check(
    names.every(n => seen.has(n)),
    'Align the dates with the requested time period.',
  );
  return slots;
}
function formatted(value: VisualRow[string], format?: VisualFormat): string {
  if (value === null) return '';
  if (format?.kind === 'time') {
    const date = new Date(instant(String(value)));
    const month = date.getUTCMonth();
    const digits = (n: number) => String(n).padStart(2, '0');
    const codes: Record<string, string> = {
      Y: String(date.getUTCFullYear()),
      y: digits(date.getUTCFullYear() % 100),
      m: digits(month + 1),
      b: 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[month]!,
      d: digits(date.getUTCDate()),
      H: digits(date.getUTCHours()),
      M: digits(date.getUTCMinutes()),
      S: digits(date.getUTCSeconds()),
      '%': '%',
    };
    return format.spec.replace(/%(.)/g, (_, key) => codes[key]!);
  }
  if (typeof value !== 'number') return String(value);
  const spec = format?.spec;
  let words = String(Number(value.toPrecision(8)));
  if (spec === '~s') {
    const power = Math.max(0, Math.min(5, Math.floor(Math.log10(Math.abs(value)) / 3)));
    words = String(Number((value / 1000 ** power).toPrecision(3))) + ['', 'k', 'M', 'G', 'T', 'P'][power];
  } else if (spec === ',d') words = Math.round(value).toLocaleString('en-US');
  else if (spec) {
    const percent = spec.endsWith('%');
    words = (value * (percent ? 100 : 1)).toFixed(Number(spec.at(-2))) + (percent ? '%' : '');
    if (spec.startsWith('+') && value >= 0) words = '+' + words;
  }
  return (format?.prefix ?? '') + words + (format?.suffix ?? '');
}
function color(d: Datum, key: string, tone?: VisualTone, fallback = INK) {
  if (!tone) return fallback;
  const n = number(d, tone.column ?? key);
  const [low = 0, high = low] = tone.cutoffs ?? [];
  if (n >= low && n < high) return MUTED;
  return n >= high !== !!tone.reverse ? '#137455' : '#b43a39';
}
function notes(d: Datum, labels: VisualLabel[] = [], format?: VisualFormat): string {
  return labels.map(item => (item.kind === 'text' ? item.text : formatted(value(d, item.column), item.format ?? format))).join(' · ');
}
function ordered(values: string[], order?: NonNullable<VisualMark['group']>['order']): string[] {
  const unique = [...new Set(values)];
  if (order?.kind === 'list') {
    const keys = new Set(order.values);
    check(
      unique.every(v => keys.has(v)),
      'Include all categories in the list order.',
    );
    return order.values;
  }
  if (order?.kind === 'natural') return unique.sort(new Intl.Collator('en', { numeric: true }).compare);
  return unique;
}
const groupKeys = (rows: Datum[], s?: VisualMark['group']) =>
  s
    ? ordered(
        rows.map(d => category(d, s.by)),
        s.order,
      )
    : [''];

const NEARLY = 1e-9;
const whole = (n: number) => Math.abs(n - Math.round(n)) < NEARLY;
const ROUND_STEPS = [1, 2, 5];
/** More steps to choose from where the usual ones miss a limit or the grid of the axis across. */
const MORE_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8];

/** The smallest step a number format tells apart on an axis that reaches `most`; 0 for any. */
function finestStep(format: VisualFormat | undefined, most: number): number {
  const spec = format?.spec ?? '';
  if (spec === ',d') return 1;
  if (spec === '~s') return 10 ** (Math.floor(Math.log10(most)) - 2);
  const places = /\.(\d)([f%])$/.exec(spec);
  return places ? 10 ** -(Number(places[1]) + (places[2] === '%' ? 2 : 0)) : 0;
}

/**
 * Ticks on round values. A side without a limit of its own reaches out to a tick; one with a limit ends there.
 * `room` is how many steps there is space for, `match` how many the axis across has.
 */
function roundTicks(min: number, max: number, axis: VisualAxis, room: number, match?: number): number[] {
  const finest = finestStep(axis.format, Math.max(Math.abs(min), Math.abs(max)));
  const first = (step: number) => (axis.min === undefined ? Math.floor(min / step + NEARLY) : Math.ceil(min / step - NEARLY));
  const last = (step: number) => (axis.max === undefined ? Math.ceil(max / step - NEARLY) : Math.floor(max / step + NEARLY));
  const lands = (step: number) => (axis.min === undefined || whole(min / step)) && (axis.max === undefined || whole(max / step));
  const find = (steps: number[], count: number, fits: (step: number, rough: number) => boolean) => {
    const rough = Math.max((max - min) / count, finest);
    const unit = 10 ** Math.floor(Math.log10(rough));
    return [unit, unit * 10]
      .flatMap(size => steps.map(step => step * size))
      .find(step => step >= rough * (1 - NEARLY) && (!finest || whole(step / finest)) && fits(step, rough));
  };
  const ticks = (from: number, count: number, step: number) => Array.from({ length: count + 1 }, (_, i) => (from + i) * step);
  if (match) {
    const step = find(MORE_STEPS, match, step => {
      const count = last(step) - first(step);
      return lands(step) && (axis.max === undefined ? count <= match : count === match);
    });
    if (step) return ticks(max <= 0 && axis.min === undefined ? last(step) - match : first(step), match, step);
  }
  const usual = find(ROUND_STEPS, room, () => true)!;
  const step = lands(usual) ? usual : (find(MORE_STEPS, room, (step, rough) => step <= rough * 2.5 && lands(step)) ?? usual);
  return ticks(first(step), last(step) - first(step), step);
}

/** `room` is how many steps the axis has space for; without it the axis ends at its outermost values. */
function scale(values: number[], axis: VisualAxis, baseline: boolean, room?: number, match?: number) {
  const log = axis.type === 'log';
  if (!values.length) values = [axis.min ?? (log ? 1 : 0)];
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (log) check(min > 0, 'Log scales need positive values.');
  if (axis.min !== undefined) check(min >= axis.min, 'A value falls below the minimum.');
  if (axis.max !== undefined) check(max <= axis.max, 'A value lies above the maximum.');
  min = axis.min ?? (baseline ? Math.min(0, min) : min);
  max = axis.max ?? (baseline ? Math.max(0, max) : max);
  if (min === max) {
    if (axis.max === undefined) max = log ? max * 10 : max + (Math.abs(max) * 0.1 || 1);
    else if (axis.min === undefined) min = log ? min / 10 : min - (Math.abs(min) * 0.1 || 1);
  }
  check(min < max, 'The y maximum must exceed the minimum.');
  const round = room && !log && (axis.min === undefined || axis.max === undefined) ? roundTicks(min, max, axis, room, match) : undefined;
  if (round) {
    min = axis.min ?? Math.min(min, round[0]!);
    max = axis.max ?? Math.max(max, round.at(-1)!);
  }
  const low = log ? Math.log(min) : min;
  const span = (log ? Math.log(max) : max) - low;
  const pos = (v: number) => ((log ? Math.log(v) : v) - low) / span;
  const ticks = round ?? Array.from({ length: 5 }, (_, i) => (log ? Math.exp(low + (span * i) / 4) : min + (span * i) / 4));
  /** How many even steps the ticks divide the axis into; undefined when it ends between two ticks. */
  const steps = Math.abs(pos(ticks[0]!)) < NEARLY && Math.abs(pos(ticks.at(-1)!) - 1) < NEARLY ? ticks.length - 1 : undefined;
  return { pos, ticks, steps, base: Math.min(max, Math.max(0, min)) };
}

/** A change as a stat writes it: with its sign, plus its small print. */
function change(d: Datum, delta: NonNullable<VisualStat['deltas']>[number]): string {
  const amount = number(d, delta.column);
  const n = formatted(amount, delta.format);
  return (amount >= 0 && !n.startsWith('+') ? '+' : '') + n;
}

function stat(def: VisualStat, d: Datum) {
  const amount = number(d, def.column);
  const result = [label(24, 52, formatted(amount, def.format), 'start', 40, color(d, def.column, def.tone), location(d, def.column))];
  if (def.labels) result.push(label(24, 80, notes(d, def.labels), 'start', 14, MUTED));
  const top = def.labels ? 111 : 83;
  for (const [i, delta] of (def.deltas ?? []).entries())
    result.push(
      label(24, top + 24 * i, change(d, delta) + ' ' + notes(d, delta.labels), 'start', 16, color(d, delta.column, delta.tone ?? {}), location(d, delta.column)),
    );
  return { body: result.join(''), height: top + 24 * (def.deltas?.length ?? 0) - 14 };
}

/** Reject an oversized chart while laying it out, before allocating all its repeated labels. */
class Drawing {
  private readonly parts: string[] = [];
  size = 0;
  push(...items: string[]) {
    for (const item of items) {
      this.size += item.length;
      check(this.size <= 4_000_000, 'Summarize the rows or draw fewer labels.');
      this.parts.push(item);
    }
  }
  toString() {
    return this.parts.join('');
  }
}

interface Point {
  d: Datum;
  key: string;
  slot: number;
  group: number;
  panel: number;
  y: number;
  from?: number;
  whisker?: [number, number];
}

type XAxisSpec = VisualChart['axes']['x'][0];
type Scale = ReturnType<typeof scale>;

/** Names along a line, each behind its colour, on as many lines as they take. */
function legendIn(out: Drawing) {
  let x = 24;
  let y = 16;
  return {
    add(text: string, fill: string, id?: string) {
      const w = Math.min(710, 28 + labelWidth(text, 12));
      if (x + w > 736) {
        x = 24;
        y += 20;
      }
      check(y <= 516, 'Use shorter legend labels or fewer series.');
      out.push(rect(x, y - 10, 10, 10, fill), label(x + 15, y, fit(text, w - 18, 12), 'start', 12, MUTED, id ? textId(id) : ''));
      x += w;
    },
    /** The baseline of the last line. */
    get y() {
      return y;
    },
  };
}

/** Where rows lie along x: a slot for each category or period, or else the number or instant itself. */
function alongX(x: XAxisSpec, rows: Datum[]) {
  const band = x.type === 'band' || !!x.period;
  let names = ordered(
    rows.map(d => category(d, x.column)),
    x.order,
  );
  if (x.type === 'time') names = timeSlots(names, x.period);
  const slots = new Map(names.map((name, i) => [name, i]));
  const amount = (d: Datum, key: string) => (x.type === 'time' ? instant(category(d, key)) : number(d, key));
  const slot = (d: Datum, key: string) => (band ? slots.get(category(d, key))! : amount(d, key));
  return { band, names, amount, slot };
}

/** The x scale of numbers or instants. `room` rounds its ticks. */
const xScaleOf = (x: XAxisSpec, values: number[], room?: number) => scale(values, { type: x.type === 'log' ? 'log' : 'linear', format: x.format }, false, room);

/** Each mark's rows as points: their panel, their place along x, their series and their height. */
function prepare(marks: VisualMark[], x: XAxisSpec, get: (key?: string) => Datum[], slot: (d: Datum, key: string) => number, panelOf: (d: Datum) => number) {
  let series = 0;
  let bars = 0;
  const prepared = marks.map(mark => {
    const records = get(mark.source);
    const split = mark.group ?? mark.stack;
    const categories = groupKeys(records, split);
    check(categories.length <= 32, 'Use at most 32 series on one mark.');
    const styles = groupKeys(records, mark.hatch ?? mark.dash);
    check(styles.length <= 3, 'Use at most three hatch or dash styles.');
    const colors = categories.map(() => SERIES[series++ % SERIES.length]!);
    const names = split ? categories : [mark.title ?? [mark.y].flat().join('–')];
    const start = bars;
    if (mark.type === 'bar') bars += mark.group ? categories.length : 1;
    const col = Array.isArray(mark.y) ? mark.y[1] : mark.y;
    const key = mark.shade ?? col;
    const axis = mark.axis ?? 0;
    const radius = mark.size ? Math.max(1, ...records.map(d => number(d, mark.size!))) : 1;
    const points: Point[] = [];
    for (const d of records) {
      if (value(d, key) === null) continue;
      const panel = panelOf(d);
      if (mark.size) check(number(d, mark.size) >= 0, 'Point sizes must be nonnegative.');
      const p: Point = { d, key, panel, slot: slot(d, x.column), group: split ? categories.indexOf(category(d, split.by)) : 0, y: number(d, key) };
      if (Array.isArray(mark.y)) p.from = number(d, mark.y[0]);
      if (mark.whisker) p.whisker = [number(d, mark.whisker[0]), number(d, mark.whisker[1])];
      points.push(p);
    }
    points.sort((a, b) => a.group - b.group || a.slot - b.slot);
    if (mark.stack) {
      const totals = new Map<string, number>();
      for (const p of points) {
        const id = `${p.panel}:${p.slot}:${p.y < 0}`;
        p.from = totals.get(id) ?? 0;
        p.y += p.from;
        totals.set(id, p.y);
      }
    }
    return { mark, points, col, axis, start, radius, colors, styles, names };
  });
  return { prepared, bars };
}

/** One row of an annotation's source: the columns it draws and where they fall. */
function range(item: VisualAnnotation, d: Datum, slot: (d: Datum, key: string) => number) {
  const columns = item.kind === 'rule' ? [item.value] : item.range;
  const values = columns.map(key => (item.axis === 'x' ? slot(d, key) : number(d, key)));
  check(values.every(Number.isFinite), 'Name a category that the axis includes.');
  return { item, d, columns, values };
}

/** What a mark says under the pointer: where it is along x, its series and its value, as the axes write them. */
function markWords(x: XAxisSpec, axis: VisualAxis | undefined, band: boolean, mark: VisualMark, d: Datum, p: Point): string {
  const along = formatted(value(d, x.column), x.format);
  const amount = (n: VisualRow[string]) => formatted(n, axis?.format);
  const split = mark.group ?? mark.stack;
  const series = split ? category(d, split.by) : mark.title;
  const spread = p.whisker ? ` (${p.whisker.map(amount).join('–')})` : '';
  if (mark.type === 'tile') return `${along}, ${category(d, String(mark.y))}: ${amount(value(d, p.key))}`;
  // A point of a scatter plot has no category: its name, when it carries one, and each of its measures.
  if (mark.type === 'point' && !band) {
    const named = mark.labels?.find(l => l.kind === 'column');
    const measures = [`${x.title ?? x.column} ${along}`, `${axis?.title ?? p.key} ${amount(value(d, p.key))}`, ...(mark.size ? [`${mark.size} ${formatted(value(d, mark.size))}`] : [])].join(', ');
    return (named ? `${formatted(value(d, named.column), named.format)}: ${measures}` : measures) + spread;
  }
  const measure = Array.isArray(mark.y) ? mark.y.map(column => amount(value(d, column))).join('–') : amount(value(d, p.key));
  const of = series ?? (Array.isArray(mark.y) ? '' : p.key);
  return `${along}, ${of ? `${of} ` : ''}${measure}${spread}`;
}

/** A table row's height, and one with a sparkline in it. */
const ROW = 27;
const CHART_ROW = 36;
/** A line of small print under a stat cell's number. */
const SMALL_LINE = 15;
/** The widest a sparkline is drawn: wider, and it reads as a flat line. */
const SPARK_WIDTH = 220;

/** A chart cell laid out once for all its rows: they share what runs along x, and each has a y scale of its own. */
function spark(cell: VisualChartCell, source: string, get: (key?: string) => Datum[], keys: NonNullable<VisualTable['rows']>, rows: Datum[], nameOf: (d: Datum) => string) {
  const x = cell.axes.x[0];
  const index = new Map(rows.map((d, i) => [nameOf(d), i]));
  const own = (key = source) => {
    const found = get(key).filter(d => index.has(nameOf(d)));
    check(found.length, `No row of ${key} belongs to a row of the table. Give it the same ${keys.map(k => k.by).join(' and ')} values.`);
    return found;
  };
  const allRows = cell.marks.flatMap(m => own(m.source));
  check(allRows.length <= 16000, 'Use fewer marks or summarize the rows.');
  const { band, names, amount, slot } = alongX(x, allRows);
  const { prepared, bars } = prepare(cell.marks, x, own, slot, d => index.get(nameOf(d))!);
  const ranges = (cell.annotations ?? []).flatMap(item => {
    // A level for some rows carries their columns; one without them is every row's.
    const data = get(item.source ?? source).map(d => {
      const named = keys.filter(k => Object.hasOwn(d.row, k.by));
      const of = rows.flatMap((row, i) => (named.every(k => category(d, k.by) === category(row, k.by)) ? [i] : []));
      return { d, of: new Set(of) };
    });
    check(rows.every((_, i) => data.filter(r => r.of.has(i)).length <= 8), 'Use at most eight rows per annotation.');
    return data.filter(r => r.of.size).map(({ d, of }) => ({ ...range(item, d, slot), of }));
  });
  const xScale = band ? null : xScaleOf(x, [...allRows.map(d => amount(d, x.column)), ...ranges.flatMap(r => (r.item.axis === 'x' ? r.values : []))]);
  return { x, band, names, xScale, axis: cell.axes.y[0], prepared, bars, ranges };
}

/** One row's sparkline in its box: no axes or grid, and each value a part to point at. `said` names the row. */
function sparkline(out: Drawing, chart: ReturnType<typeof spark>, row: number, said: string, left: number, top: number, w: number, h: number) {
  const { x, band, names, xScale, axis, prepared, bars } = chart;
  const own = prepared.map(m => m.points.filter(p => p.panel === row));
  const rules = chart.ranges.filter(r => r.of.has(row));
  const baseline = prepared.some(m => m.mark.type === 'bar' || m.mark.type === 'area');
  const samples = [...own.flat().flatMap(p => [p.y, p.from ?? p.y, ...(p.whisker ?? [])]), ...rules.flatMap(r => (r.item.axis === 'y' ? r.values : []))];
  const scaled = scale(samples, axis, baseline);
  // A series that never moves runs along the middle.
  const flat = !baseline && Math.min(...samples) === Math.max(...samples);
  const pad = 3;
  const up = (v: number) => top + h - pad - (h - pad * 2) * (flat ? 0.5 : scaled.pos(v));
  // Bars stand in slots; a line alone runs from one edge to the other.
  const banded = prepared.some(m => m.mark.type === 'bar');
  const span = banded ? w / names.length : (w - pad * 2) / Math.max(1, names.length - 1);
  const along = (n: number) => {
    if (xScale) return left + pad + (w - pad * 2) * xScale.pos(n);
    if (banded) return left + span * (n + 0.5);
    return names.length > 1 ? left + pad + span * n : left + w / 2;
  };
  for (const { item, d, columns, values } of rules) {
    const upright = item.axis === 'x';
    const [a, b] = values.map(v => (upright ? along(v) : up(v)));
    const at = columns.map(column => formatted(value(d, column), upright ? x.format : axis.format)).join('–');
    const attr = location(d, columns[0]!) + attribute('aria-label', `${said}, ${item.labels ? notes(d, item.labels) : columns[0]}: ${at}`);
    if (b === undefined) out.push(line(upright ? a! : left, upright ? top : a!, upright ? a! : left + w, upright ? top + h : a!, MUTED, attr + ' stroke-dasharray="3 2"'));
    else {
      const lo = Math.min(a!, b),
        size = Math.abs(a! - b);
      out.push(rect(upright ? lo : left, upright ? top : lo, upright ? size : w, upright ? h : size, MUTED, attr + ' opacity="0.12"'));
    }
  }
  // Values stand over every line, so that a line never takes the pointer from the value under it.
  const dots: string[] = [];
  const roomy = names.length * 9 <= w;
  for (const [m, { mark, start, colors, styles }] of prepared.entries()) {
    let prev: Point | undefined;
    for (const [i, p] of own[m]!.entries()) {
      const { d, group, key } = p;
      const fill = color(d, key, mark.tone, colors[group]!);
      const attr = location(d, key) + attribute('aria-label', `${said}, ${markWords(x, axis, band, mark, d, p)}`);
      let a = along(p.slot);
      const b = up(p.y);
      const base = up(p.from ?? scaled.base);
      if (mark.type === 'bar') {
        const bar = (span * 0.77) / Math.max(1, bars);
        a += bar * (start + (mark.group ? group : 0) + 0.5 - bars / 2);
        const style = mark.hatch ? styles.indexOf(category(d, mark.hatch.by)) : 0;
        out.push(rect(a - bar / 2, Math.min(base, b), bar, Math.abs(base - b), fill, attr + (style ? ` fill-opacity="${style === 1 ? 0.62 : 0.33}"` : '')));
      } else {
        if (prev?.group === group && mark.type !== 'point' && (!band || p.slot - prev.slot <= 1)) {
          const px = along(prev.slot),
            py = up(prev.y);
          if (mark.type === 'area')
            out.push(`<polygon points="${[px, py, a, b, a, base, px, up(prev.from ?? scaled.base)].map(num).join(' ')}" fill="${fill}" fill-opacity="0.2" pointer-events="none"/>`);
          const style = mark.dash ? styles.indexOf(category(d, mark.dash.by)) : 0;
          out.push(line(px, py, a, b, fill, ' stroke-width="1.5" stroke-linecap="round" pointer-events="none"' + (style ? ` stroke-dasharray="${style === 1 ? '4 3' : '1 3'}"` : '')));
        }
        // A dot shows where there is room for one and at the end of a series; elsewhere the value is still there to point at.
        const shown = mark.type === 'point' || roomy || own[m]![i + 1]?.group !== group;
        // The unseen stroke is what the pointer can reach; unseen by opacity, which every reader of an SVG knows.
        dots.push(`<circle cx="${num(a)}" cy="${num(b)}" r="${mark.type === 'point' ? 2.2 : 1.8}" fill="${fill}"${shown ? '' : ' fill-opacity="0"'} stroke="${fill}" stroke-opacity="0" stroke-width="10"${attr}/>`);
      }
      if (p.whisker) {
        const [lo, hi] = p.whisker.map(up);
        out.push(line(a, lo!, a, hi!, INK, ' pointer-events="none"'));
      }
      prev = p;
    }
  }
  out.push(...dots);
}

/** A stat cell: its number, then its small print and changes under it, all ending at `right`. */
function statCell(out: Drawing, cell: VisualStatCell, d: Datum, right: number, y: number, room: number) {
  if (value(d, cell.column) !== null) {
    const words = fit(formatted(number(d, cell.column), cell.format), room, 17);
    out.push(label(right, y, words, 'end', 17, color(d, cell.column, cell.tone), location(d, cell.column) + ' font-weight="600"'));
  }
  let under = y;
  if (cell.labels) out.push(label(right, (under += SMALL_LINE), fit(notes(d, cell.labels), room, 11), 'end', 11, MUTED));
  for (const delta of cell.deltas ?? []) {
    under += SMALL_LINE;
    if (value(d, delta.column) === null) continue;
    const words = fit(`${change(d, delta)} ${notes(d, delta.labels)}`.trim(), room, 11);
    out.push(label(right, under, words, 'end', 11, color(d, delta.column, delta.tone ?? {}), location(d, delta.column)));
  }
}

function table(def: VisualTable, get: (key?: string) => Datum[]) {
  const data = get();
  const keys = def.rows ?? [];
  const facet = def.columns?.[0];
  const cols = groupKeys(data, facet);
  check(cols.length <= 12 && def.cells.length * cols.length <= 24, 'A table has room for 12 categories and 24 cells across.');
  const order = keys.map(k => groupKeys(data, k));
  const nameOf = (d: Datum) => JSON.stringify(keys.map(k => category(d, k.by)));
  const firsts = new Map<string, Datum>();
  for (const d of data) if (!firsts.has(nameOf(d))) firsts.set(nameOf(d), d);
  check(firsts.size <= 50, 'A table shows at most 50 rows.');
  const rows = [...firsts.values()].sort((a, b) => {
    for (const [i, k] of keys.entries()) {
      const diff = order[i]!.indexOf(category(a, k.by)) - order[i]!.indexOf(category(b, k.by));
      if (diff) return diff;
    }
    return 0;
  });
  // The one row a source has for each position of the table.
  const read = new Map<string, Map<string, Datum>>();
  const at = (source = def.source) => {
    let found = read.get(source);
    if (found) return found;
    found = new Map();
    for (const d of get(source)) {
      const position = JSON.stringify([nameOf(d), facet ? category(d, facet.by) : '']);
      check(!found.has(position), 'Give one row for each table position.');
      found.set(position, d);
    }
    check(
      get(source).some(d => firsts.has(nameOf(d))),
      `No row of ${source} belongs to a row of the table. Give it the same ${keys.map(k => k.by).join(' and ')} values.`,
    );
    read.set(source, found);
    return found;
  };
  const sparks = def.cells.map(cell => (cell.kind === 'chart' ? spark(cell, cell.source ?? def.source, get, keys, rows, nameOf) : null));
  const out = new Drawing();
  // A column header names a chart cell of one series. Two or more get a legend, and a name keeps its colour across cells.
  const legend = legendIn(out);
  const shared = new Map<string, string>();
  for (const chart of sparks) {
    if (!chart || chart.prepared.reduce((n, m) => n + m.names.length, 0) < 2) continue;
    for (const mark of chart.prepared)
      mark.colors = mark.names.map(name => {
        let fill = shared.get(name);
        if (!fill) {
          fill = SERIES[shared.size % SERIES.length]!;
          shared.set(name, fill);
          legend.add(name, fill);
        }
        return fill;
      });
  }
  const above = out.size ? legend.y + 16 : 0;
  const weights = def.cells.map(cell => (cell.kind === 'chart' ? 2 : 1));
  const across = weights.reduce((a, b) => a + b, 0);
  const slot = (width - 48) / (keys.length + across * cols.length);
  /** Where cell `k` of column group `j` ends. */
  const end = (j: number, k: number) => 24 + slot * (keys.length + j * across + weights.slice(0, k + 1).reduce((a, b) => a + b, 0)) - 3;
  const charted = sparks.some(Boolean);
  const small = def.cells.reduce((most, cell) => (cell.kind === 'stat' ? Math.max(most, (cell.labels ? 1 : 0) + (cell.deltas?.length ?? 0)) : most), 0);
  const rowHeight = Math.max(charted ? CHART_ROW : ROW, ROW + small * SMALL_LINE);
  // The words of a row of sparklines stand at its middle; those of any other row at its top.
  const baseline = charted && !small ? 23 : 19;
  const top = above + (facet ? 52 : 28);
  out.push(line(24, top, 736, top, INK));
  keys.forEach((k, i) => out.push(label(24 + slot * i, top - 8, fit(k.title ?? k.by, slot - 6))));
  cols.forEach((col, j) => {
    const x = 24 + slot * (keys.length + j * across);
    if (facet) out.push(label(x + (slot * across) / 2, above + 19, fit(col, slot * across), 'middle', 13, MUTED));
    def.cells.forEach((cell, k) => {
      const name = cell.title ?? (cell.kind === 'chart' ? cell.marks.map(m => m.title ?? [m.y].flat().join('–')).join(', ') : cell.column);
      out.push(label(end(j, k), top - 8, fit(name, slot * weights[k]! - 6), 'end', 13, INK, j === 0 && cell.title ? textId('cell-' + k) : ''));
    });
  });
  rows.forEach((first, i) => {
    const rowTop = top + i * rowHeight;
    const y = rowTop + baseline;
    const named = keys.map(k => category(first, k.by));
    keys.forEach((k, j) => out.push(label(24 + slot * j, y, fit(named[j]!, slot - 6), 'start', 13, INK, location(first, k.by))));
    cols.forEach((col, j) => {
      const position = JSON.stringify([nameOf(first), col]);
      def.cells.forEach((cell, k) => {
        if (cell.kind === 'chart') {
          const w = Math.min(SPARK_WIDTH, slot * weights[k]! - 13);
          return sparkline(out, sparks[k]!, i, named.join(', '), end(j, k) - w, rowTop + 4, w, rowHeight - 8);
        }
        const d = at(cell.source).get(position);
        if (!d) return;
        if (cell.kind === 'stat') return statCell(out, cell, d, end(j, k), y, slot - 6);
        out.push(label(end(j, k), y, fit(formatted(value(d, cell.column), cell.format), slot - 6), 'end', 13, color(d, cell.column, cell.tone), location(d, cell.column)));
      });
    });
    out.push(line(24, rowTop + rowHeight, 736, rowTop + rowHeight, RULE));
  });
  return { body: out.toString(), height: top + rows.length * rowHeight };
}

/** The words at a mark: where they would stand, and how they are drawn that far from there. */
interface Caption {
  label: ValueLabel;
  draw: (dx: number, dy: number) => string;
}

/** The words of a panel's marks, drawn over all of its marks once each has its place. */
function overMarks(captions: Caption[], bars: Box[], whiskers: Box[], vertices: { x: number; y: number }[], frame: Box): string[] {
  const from = captions.map(caption => caption.label);
  const boxes = clearOfShortBars(from, [...bars, ...whiskers], frame);
  const grounds = onBars(
    from.map((label, i) => ({ ...label, box: boxes[i]! })),
    bars,
    vertices,
  );
  return captions.map(({ label, draw }, i) => {
    const { left, right, top, bottom } = boxes[i]!;
    const ground = grounds[i] ? rect(left, top + 1, right - left, bottom - top, '#fff', ' rx="3" pointer-events="none"') : '';
    return ground + draw(left - label.box.left, top - label.box.top);
  });
}

function chart(def: VisualChart, get: (key?: string) => Datum[]) {
  const x = def.axes.x[0];
  const ys = def.axes.y ?? [{}];
  const horizontal = !!def.orient;
  const facet = def.columns?.[0];
  const panels = groupKeys(get(), facet);
  check(panels.length <= 24, 'Use at most 24 panels.');
  const wrap = Math.min(panels.length, def.wrap ?? 2);
  const tile = def.marks[0]?.type === 'tile';
  const tileKeys = tile ? ordered(get(def.marks[0]!.source).map(d => category(d, String(def.marks[0]!.y)))) : [];
  const allRows = def.marks.flatMap(m => get(m.source));
  check(allRows.length <= 16000, 'Use fewer marks or summarize the rows.');
  const { band, names, amount, slot } = alongX(x, allRows);
  const categoryRow = new Map(allRows.map(d => [category(d, x.column), d]));
  if (tile) check(names.length <= 60 && tileKeys.length <= 40, 'A tile grid fits 60 columns by 40 rows.');
  const panelWidth = width / wrap;
  const inset = horizontal || tile ? 130 : 68;
  const w = panelWidth - inset - (ys.length > 1 ? 65 : 26);
  check(w >= 25, 'Use fewer panels across.');
  const yKeys = new Map(tileKeys.map((s, i) => [s, i]));
  const panelHeight = tile ? Math.max(240, tileKeys.length * 24) : horizontal ? Math.max(230, names.length * 29) : 240;
  const out = new Drawing();
  const legend = legendIn(out);
  const { prepared, bars } = prepare(def.marks, x, get, slot, d => {
    const panel = facet ? panels.indexOf(category(d, facet.by)) : 0;
    check(panel >= 0, 'The source needs a matching panel.');
    return panel;
  });
  prepared.forEach(({ mark, names, colors }, index) => {
    if (mark.group ?? mark.stack) names.forEach((name, i) => legend.add(name, colors[i]!));
    else if (mark.title) legend.add(mark.title, colors[0]!, `mark-${index}`);
  });
  const ranges = (def.annotations ?? []).flatMap(item => {
    const data = get(item.source);
    check(data.length <= 8, 'Use at most eight rows per annotation.');
    return data.map(d => range(item, d, slot));
  });
  const xScale = band
    ? null
    : xScaleOf(
        x,
        [...allRows.map(d => amount(d, x.column)), ...ranges.flatMap(r => (r.item.axis === 'x' ? r.values : []))],
        x.type === 'time' ? undefined : Math.min(6, Math.max(1, Math.floor(w / 70))),
      );
  const offset = (out.size ? legend.y + 16 : 0) + (facet ? 30 : 0) + (ys.some(a => a.title) ? 22 : 0) + (x.side ? 32 : 0) + 15;
  const rowHeight = panelHeight + 84;
  const height = offset + Math.ceil(panels.length / wrap) * rowHeight - 20;
  check(height <= 7200, 'Use fewer rows or panels.');
  const shown = names.map(name => formatted(name, x.format));
  const across = w / names.length;
  const besides = wrap > 1 ? panelWidth : Infinity;
  // Dates and numbers say what is between two of them, so an axis of those may skip some; names have to be there.
  const named =
    band && !horizontal && !x.side && names.length > 2 && !shown.every(words => /\p{Nd}/u.test(words))
      ? layNames(shown, {
          step: across,
          next: besides - (names.length - 1) * across,
          before: inset + across / 2,
          spare: panelHeight - Math.max((panelHeight * 2) / 3, tileKeys.length * 24),
          width: nameWidth,
        })
      : null;
  for (const [panel, name] of panels.entries()) {
    const left = (panel % wrap) * panelWidth + inset;
    const top = offset + Math.floor(panel / wrap) * rowHeight;
    const right = left + w;
    const bottom = top + panelHeight - (named?.height ?? 0);
    const h = bottom - top;
    const scales: Scale[] = [];
    for (const [i, axis] of ys.entries()) {
      const selected = prepared.filter(m => m.axis === i);
      const samples = selected.flatMap(m => m.points.filter(p => !axis.free || p.panel === panel).flatMap(p => [p.y, p.from ?? p.y, ...(p.whisker ?? [])]));
      if (!i) samples.push(...ranges.flatMap(r => (r.item.axis === 'y' ? r.values : [])));
      const across = ys[1 - i];
      const quartered = across && (across.type === 'log' || (across.min !== undefined && across.max !== undefined));
      scales.push(
        scale(
          samples,
          axis,
          selected.some(m => m.mark.type === 'bar' || m.mark.type === 'area'),
          tile ? undefined : 6,
          i ? scales[0]!.steps : quartered ? 4 : undefined,
        ),
      );
    }
    const span = (horizontal ? h : w) / names.length;
    const along = (n: number) => (horizontal ? top : left) + (xScale ? w * xScale.pos(n) : span * (n + 0.5));
    const up = (n: number, i = 0) => (horizontal ? left + w * scales[i]!.pos(n) : bottom - h * scales[i]!.pos(n));
    // The backdrop: not picked by a click on a grid line or a tick, and still found by a comment made on it before.
    out.push(`<g data-anchor="panel-${panel}" data-backdrop="">`);
    if (facet) out.push(label(left, top - 22 - (ys.some(a => a.title) ? 20 : 0) - (x.side ? 30 : 0), fit(name, w), 'start', 13, INK, attribute('data-anchor', `panel-${panel}-name`)));
    const tickCount = Math.max(1, Math.floor((horizontal ? h : w) / (horizontal ? 22 : 70)));
    const cellOf = (name: string) => {
      const entry = categoryRow.get(name);
      return entry ? location(entry, x.column) : '';
    };
    const toNext = (panel + 1) % wrap && panel + 1 < panels.length ? besides : Infinity;
    if (named)
      names.forEach((name, i) => {
        const lines = named.lines?.[i];
        out.push(lines ? nameUnder(along(i), bottom + 21, lines, cellOf(name)) : nameSlanted(along(i) + 4, bottom + 14, shown[i]!, cellOf(name)));
      });
    else if (band || x.type === 'time') {
      const step = Math.ceil(names.length / tickCount);
      const room = horizontal ? 114 : Math.max(40, span * step - 6);
      const listed = names.flatMap((name, i) => (i % step ? [] : [{ name, at: along(band ? i : instant(name)), words: fit(shown[i]!, room, 12) }]));
      for (const { name, at, words } of band || horizontal || x.side ? listed : clearOfNext(listed, toNext, nameWidth))
        out.push(
          horizontal
            ? label(left - 8, at + 4, words, 'end', 12, MUTED, cellOf(name))
            : label(at, x.side ? top - 9 : bottom + 21, words, 'middle', 12, MUTED, cellOf(name)),
        );
    } else {
      const ticks = xScale!.ticks.map(tick => ({ at: along(tick), words: formatted(tick, x.format) }));
      for (const { at, words } of clearOfNext(ticks, x.side ? Infinity : toNext, nameWidth)) out.push(label(at, x.side ? top - 9 : bottom + 21, words, 'middle', 12, MUTED));
    }
    if (x.title) out.push(label((right + left) / 2, top + panelHeight + 44, x.title, 'middle', 13, INK, !panel ? textId('x-title') : ''));
    ys.forEach((axis, i) => {
      if (axis.title)
        out.push(
          label(i ? right : left, top - 13 - (x.side ? 22 : 0), axis.title, i ? 'end' : 'start', 13, MUTED, !panel ? textId(i ? 'y2-title' : 'y-title') : ''),
        );
      if (tile) {
        tileKeys.forEach((key, j) => out.push(label(left - 7, top + (h * (j + 0.5)) / tileKeys.length + 4, fit(key, 116, 12), 'end', 12, MUTED)));
        return;
      }
      const ticks = scales[i]!.ticks.map(tick => ({ at: up(tick, i), words: formatted(tick, axis.format) }));
      const said = new Set(horizontal ? clearOfNext(ticks, toNext, nameWidth) : ticks);
      for (const tick of ticks) {
        const { at, words } = tick;
        if (!i) out.push(horizontal ? line(at, top, at, bottom, RULE) : line(left, at, right, at, RULE));
        if (said.has(tick)) out.push(horizontal ? label(at, bottom + 21, words, 'middle', 12, MUTED) : label(i ? right + 7 : left - 7, at + 4, words, i ? 'start' : 'end', 12, MUTED));
      }
    });
    const captions: Caption[] = [];
    const drawnBars: Box[] = [];
    const whiskers: Box[] = [];
    const vertices: { x: number; y: number }[] = [];
    for (const { item, d, columns, values } of ranges) {
      const vertical = (item.axis === 'x') !== horizontal;
      const [a, b] = values.map(v => (item.axis === 'x' ? along(v) : up(v)));
      const attr = location(d, columns[0]!);
      const at = columns.map(column => formatted(value(d, column), item.axis === 'x' ? x.format : ys[0]?.format)).join('–');
      const said = attribute('aria-label', `${item.labels ? notes(d, item.labels) : columns[0]}: ${at}`);
      if (b === undefined)
        out.push(line(vertical ? a! : left, vertical ? top : a!, vertical ? a! : right, vertical ? bottom : a!, MUTED, attr + said + ' stroke-dasharray="5 3"'));
      else {
        const lo = Math.min(a!, b),
          size = Math.abs(a! - b);
        out.push(rect(vertical ? lo : left, vertical ? top : lo, vertical ? size : w, vertical ? h : size, MUTED, attr + said + ' opacity="0.12"'));
      }
      if (item.labels) {
        const words = notes(d, item.labels);
        const [at, baseline] = vertical ? [a! + 5, top + 15] : [right, a! - 6];
        out.push(label(at, baseline, words, vertical ? 'start' : 'end', 12, MUTED, attr));
        const wide = nameWidth(words) + 1;
        captions.push({ label: { box: { left: vertical ? at - 1 : at - wide, right: vertical ? at + wide : at + 1, top: baseline - 12, bottom: baseline } }, draw: () => '' });
      }
    }
    for (const { mark, points, col, axis, start, radius, colors, styles } of prepared) {
      const bar = (span * 0.77) / Math.max(1, bars);
      let prev: Point | undefined;
      for (const p of points) {
        if (p.panel !== panel) continue;
        const { d, group, y, key } = p;
        const r = mark.size ? 13 * Math.sqrt(number(d, mark.size) / radius) : mark.type === 'point' ? 4 : 2.7;
        const fill = color(d, key, mark.tone, colors[group]!);
        const attr = location(d, key) + attribute('aria-label', markWords(x, ys[axis], band, mark, d, p));
        let a = along(p.slot);
        let b = up(y, axis);
        const base = up(p.from ?? scales[axis]!.base, axis);
        if (mark.type === 'tile') {
          const size = h / tileKeys.length;
          b = top + (yKeys.get(category(d, col))! + 0.5) * size;
          const shade = scales[axis]!.pos(y);
          out.push(rect(a - span / 2 + 1, b - size / 2 + 1, Math.max(1, span - 2), size - 2, fill, attr + ` opacity="${num(0.11 + shade * 0.88)}"`));
        } else if (mark.type === 'bar') {
          a += bar * (start + (mark.group ? group : 0) + 0.5 - bars / 2);
          const edge = Math.min(base, b);
          const length = Math.abs(base - b);
          const style = mark.hatch ? styles.indexOf(category(d, mark.hatch.by)) : 0;
          const x0 = horizontal ? edge : a - bar / 2,
            y0 = horizontal ? a - bar / 2 : edge;
          const rw = horizontal ? length : bar,
            rh = horizontal ? bar : length;
          drawnBars.push({ left: x0, right: x0 + rw, top: y0, bottom: y0 + rh });
          out.push(rect(x0, y0, rw, rh, fill, attr + (style ? ` fill-opacity="${style === 1 ? 0.62 : 0.33}" stroke="${fill}"` : '')));
          if (style && length > 1) {
            for (let dx = 0; dx < rw + rh; dx += 8) {
              const x1 = Math.max(0, dx - rh),
                x2 = Math.min(rw, dx);
              const point = (u: number) => (style === 1 ? x0 + u : x0 + rw - u);
              out.push(line(point(x1), y0 + dx - x1, point(x2), y0 + dx - x2, fill, ' pointer-events="none"'));
            }
          }
        } else {
          if (prev?.group === group && mark.type !== 'point' && (!band || p.slot - prev.slot <= 1)) {
            const px = along(prev.slot),
              py = up(prev.y, axis);
            if (mark.type === 'area') {
              const startY = up(prev.from ?? scales[axis]!.base, axis);
              out.push(`<polygon points="${[px, py, a, b, a, base, px, startY].map(num).join(' ')}" fill="${fill}" fill-opacity="0.28"${attr}/>`);
            }
            const style = mark.dash ? styles.indexOf(category(d, mark.dash.by)) : 0;
            out.push(line(px, py, a, b, fill, attr + ' stroke-width="2"' + (style ? ` stroke-dasharray="${style === 1 ? '6 3' : '2 3'}"` : '')));
          }
          const vertex = { x: horizontal ? b : a, y: horizontal ? a : b };
          vertices.push(vertex);
          out.push(`<circle cx="${num(vertex.x)}" cy="${num(vertex.y)}" r="${num(r)}" fill="${fill}"${attr}/>`);
        }
        if (p.whisker) {
          const [lo, hi] = p.whisker.map(v => up(v, axis)).sort((a, b) => a - b);
          whiskers.push(horizontal ? { left: lo!, right: hi!, top: a, bottom: a } : { left: a, right: a, top: lo!, bottom: hi! });
          out.push(line(horizontal ? lo! : a, horizontal ? a : lo!, horizontal ? hi! : a, horizontal ? a : hi!, INK, attr));
        }
        prev = p;
        if (!mark.labels?.length) continue;
        // Past the end of its whisker, which would otherwise be drawn through it.
        const ends = p.whisker ? [b, ...p.whisker.map(v => up(v, axis))] : [b];
        const end = horizontal ? Math.max(...ends) : Math.min(...ends);
        const gap = Math.max(horizontal ? 6 : 8, r + 4);
        const said = mark.labels.map((l, i) => {
          const c = l.kind === 'text' ? key : l.column;
          return {
            words: notes(d, [l], c === key ? ys[axis]?.format : undefined),
            x: horizontal ? end + gap : a,
            y: horizontal ? a + 4 + 14 * i : mark.type === 'tile' ? b + 4 : end - gap - 14 * i,
            ink: l.kind === 'column' ? color(d, c, l.tone) : INK,
            attrs: location(d, c),
          };
        });
        const wide = Math.max(...said.map(item => nameWidth(item.words)));
        const baselines = said.map(item => item.y);
        captions.push({
          label: {
            box: {
              left: (horizontal ? end + gap : a - wide / 2) - 1,
              right: (horizontal ? end + gap + wide : a + wide / 2) + 1,
              top: Math.min(...baselines) - 12,
              bottom: Math.max(...baselines),
            },
            bar: mark.type === 'bar' && !mark.stack && !p.whisker ? { end, base, gap, lying: horizontal } : undefined,
            onLine: mark.type === 'line' || mark.type === 'area' || mark.type === 'point',
          },
          draw: (dx, dy) => said.map(item => label(item.x + dx, item.y + dy, item.words, horizontal ? 'start' : 'middle', 12, item.ink, item.attrs)).join(''),
        });
      }
    }
    out.push(...overMarks(captions, drawnBars, whiskers, vertices, { left, right, top, bottom }));
    out.push('</g>');
  }
  return { body: out.toString(), height };
}

export function renderDefinition(def: VisualDefinition, sources: VisualSources): RenderedVisual {
  const data = new Map(Object.entries(sources).map(([source, s]) => [source, s.data.map((row, index) => ({ row, index, source }))]));
  const get = (source = def.source) => {
    const rows = data.get(source);
    check(rows, `Missing source ${source}.`);
    return rows;
  };
  const part = def.kind === 'stat' ? stat(def, get()[0]!) : def.kind === 'table' ? table(def, get) : chart(def, get);
  const caption = def.title ?? (def.kind === 'chart' ? def.marks.map(m => m.title ?? String(m.y)).join(', ') : 'Table');
  const y = def.title ? 46 : 16;
  const height = Math.ceil(part.height + y + (def.note ? 44 : 20));
  const head = def.title ? label(24, 29, def.title, 'start', 19, INK, textId('title') + ' font-weight="600"') : '';
  const foot = def.note ? label(24, height - 15, def.note, 'start', 12, MUTED, textId('note')) : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(caption)}" font-family="sans-serif"><rect width="${width}" height="${height}" fill="#fff"/>${head}<g transform="translate(0 ${y})">${part.body}</g>${foot}</svg>`;
  check(svg.length <= 4_000_000, 'The chart has too many marks or labels. Summarize the rows.');
  return { svg, width, height, title: caption };
}
