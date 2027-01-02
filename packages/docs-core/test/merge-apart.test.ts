import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blockText, type DocState, type Inline, isAtom, parseMarkdown, shapeProblems, subtreeIds, walk } from '../src/index.ts';
import { type ApartMerge, mergeApart, mergeTab } from '../src/merge.ts';

const docOf = (markdown: string): DocState => {
  let next = 1;
  return { rev: 4, blocks: parseMarkdown(markdown, { take: () => `b.${next++}` }) };
};

/** One side's version: each `[words, others]` puts other words in the place of the first, by the letters that differ. */
function side(base: DocState, name: string, ...changes: Array<[words: string, others: string]>): DocState {
  const doc = structuredClone(base);
  let next = 1;
  for (const [words, others] of changes) {
    const line = [...walk(doc.blocks)].map(({ block }) => block).find((block) => block.inline && blockText(block).includes(words));
    assert.ok(line, words);
    let from = blockText(line).indexOf(words);
    let [was, put] = [words, others];
    while (was && was[0] === put[0]) [was, put, from] = [was.slice(1), put.slice(1), from + 1];
    while (was && was.at(-1) === put.at(-1)) [was, put] = [was.slice(0, -1), put.slice(0, -1)];
    line.inline!.splice(from, was.length, ...Array.from(put, (ch) => ({ id: `${name}.${next++}`, ch })));
  }
  doc.rev++;
  return doc;
}
function without(base: DocState, words: string): DocState {
  const doc = structuredClone(base);
  const visit = (blocks: DocState['blocks']): boolean => {
    for (const [at, block] of blocks.entries()) {
      if (block.inline ? blockText(block) !== words : !visit(block.children ?? [])) continue;
      if (!block.children?.length) blocks.splice(at, 1);
      return true;
    }
    return false;
  };
  assert.ok(visit(doc.blocks), words);
  doc.rev++;
  return doc;
}

const lines = (doc: DocState): string[] => [...walk(doc.blocks)].filter(({ block }) => block.inline).map(({ block }) => blockText(block));
const said = (items: readonly Inline[]): string => items.map((item) => (isAtom(item) ? '*' : item.ch)).join('');
const apart = (base: DocState, mine: DocState, site: DocState): ApartMerge => {
  const inputs = JSON.stringify([base, mine, site]);
  const result = mergeApart(base, mine, site);
  assert.equal(JSON.stringify([base, mine, site]), inputs, 'the versions given are left as they were');
  assert.ok(result);
  assert.deepEqual(shapeProblems(result.doc.blocks), []);
  const ids = result.doc.blocks.flatMap(subtreeIds);
  assert.equal(new Set(ids).size, ids.length, 'every id stands once');
  return result;
};
const clashes = ({ words }: ApartMerge) => words.map(({ mine, site }) => [said(mine), said(site)]);

const FEE = docOf('# Plan\n\nThe fee is 100 dollars a month.\n\nIt starts in May.');

test('edits of different words are joined with nothing to choose', () => {
  const result = apart(FEE, side(FEE, 'm', ['May', 'June'], ['fee', 'old fee']), side(FEE, 's', ['100', '120'], ['month', 'month, at first']));
  assert.deepEqual([result.words, result.lines, result.kept], [[], [], []]);
  assert.deepEqual(lines(result.doc), ['Plan', 'The old fee is 120 dollars a month, at first.', 'It starts in June.']);
});

test('one number changed to two others is a clash of the whole numbers, and the doc keeps the one it has', () => {
  for (const [mine, site] of [['130', '120'], ['150', '1200'], ['1000', '10'], ['99', '101']] as const) {
    const result = apart(FEE, side(FEE, 'm', ['100', mine]), side(FEE, 's', ['100', site]));
    assert.deepEqual(clashes(result), [[mine, site]]);
    assert.equal(lines(result.doc)[1], `The fee is ${site} dollars a month.`);
    assert.equal(result.words[0]!.block, FEE.blocks[1]!.id);
  }
});

test('a clash is as wide as the changes that meet in it', () => {
  const result = apart(FEE, side(FEE, 'm', ['100', '130'], ['May', 'July']), side(FEE, 's', ['100 dollars', '90 euros'], ['May', 'July']));
  assert.deepEqual(clashes(result), [['130 dollars', '90 euros']]);
  assert.deepEqual(lines(result.doc).slice(1), ['The fee is 90 euros a month.', 'It starts in July.'], 'the same correction made twice stands once');
});

test('the item before a clash is one the joined tab has', () => {
  const result = apart(FEE, side(FEE, 'm', ['is 100', 'was 130']), side(FEE, 's', ['100', '120']));
  const [clash] = result.words;
  assert.deepEqual([said(clash!.mine), said(clash!.site)], ['was 130', 'is 120']);
  const line = result.doc.blocks[1]!.inline!;
  assert.equal(said(line.slice(0, line.findIndex(({ id }) => id === clash!.after) + 1)), 'The fee ');
});

test('words added next to words the other side changed are no clash', () => {
  const result = apart(FEE, side(FEE, 'm', ['100 dollars', '100 US dollars']), side(FEE, 's', ['100', '120']));
  assert.deepEqual(clashes(result), []);
  assert.equal(lines(result.doc)[1], 'The fee is 120 US dollars a month.');
});

test('writing without spaces is compared letter by letter', () => {
  const base = docOf('价格是一百元每月。');
  assert.deepEqual(clashes(apart(base, side(base, 'm', ['价格', '费用']), side(base, 's', ['每月', '每年']))), []);
  const result = apart(base, side(base, 'm', ['一百', '三百']), side(base, 's', ['一百', '两百']));
  assert.deepEqual(clashes(result), [['三', '两']]);
  assert.equal(lines(result.doc)[0], '价格是两百元每月。');
});

test('words one side took away and the other changed', () => {
  const mineGone = apart(FEE, side(FEE, 'm', [' 100 dollars', '']), side(FEE, 's', ['100', '120']));
  assert.deepEqual(clashes(mineGone), [['', ' 120 dollars']]);
  assert.equal(lines(mineGone.doc)[1], 'The fee is 120 dollars a month.', 'the changed words stay');
  const siteGone = apart(FEE, side(FEE, 'm', ['100', '130']), side(FEE, 's', [' 100 dollars', '']));
  assert.deepEqual(clashes(siteGone), [[' 130 dollars', '']]);
  assert.equal(lines(siteGone.doc)[1], 'The fee is a month.');
  const line = siteGone.doc.blocks[1]!.inline!;
  assert.equal(said(line.slice(0, line.findIndex(({ id }) => id === siteGone.words[0]!.after) + 1)), 'The fee is');
});

test('a line the site deleted and this side wrote in is told with its place', () => {
  const result = apart(FEE, side(FEE, 'm', ['May', 'May or June']), without(FEE, 'It starts in May.'));
  assert.deepEqual(lines(result.doc), ['Plan', 'The fee is 100 dollars a month.']);
  assert.deepEqual(result.lines.map(({ block, parent, after }) => [blockText(block), parent, after]), [['It starts in May or June.', null, FEE.blocks[1]!.id]]);

  const list = docOf('- one\n- two\n- three');
  const item = apart(list, side(list, 'm', ['two', 'two and a half']), without(list, 'two')).lines[0]!;
  assert.deepEqual([item.block.type, item.parent, item.after], ['listItem', list.blocks[0]!.id, list.blocks[0]!.children![0]!.id]);
});

test('a line this side deleted and the site wrote in stays', () => {
  const result = apart(FEE, without(FEE, 'It starts in May.'), side(FEE, 's', ['May', 'June']));
  assert.deepEqual(result.kept.map(blockText), ['It starts in June.']);
  assert.deepEqual(lines(result.doc), ['Plan', 'The fee is 100 dollars a month.', 'It starts in June.']);
});

test('with one side unchanged there is nothing to join, and mergeTab still asks as it did', () => {
  const mine = side(FEE, 'm', ['100', '150']);
  assert.deepEqual(lines(apart(FEE, mine, FEE).doc), lines(mine));
  assert.deepEqual(lines(apart(FEE, FEE, mine).doc), lines(mine));
  const site = side(FEE, 's', ['100', '1200']);
  assert.deepEqual(mergeTab(FEE, mine, site).conflicts, []);
  assert.deepEqual(mergeTab(FEE, mine, side(FEE, 's', ['100', '120'])).conflicts.map(({ fields }) => fields), [['words']]);
});

const GRID = docOf('| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n\nIt costs 100 dollars.');
const rowsOf = (doc: DocState) => doc.blocks[0]!.children!;
const grid = (doc: DocState): string[] => rowsOf(doc).map(({ children }) => children!.map(blockText).join('|'));
const changed = (doc: DocState, change: (rows: DocState['blocks']) => void): DocState => {
  const next = structuredClone(doc);
  change(rowsOf(next));
  return next;
};
const withoutColumn = (doc: DocState, at: number) => changed(doc, (rows) => rows.forEach(({ children }) => void children!.splice(at, 1)));
const withRow = (doc: DocState, name: string, ...words: string[]) =>
  changed(doc, (rows) => {
    let next = 100;
    const id = () => `${name}.${next++}`;
    rows.push({ id: id(), type: 'tableRow', children: words.map((text) => ({ id: id(), type: 'cell', children: [{ id: id(), type: 'paragraph', inline: Array.from(text, (ch) => ({ id: id(), ch })) }] })) });
  });

test('what this side wrote in a column the site took away is told with its table and the cell that is gone', () => {
  const result = apart(GRID, side(GRID, 'm', ['2', '2 and a half']), withoutColumn(GRID, 1));
  assert.deepEqual(grid(result.doc), ['a|c', '1|3', '4|6']);
  assert.deepEqual(result.aside.map(({ table, block, gone }) => [table, block.type, blockText(block), gone]), [[GRID.blocks[0]!.id, 'paragraph', 'and a half', rowsOf(GRID)[1]!.children![1]!.id]]);
  assert.deepEqual(apart(GRID, GRID, withoutColumn(GRID, 1)).aside, []);
});

test('a column this side took away is back only for words the site wrote in it', () => {
  const back = apart(GRID, withoutColumn(GRID, 0), side(GRID, 's', ['1', '1 or 2']));
  assert.deepEqual([grid(back.doc), back.kept.map(blockText)], [['a|b|c', '1 or 2|2|3', '4|5|6'], ['1 or 2']]);
  const gone = apart(GRID, withoutColumn(GRID, 0), withRow(GRID, 's', '', '8', '9'));
  assert.deepEqual([grid(gone.doc), gone.kept], [['b|c', '2|3', '5|6', '8|9'], []]);
});

test('a row added on this side has the columns the table is left with', () => {
  const result = apart(GRID, withRow(GRID, 'm', '7', '8', '9'), withoutColumn(GRID, 1));
  assert.deepEqual([grid(result.doc), result.aside.map(({ block }) => blockText(block))], [['a|c', '1|3', '4|6', '7|9'], ['8']]);
});

test('of a table both sides gave other cells the site’s stand, and the rest of the tab is joined', () => {
  const mine = changed(side(GRID, 'm', ['3', '33'], ['100', '130']), (rows) => {
    const [into, gone] = rows[1]!.children!;
    into!.attrs = { colspan: 2 };
    into!.children!.push(...gone!.children!);
    rows[1]!.children!.splice(1, 1);
  });
  const result = apart(GRID, mine, withoutColumn(side(GRID, 's', ['100', '120']), 2));
  assert.deepEqual([grid(result.doc), result.reshaped], [['a|b', '1|2', '4|5'], [GRID.blocks[0]!.id]]);
  assert.deepEqual([clashes(result), result.aside.map(({ block }) => blockText(block))], [[['130', '120']], ['33']]);
  const written = apart(GRID, mine, side(GRID, 's', ['5', '50']));
  assert.deepEqual([written.doc.blocks[0]!.children![1]!.children!.length, written.reshaped], [2, []]);
});
