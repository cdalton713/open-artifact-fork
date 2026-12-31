import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Node as PMNode } from 'prosemirror-model';
import { schema } from '../src/editor/schema.ts';
import { LEFT_GUTTER, SIDE_GUTTER, TABLE_LEAD, type Tightness, cellFit, columnWidths, fitStyle, fitTable, foldsShort, longestLine, longestWord, measureColumns, scaleColumns, snapWidth, tableLead, tableLimit, tableRoom, tableShift, plainTable, tightenUntil, tightenings, wideWords, widthAtEdge } from '../src/tables/fit.ts';
import { resizeColumn } from '../src/tables/full-resize.ts';

const cell = (text: string, attrs: Record<string, unknown> = {}) => schema.nodes.cell!.create(attrs, schema.nodes.paragraph!.create(null, text ? schema.text(text) : null));
const row = (...cells: ReturnType<typeof cell>[]) => schema.nodes.tableRow!.create(null, cells);

describe('a table fitting the page', () => {
  it('keeps a short cell on one line', () => {
    assert.deepEqual(cellFit(cell('Design System'), [0]), { wrap: 'words', chars: 13, min: null });
    assert.deepEqual(cellFit(cell('Slides'), [0]), { wrap: 'short', chars: 0, min: null });
    assert.deepEqual(cellFit(cell(''), [0]), { wrap: 'short', chars: 0, min: null });
  });

  it('wraps a long cell between words, or anywhere when a word is too long', () => {
    assert.deepEqual(cellFit(cell('A 1920×1080 deck: rail, overview, speaker notes'), [0]), { wrap: 'words', chars: 47, min: null });
    assert.equal(cellFit(cell('see https://example.com/a/very/long/path/to/somewhere'), [0]).wrap, null);
  });

  it('measures lines and words in characters, a line at most 99', () => {
    const lines = schema.nodes.cell!.create(null, schema.nodes.paragraph!.create(null, [schema.text('one two'), schema.nodes.hardBreak!.create(), schema.text('three')]));
    assert.equal(longestLine(lines), 7);
    assert.equal(longestWord(lines), 5);
    assert.equal(longestLine(cell('x'.repeat(300))), 99);
    assert.equal(longestLine(cell('表格默认')), 4);
  });

  it('counts a long compound by its parts, for it breaks at its hyphens', () => {
    assert.equal(longestWord(cell('Cross-functional-dependencies')), 12);
    assert.equal(cellFit(cell('A Cross-functional-dependencies list'), [0]).wrap, 'words');
    assert.equal(longestWord(cell('(state-of-the-artisanal-work).')), 10);
    // Up to 20 characters a compound is one word; a path, a number or a word without hyphens is one however long.
    assert.equal(longestWord(cell('state-of-the-art')), 16);
    assert.equal(longestWord(cell('packages/docs-editor/src')), 24);
    assert.equal(longestWord(cell('2026-12-30-2027-01-05')), 21);
    assert.equal(longestWord(cell('internationalizationally')), 24);
    // Beside Chinese the whole compound counts, as it does in Hebrew.
    assert.equal(longestWord(cell('依赖 cross-functional-dependencies')), 29);
    assert.equal(longestWord(cell('בית-ספר-לאמנויות-הבמה')), 21);
  });

  it('keeps the set widths of its columns as the least, with 48 px for each other', () => {
    assert.equal(cellFit(cell('Slides'), [200]).min, 200);
    assert.equal(cellFit(cell('A long cell over two columns', { colspan: 2 }), [120, 0]).min, 168);
    // A cell over two columns is never "short".
    assert.equal(cellFit(cell('Hi', { colspan: 2 }), [0, 0]).wrap, 'words');
  });

  it('reads each column\'s set width from the cells over it', () => {
    const table = schema.nodes.table!.create(null, [
      row(cell('wide', { colspan: 2, colwidth: [120, 0] }), cell('c')),
      row(cell('a'), cell('b', { colwidth: [90] }), cell('c', { colwidth: [60] })),
    ]);
    assert.deepEqual(columnWidths(table), [120, 90, 60]);
  });

  it('leaves a table whose columns all have set widths as it is', () => {
    const set = schema.nodes.table!.create(null, [row(cell('a', { colwidth: [100] }), cell('b', { colwidth: [200] }))]);
    const some = schema.nodes.table!.create(null, [row(cell('a', { colwidth: [100] }), cell('Some longer words here'))]);
    assert.deepEqual(fitTable(set), []);
    assert.deepEqual(
      fitTable(some).map(({ left, right, wrap, style }) => ({ left, right, wrap, style })),
      [
        { left: 0, right: 1, wrap: null, style: '--fit-min: 100px' },
        { left: 1, right: 2, wrap: 'words', style: '--fit-chars: 22' },
      ],
    );
  });

  it('draws the measures for the stylesheet', () => {
    assert.equal(fitStyle({ wrap: 'words', chars: 47, min: null }), '--fit-chars: 47');
    assert.equal(fitStyle({ wrap: 'short', chars: 0, min: 200 }), '--fit-min: 200px');
  });
});

describe('a column resized at its divider', () => {
  it('keeps the other columns still, including when the last column is resized', () => {
    const start = [123.5, 200, 90];
    assert.deepEqual(resizeColumn(start, 1, -50), [123.5, 150, 90]);
    assert.deepEqual(resizeColumn(start, 2, 75), [123.5, 200, 165]);
    assert.deepEqual(resizeColumn(start, 0, -200), [48, 200, 90]);
    assert.deepEqual(resizeColumn(start, 0, 5000), [4000, 200, 90]);
  });

  it('lets both short and long words wrap at the chosen width', () => {
    for (const text of ['Presentation', 'Various longer words '.repeat(4)]) {
      assert.deepEqual(cellFit(cell(text), [50]), { wrap: null, chars: 0, min: 50 });
    }
    assert.deepEqual(cellFit(cell('A merged cell'), [60, 84]), { wrap: null, chars: 0, min: 144 });
    assert.deepEqual(cellFit(cell('A merged cell'), [60, 0]), { wrap: 'words', chars: 13, min: 108 });
  });
});

describe('how far a table of its own may grow', () => {
  it('reaches the comments column, from the text\'s left edge', () => {
    // Text 680 px wide from x 200; the box scrolls from x 0, 1600 wide, the comments column taking its last 320.
    assert.equal(tableRoom({ left: 200, width: 680 }, { left: 0, contentWidth: 1600, paddingRight: 320 }, 'rail'), 1600 - 320 - 200);
  });

  it('keeps a gutter for the markers, or at the page\'s edge', () => {
    assert.equal(tableRoom({ left: 200, width: 680 }, { left: 0, contentWidth: 1200, paddingRight: 0 }, 'icons'), 1200 - 200 - SIDE_GUTTER.icons);
    assert.equal(tableRoom({ left: 200, width: 680 }, { left: 0, contentWidth: 1200, paddingRight: 0 }, 'none'), 1200 - 200 - SIDE_GUTTER.none);
  });

  it('fits to the available margins and keeps the right handle under the pointer across the text edge', () => {
    assert.equal(tableLimit(800, 150), 950);
    assert.equal(tableLimit(1050, 380), 1200);
    assert.equal(widthAtEdge(900, -40, 672), 820);
    assert.equal(widthAtEdge(900, -150, 672), 636);
    assert.equal(widthAtEdge(636, 150, 672), 900);
  });

  it('borrows only the room it needs in each margin and leaves scrolling tables at the text edge', () => {
    assert.equal(tableShift(420, 672, 900, 1100), 0);
    assert.equal(tableShift(910, 672, 900, 1100), 119);
    assert.equal(tableShift(910, 672, 720, 1100), 190);
    assert.equal(tableShift(910, 672, 900, 950), 50);
    assert.equal(tableShift(951, 672, 900, 950), 50);
    assert.equal(tableShift(1300, 672, 900, 1100), 0);
  });

  it('is never narrower than the text', () => {
    assert.equal(tableRoom({ left: 40, width: 680 }, { left: 0, contentWidth: 700, paddingRight: 0 }, 'none'), 680);
  });
});

describe('how far left of the text a table of its own may scroll', () => {
  it('reaches the left edge of the page\'s scrolling box, less a gutter', () => {
    // Text from x 457 in a box that scrolls from x 0 (or from x 240, beside a column of tabs).
    assert.equal(tableLead({ left: 457 }, { left: 0 }), 457 - LEFT_GUTTER);
    assert.equal(tableLead({ left: 697.6 }, { left: 240 }), Math.floor(697.6 - 240 - LEFT_GUTTER));
  });

  it('keeps at least the room for the row handles in a narrow window', () => {
    assert.equal(tableLead({ left: 52 }, { left: 0 }), TABLE_LEAD);
  });
});

describe('the widths a table keeps while the caret is in it', () => {
  it('takes each column from a cell over it alone', () => {
    assert.deepEqual(measureColumns([{ left: 0, right: 1, width: 120.4 }, { left: 1, right: 2, width: 30 }], 2), [120.4, 48]);
  });

  it('shares what a cell over several columns leaves among those not measured', () => {
    const cells = [
      { left: 0, right: 3, width: 300 },
      { left: 0, right: 1, width: 100 },
    ];
    assert.deepEqual(measureColumns(cells, 3), [100, 100, 100]);
  });

  it('measures nothing when a cell is not drawn', () => {
    assert.equal(measureColumns([{ left: 0, right: 1, width: null }], 1), null);
  });
});

describe('a table drawn in on a page too narrow for it', () => {
  it('folds short cells of several words, but no figures, dates or Chinese', () => {
    assert.ok(foldsShort('Ask legal'));
    assert.ok(foldsShort('Very low'));
    for (const text of ['Slides', 'May 4', '12 000', 'Q3 plan', '负责 人', ' Done ', '']) assert.equal(foldsShort(text), false, text);
    const table = schema.nodes.table!.create(null, [row(cell('Ask legal'), cell('May 4'), cell('A line of more words'))]);
    assert.deepEqual(fitTable(table).map(({ wrap, folds }) => [wrap, folds]), [['short', true], ['short', false], ['words', false]]);
  });

  it('is tried twice on pages below 600 px, and once on wider ones beside comment markers', () => {
    assert.deepEqual(tightenings(599, 'none'), ['narrow', 'fold']);
    assert.deepEqual(tightenings(390, 'icons'), ['narrow', 'fold']);
    assert.deepEqual(tightenings(600, 'none'), []);
    assert.deepEqual(tightenings(600, 'icons'), ['narrow']);
    assert.deepEqual(tightenings(900, 'icons'), ['narrow']);
    assert.deepEqual(tightenings(900, 'rail'), []);
  });

  it('goes no further than it takes to fit, and not at all when nothing fits it', () => {
    const steps: Tightness[] = ['narrow', 'fold'];
    const widths = { asIs: 640, narrow: 580, fold: 500 };
    const within = (room: number) => tightenUntil(steps, true, step => widths[step ?? 'asIs'] <= room);
    assert.deepEqual([640, 600, 550, 400].map(within), [null, 'narrow', 'fold', null]);
    assert.equal(tightenUntil([], true, () => assert.fail('a wide page measures nothing')), null);
  });

  it('is tried once on a table with a picture, code or a quote in a cell, and kept when that is not enough', () => {
    const steps: Tightness[] = ['narrow', 'fold'];
    const within = (room: number) => tightenUntil(steps, false, step => (step ? 580 : 640) <= room);
    assert.deepEqual([640, 600, 400].map(within), [null, 'narrow', 'narrow']);
    const { table, cell: box, codeBlock, blockquote, paragraph, list, listItem, figure } = schema.nodes;
    const holds = (inside: PMNode) => plainTable(table!.create(null, [row(cell('a'), box!.create(null, inside))]));
    assert.ok(holds(paragraph!.create(null, schema.text('Text'))));
    assert.ok(holds(list!.create(null, listItem!.create(null, paragraph!.create()))));
    assert.equal(holds(codeBlock!.create(null, schema.text('let a'))), false);
    assert.equal(holds(blockquote!.create(null, paragraph!.create())), false);
    assert.equal(holds(figure!.createAndFill()!), false);
  });
});

describe('a column too narrow for a word typed in it', () => {
  const words = (text: string, width: number) => wideWords(text, width).map(({ from, to }) => text.slice(from, to));

  it('measures the words that may not fit, by their parts where a line can end', () => {
    assert.deepEqual(words('An internationalization plan', 120), ['internationalization']);
    assert.deepEqual(words('An internationalization plan', 300), []);
    assert.deepEqual(words('cross-functional-dependencies', 130), ['functional-', 'dependencies']);
    assert.deepEqual(words('docs/internationalization?', 120), ['internationalization?']);
    assert.deepEqual(words('', 48), []);
  });

  it('leaves scripts written without spaces to the browser', () => {
    assert.deepEqual(words('国际化国际化国际化国际化 ภาษาไทยภาษาไทยภาษาไทย', 60), []);
  });
});

describe('a table resized from the right edge', () => {
  const sum = (widths: number[]) => widths.reduce((all, width) => all + width, 0);

  it('scales every column in proportion, in whole pixels, to the width asked for', () => {
    assert.deepEqual(scaleColumns([100, 200, 100], 800), [200, 400, 200]);
    const narrower = scaleColumns([150, 351, 120, 195], 560);
    assert.equal(sum(narrower), 560);
    assert.ok(narrower.every(width => Number.isInteger(width)));
    assert.ok(narrower[1]! > narrower[3]! && narrower[3]! > narrower[0]! && narrower[0]! > narrower[2]!);
  });

  it('keeps every column at 48 px or more, the others taking the rest', () => {
    const widths = scaleColumns([60, 400], 200);
    assert.deepEqual(widths, [48, 152]);
    assert.deepEqual(scaleColumns([100, 100, 100], 50), [48, 48, 48]);
  });

  it('lands on a stop within 6 px of it', () => {
    assert.equal(snapWidth(655, [660, 900]), 660);
    assert.equal(snapWidth(906, [660, 900]), 900);
    assert.equal(snapWidth(640, [660, 900]), 640);
  });
});
