import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sansWidth } from '../src/text-width.ts';
import { clearOfNext, clearOfShortBars, layNames, onBars, type Box, type NameRoom, type ValueLabel } from '../src/visual-labels.ts';

const width = (words: string) => words.length * 6;
const room = (step: number, more: Partial<NameRoom> = {}): NameRoom => ({ step, before: 120, spare: 100, width, ...more });
const REGIONS = ['North America', 'South America', 'Western Europe'];
const SECTORS = ['Internationalization', 'Telecommunications', 'Pharmaceuticals'];

describe('the names under the slots of a chart', () => {
  it('stay on one line while they keep apart', () => {
    assert.deepEqual(layNames(['Jan', 'Feb', 'Mar'], room(26)), { lines: [['Jan'], ['Feb'], ['Mar']], height: 0 });
    assert.deepEqual(layNames(['North America', 'A', 'B'], room(60)), { lines: [['North America'], ['A'], ['B']], height: 0 }, 'a long name may reach over its slot where its neighbours are short');
  });

  it('break between words where one line is too long', () => {
    assert.deepEqual(layNames(REGIONS, room(80)), { lines: [['North', 'America'], ['South', 'America'], ['Western', 'Europe']], height: 15 });
    assert.deepEqual(layNames(['Rest of the world', 'East and west', 'Up north'], room(62)), { lines: [['Rest of', 'the world'], ['East and', 'west'], ['Up north']], height: 15 });
  });

  it('are slanted where a word is wider than its slot', () => {
    assert.deepEqual(layNames(SECTORS, room(60)), { height: 85 });
    assert.deepEqual(layNames(['one two three four', 'five six seven eight', 'nine ten eleven twelve'], room(38)), { height: 94 }, 'four lines are too many');
    assert.deepEqual(layNames(['搜索引擎广告投放情况', '老用户口碑推荐情况说明', '线下行业活动'], room(60)), { height: 47 }, 'without spaces there is nowhere to break');
  });

  it('give up where a slot is narrower than a line is high, or the plot would lose too much height', () => {
    assert.equal(layNames(REGIONS, room(12)), null);
    assert.equal(layNames(SECTORS, room(16)), null);
    assert.notEqual(layNames(SECTORS, room(17)), null);
    assert.equal(layNames(SECTORS, room(60, { spare: 84 })), null);
    assert.notEqual(layNames(SECTORS, room(60, { spare: 85 })), null);
    assert.equal(layNames(SECTORS, room(60, { before: 90 })), null, 'the first name would run off the left edge');
    assert.notEqual(layNames(SECTORS, room(60, { before: 91 })), null);
  });

  it('keep clear of the first name of the chart to the right', () => {
    assert.deepEqual(layNames(['Jan', 'Feb', 'Mar'], room(26, { next: 25 })), { height: 13 });
    assert.deepEqual(layNames(['Jan', 'Feb', 'Mar'], room(26, { next: 26 })), { lines: [['Jan'], ['Feb'], ['Mar']], height: 0 });
  });

  it('leave out the last tick that would run into the next chart', () => {
    const ticks = [{ at: 40, words: '0' }, { at: 90, words: '5,000' }, { at: 140, words: '10,000' }];
    assert.deepEqual(clearOfNext(ticks, 125, width), ticks);
    assert.deepEqual(clearOfNext(ticks, 124, width), ticks.slice(0, 2));
    assert.deepEqual(clearOfNext(ticks.slice(0, 1), 1, width), ticks.slice(0, 1));
    assert.deepEqual(clearOfNext([], 1, width), []);
  });
});

describe('how wide a line of sans-serif is', () => {
  it('counts letters by their shape, close to what a browser measures', () => {
    // canvas measureText of Chrome on macOS, `sans-serif` at 1000 px, in ems.
    const measured: Record<string, number> = {
      Internationalization: 8.395,
      'North America': 6.391,
      illicit: 1.889,
      'WWW mmm': 5.608,
      'Q3 2026': 3.836,
      'SOUTHEAST ASIA': 8.668,
      'Продажи по регионам': 10.461,
      'Málaga, España': 7.227,
      '+1,234.56': 4.477,
      搜索引擎: 4,
    };
    for (const [words, ems] of Object.entries(measured)) {
      const about = sansWidth(words);
      assert.ok(Math.abs(about / ems - 1) < 0.04, `${words}: ${about} for ${ems}`);
    }
  });
});

const box = (x: number, baseline: number, across = 14): Box => ({ left: x - across / 2, right: x + across / 2, top: baseline - 12, bottom: baseline });
const frame: Box = { left: 0, right: 200, top: 0, bottom: 200 };

describe('value labels on bars and lines', () => {
  /** A bar 20 wide about `x`, down from 100 to `end`, with its label 8 above the end. */
  const down = (x: number, end: number): { mark: Box; label: ValueLabel } => ({
    mark: { left: x - 10, right: x + 10, top: Math.min(100, end), bottom: Math.max(100, end) },
    label: { box: box(x, end - 8), bar: { end, base: 100, gap: 8, lying: false } },
  });
  const settle = (parts: { mark: Box; label: ValueLabel }[], marks: Box[] = [], inside = frame) =>
    clearOfShortBars(parts.map(part => part.label), [...parts.map(part => part.mark), ...marks], inside);

  it('a short bar that goes down gives its label to the side past its end', () => {
    assert.deepEqual(settle([down(50, 115)]), [{ ...box(50, 0), top: 123, bottom: 135 }]);
  });

  it('else to the other side of its base, else the label stays', () => {
    const under: Box = { left: 0, right: 200, top: 130, bottom: 140 };
    assert.deepEqual(settle([down(50, 115)], [under]), [{ ...box(50, 0), top: 80, bottom: 92 }]);
    assert.deepEqual(settle([down(50, 115)], [], { ...frame, bottom: 134 }), [{ ...box(50, 0), top: 80, bottom: 92 }]);
    const over: Box = { left: 0, right: 200, top: 85, bottom: 88 };
    assert.deepEqual(settle([down(50, 115)], [under, over]), [down(50, 115).label.box]);
  });

  it('bars that go up, hardly show or hold their whole label keep it', () => {
    for (const end of [40, 90, 100, 108, 124, 160]) assert.deepEqual(settle([down(50, end)]), [down(50, end).label.box], String(end));
    for (const end of [109, 123]) assert.notDeepEqual(settle([down(50, end)]), [down(50, end).label.box], String(end));
  });

  it('a label that moved is in the way of the next one', () => {
    const [first, second] = [down(50, 115), down(60, 115)];
    const [a, b] = settle([first, second]);
    assert.equal(a!.top, 123);
    assert.equal(b!.top, 80);
  });

  it('a lying bar that goes left gives its label to its left, else to the right of its base', () => {
    const label: ValueLabel = { box: { left: 91, right: 107, top: 44, bottom: 56 }, bar: { end: 85, base: 100, gap: 6, lying: true } };
    const mark: Box = { left: 85, right: 100, top: 40, bottom: 60 };
    assert.deepEqual(clearOfShortBars([label], [mark], frame), [{ ...label.box, left: 63, right: 79 }]);
    assert.deepEqual(clearOfShortBars([label], [mark], { ...frame, left: 64 }), [{ ...label.box, left: 106, right: 122 }]);
  });

  const bars: Box[] = [{ left: 0, right: 40, top: 20, bottom: 100 }];
  const points = [{ x: 20, y: 50 }, { x: 120, y: 50 }];
  const said = (x: number, y: number): ValueLabel => ({ box: box(x, y), onLine: true });

  it('a label of a line has a ground where it lies on a bar and covers nothing', () => {
    assert.deepEqual(onBars([said(20, 44), said(120, 44)], bars, points), [true, false]);
    assert.deepEqual(onBars([said(20, 44), said(20, 55)], bars, points), [false, false], 'one lies on the other');
    assert.deepEqual(onBars([said(20, 48)], bars, points), [false], 'it would cover the point');
    assert.deepEqual(onBars([{ box: box(20, 44) }], bars, points), [false], 'the label of a bar');
    assert.deepEqual(onBars([said(20, 44)], [], points), [false]);
  });

  it('more than 500 labels stay as they are', () => {
    const many = Array.from({ length: 501 }, () => said(20, 44));
    assert.ok(onBars(many, bars, points).every(ground => !ground));
    assert.deepEqual(onBars([said(20, 44), ...Array.from({ length: 499 }, (_, i) => said(500 + i * 20, 44))], bars, points)[0], true);
    const short = down(50, 115);
    const rest = (n: number) => Array.from({ length: n }, () => ({ box: { left: 900, right: 901, top: 0, bottom: 1 } }));
    assert.deepEqual(clearOfShortBars([short.label, ...rest(500)], [short.mark], frame)[0], short.label.box);
    assert.notDeepEqual(clearOfShortBars([short.label, ...rest(499)], [short.mark], frame)[0], short.label.box);
  });
});
