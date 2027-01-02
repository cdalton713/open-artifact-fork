import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { pageBlocks, pageLinks, pageRuns, type TaggedBlock } from '../src/pdf-text.ts';
import { shortenedAlt, turnIn } from '../src/tagged-measure.ts';
import { groupLines, turnOf, type Word } from '../src/text-layer.ts';

const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });
const word = (text: string, left: number, top: number, more: Partial<Word> = {}): Word => ({ text, ...box(left, top, 30, 10), size: 10, space: true, ...more });
const page = { top: 0, bottom: 800, offset: 0 };

describe('turned text', () => {
  it('reads up a title rotated a quarter turn, and down a vertical line', () => {
    assert.equal(turnOf('Revenue', box(20, 300, 16, 9), box(20, 240, 16, 9)), 'up');
    assert.equal(turnOf('Revenue', box(500, 40, 16, 9), box(500, 100, 16, 9)), 'down');
    // Two characters are enough.
    assert.equal(turnOf('Q1', box(500, 40, 16, 12), box(500, 52, 16, 9)), 'down');
  });

  it('is not seen in level, slanted or right-to-left text', () => {
    assert.equal(turnOf('Revenue', box(10, 10, 8, 16), box(70, 10, 8, 16)), undefined);
    assert.equal(turnOf('Revenue', box(10, 100, 8, 12), box(40, 40, 8, 12)), undefined);
    assert.equal(turnOf('שלום', box(20, 300, 16, 9), box(20, 240, 16, 9)), undefined);
    assert.equal(turnOf('ab', box(20, 40, 16, 16), box(20, 48, 16, 16)), undefined);
  });

  it('joins the words of a line along its reading direction', () => {
    const up = (text: string, top: number): Word => ({ text, ...box(100, top, 12, 30), size: 10, space: true, turn: 'up' });
    const [line, ...rest] = groupLines([up('Monthly', 200), up('revenue', 167)]);
    assert.equal(rest.length, 0);
    assert.equal(line!.text, 'Monthly revenue');
    assert.deepEqual([line!.x, line!.baseline, line!.width, line!.top, line!.bottom], [106 + 2.555, 230, 63, 167, 230]);
    const [down] = groupLines([{ ...up('Total', 50), turn: 'down' }]);
    assert.deepEqual([down!.x, down!.baseline, down!.width], [106 - 2.555, 50, 30]);
  });
});

describe('the way a text node reads', () => {
  /** A node laid out a character at a time, and the range that measures it: one box a line. */
  const laidOut = (text: string, place: (index: number) => { line: number; rect: ReturnType<typeof box> }, size?: number) => {
    let from = 0;
    let to = 0;
    const lines = () => {
      const found = new Map<number, ReturnType<typeof box>>();
      for (let index = from; index < to; index++) {
        const { line, rect } = place(index);
        const had = found.get(line);
        found.set(line, had ? { left: Math.min(had.left, rect.left), top: Math.min(had.top, rect.top), right: Math.max(had.right, rect.right), bottom: Math.max(had.bottom, rect.bottom) } : rect);
      }
      return [...found.values()].map((rect) => ({ ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top }));
    };
    const range = {
      setStart: (_: unknown, at: number) => void (from = at),
      setEnd: (_: unknown, at: number) => void (to = at),
      getClientRects: lines,
      getBoundingClientRect: () => lines()[0],
    };
    return turnIn({ nodeValue: text } as Text, range as unknown as Range, size);
  };

  it('is level in a column narrow enough to be taller than wide', () => {
    // Four characters a line, eighteen lines.
    assert.equal(laidOut('abcd'.repeat(18), (index) => ({ line: index >> 2, rect: box((index % 4) * 9, (index >> 2) * 17, 9, 17) })), undefined);
    assert.equal(laidOut('abcdefghijkl', (index) => ({ line: index, rect: box(0, index * 17, 9, 17) })), undefined);
  });

  it('is told from the first of several turned lines', () => {
    const column = (index: number) => ({ line: index >> 3, rect: box(200 - (index >> 3) * 20, (index % 8) * 9, 16, 9) });
    assert.equal(laidOut('Revenue by region and month', column), 'down');
    assert.equal(laidOut('Revenue', (index) => ({ line: 0, rect: box(10, 100 - index * 9, 16, 9) })), 'up');
  });

  it('is told from a short word as well, where the size says how tall a level one would be', () => {
    // "is" turned a quarter: wider across the line than it is long.
    const turned = (index: number) => ({ line: 0, rect: box(100, 40 + index * 8, 38, 8) });
    assert.equal(laidOut('is', turned, 32), 'down');
    // The same letters level.
    assert.equal(laidOut('is', (index) => ({ line: 0, rect: box(100 + index * 8, 40, 8, 38) }), 32), undefined);
  });

  it('skips characters that take no room at the ends', () => {
    assert.equal(laidOut('\u200bTotal\u200b', (index) => ({ line: 0, rect: index === 0 || index === 6 ? box(10, index * 9, 16, 0) : box(10, index * 9, 16, 9) })), 'down');
  });
});

describe('a description too long for a PDF', () => {
  it('ends with a whole word where one ends close by', () => {
    assert.equal(shortenedAlt('  A chart\n of sales '), 'A chart of sales');
    assert.equal(shortenedAlt('a'.repeat(1000)), 'a'.repeat(1000));
    assert.equal(shortenedAlt('a'.repeat(1001)), `${'a'.repeat(999)}\u2026`);
    assert.equal(shortenedAlt(`${'a'.repeat(980)} ${'b'.repeat(40)}`), `${'a'.repeat(980)}\u2026`);
    assert.equal(shortenedAlt(`${'a'.repeat(998)}\u{1f600}b`), `${'a'.repeat(998)}\u2026`);
  });
});

describe('tagged lines', () => {
  it('are not joined across blocks, items or links', () => {
    const lines = groupLines([
      word('one', 0, 0, { block: 1 }),
      word('two', 33, 0, { block: 2 }),
      word('three', 66, 0, { block: 2, link: 1 }),
      word('four', 99, 0, { block: 2 }),
    ]);
    assert.deepEqual(
      lines.map((line) => [line.text, line.block, line.link]),
      [['one', 1, undefined], ['two', 2, undefined], ['three', 2, 1], ['four', 2, undefined]],
    );
    assert.equal(pageRuns(lines, page, 600, 0.75)[2]!.link, 1);
  });

  it('keep what a link says for its annotation', () => {
    const [link] = pageLinks([{ id: 3, title: 'Plans', href: 'https://x.test/', x: 0, y: 0, w: 40, h: 12 }], page, 600, 1);
    assert.deepEqual([link!.id, link!.title], [3, 'Plans']);
  });
});

describe('the blocks of a page', () => {
  const blocks: TaggedBlock[] = [
    { id: 1, role: 'P' },
    { id: 2, role: 'L' },
    { id: 3, role: 'Figure', alt: 'Logo', parent: { block: 2, item: 0 }, box: { x: -10, y: 780, w: 110, h: 100 } },
    { id: 4, role: 'Figure', box: { x: 0, y: 799.6, w: 50, h: 50 } },
  ];

  it('are those its runs and pictures use, with each picture clipped to the page', () => {
    assert.deepEqual(pageBlocks(blocks, [{ text: 'a', x: 0, baseline: 10, size: 10, width: 5, block: 1 }], page, 600, 1), [
      { id: 1, role: 'P' },
      { id: 2, role: 'L' },
      { id: 3, role: 'Figure', alt: 'Logo', parent: { block: 2, item: 0 }, box: { x: 0, y: 780, width: 100, height: 20 } },
    ]);
  });

  it('follow a picture onto the next page', () => {
    const next = pageBlocks(blocks, [], { top: 800, bottom: 1600, offset: 40 }, 600, 1);
    assert.deepEqual(next.map((block) => block.id), [2, 3, 4]);
    assert.deepEqual(next[1]!.box, { x: 0, y: 40, width: 100, height: 80 });
  });
});
