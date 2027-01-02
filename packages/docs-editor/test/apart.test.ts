import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyOps, blockText, type DocState, parseMarkdown, subtreeIds, suggestionAsOf, walk } from '@openartifactsai/docs-core';
import { rejoin, type Rejoined, unaccounted } from '../src/sync/apart.ts';
import { diffPage } from '../src/sync/diff.ts';
import { docToPage, type PageNode } from '../src/sync/page.ts';

type Json = Record<string, unknown>;
const nothingErased = () => undefined;

const docOf = (markdown: string): DocState => {
  let next = 1;
  return { rev: 4, blocks: parseMarkdown(markdown, { take: () => `b.${next++}` }) };
};
const sideOf = (sess: string) => ({ sess, next: 1 });
const lineOf = (page: PageNode, words: string): PageNode => {
  const found = [...(function* all(node: PageNode): Generator<PageNode> {
    yield node;
    for (const child of node.content ?? []) yield* all(child);
  })(page)].find(node => node.type !== 'text' && node.content?.[0]?.type === 'text' && node.content.map(({ text }) => text ?? '').join('').includes(words));
  assert.ok(found, words);
  return found;
};
/** The groups of ops of a page that made these edits one after another, each `[words, others]` in its line. */
function edits(base: DocState, session: { sess: string; next: number }, ...changes: Array<[string, string] | ((page: PageNode) => void)>): Json[][] {
  let doc = base;
  return changes.map(change => {
    const page = docToPage(doc);
    if (typeof change === 'function') change(page);
    else {
      const line = lineOf(page, change[0]);
      const text = line.content!.map(({ text }) => text ?? '').join('').replace(change[0], change[1]);
      line.content = text ? [{ type: 'text', text }] : [];
    }
    const diff = diffPage(doc, page, session);
    doc = diff.shadow;
    return diff.ops;
  });
}
const after = (base: DocState, groups: Json[][], session: { sess: string; next: number }): DocState => groups.reduce((doc, ops) => applyOps(doc, ops, session, {}).doc, base);
const withoutLine = (words: string) => (page: PageNode) => {
  const from = (nodes: PageNode[]): boolean =>
    nodes.some((node, at) => {
      if (!(node.content?.some(({ text }) => text?.includes(words)) || (node.content && from(node.content)))) return false;
      if (!node.content.length || node.content[0]!.type === 'text') nodes.splice(at, 1);
      return true;
    });
  assert.ok(from(page.content!), words);
};

const shown = (doc: DocState): string[] =>
  [...walk(doc.blocks)]
    .filter(({ block }) => block.inline)
    .map(({ block }) => `${block.suggest ? `(${block.suggest.op})` : ''}${block.inline!.map(item => ('ch' in item ? item.ch : '*')).reduce((text, ch, index) => {
      const [was, now] = [block.inline![index - 1]?.suggest?.op, block.inline![index]!.suggest?.op];
      return `${text}${was !== now ? `${was ? '}' : ''}${now ? `{${now === 'ins' ? '+' : '-'}` : ''}` : ''}${ch}`;
    }, '')}${block.inline!.at(-1)?.suggest ? '}' : ''}`);

const FEE = docOf('# Plan\n\nThe fee is 100 dollars a month.\n\nIt starts in May.\n\n- one\n- two');

function rejoined(base: DocState, mine: Array<[string, string] | ((page: PageNode) => void)>, theirs: Array<[string, string] | ((page: PageNode) => void)>): Rejoined & { site: DocState } {
  const session = sideOf('m');
  const groups = edits(base, session, ...mine);
  const other = sideOf('s');
  const site = after(base, edits(base, other, ...theirs), other);
  let made = 0;
  const result = rejoin(base, site, groups.map(ops => ({ ops })), session, nothingErased, () => `sg_${++made}`);
  assert.ok(result);
  // What the page shows is what the server makes of the ops, whether they go out in one call or in several.
  const again = applyOps(site, [...result.steps.flat(), ...result.repair], sideOf('m'), {}).doc;
  assert.deepEqual(again.blocks, result.doc.blocks);
  return { ...result, site };
}

test('edits in different places go on as they were made', () => {
  const { doc, clashes, repair, kept, unplaced } = rejoined(FEE, [['May', 'June'], ['Plan', 'The plan']], [['100', '120']]);
  assert.deepEqual([clashes, repair, kept, [...unplaced]], [[], [], [], []]);
  assert.deepEqual(shown(doc).slice(0, 3), ['The plan', 'The fee is 120 dollars a month.', 'It starts in June.']);
});

test('one place written on both sides keeps the words of the doc, and offers the page’s beside them', () => {
  const { doc, clashes, unplaced } = rejoined(FEE, [['100', '1'], ['is 1 ', 'is 130 ']], [['100', '120']]);
  assert.deepEqual(shown(doc)[1], 'The fee is {-120}{+130} dollars a month.');
  assert.deepEqual(clashes, [{ suggestion: 'sg_1', block: FEE.blocks[1]!.id, kind: 'words', mine: '130', theirs: '120' }]);
  assert.equal(unplaced.size, 0);
  assert.ok(suggestionAsOf(doc.blocks, 'sg_1'));
});

test('words of a place someone else took away are offered back there', () => {
  const { doc, clashes } = rejoined(FEE, [['100', '130']], [[' 100 dollars', '']]);
  assert.deepEqual(shown(doc)[1], 'The fee is {+130 dollars }a month.');
  assert.deepEqual(clashes.map(({ kind, mine, theirs }) => [kind, mine, theirs]), [['words', '130 dollars ', '']]);
});

test('words the page took away that someone else changed stay', () => {
  const words = rejoined(FEE, [[' 100 dollars', '']], [['100', '120']]);
  assert.deepEqual(shown(words.doc)[1], 'The fee is 120 dollars a month.');
  assert.deepEqual([words.clashes, words.kept], [[], [{ block: FEE.blocks[1]!.id, text: '120 dollars ' }]]);
  const line = rejoined(FEE, [withoutLine('May')], [['May', 'June']]);
  assert.deepEqual(shown(line.doc)[2], 'It starts in June.');
  assert.deepEqual(line.kept, [{ block: FEE.blocks[2]!.id, text: 'It starts in June.' }]);
  const inList = rejoined(FEE, [page => void page.content!.splice(3, 1)], [['two', 'two and more']]);
  assert.deepEqual(shown(inList.doc).slice(3), ['one', 'two and more']);
  assert.equal(inList.doc.blocks[3]!.id, FEE.blocks[3]!.id);
});

test('a line someone else deleted comes back as a suggestion with what was written in it', () => {
  const { doc, clashes, unplaced } = rejoined(FEE, [['May', 'May or June']], [withoutLine('May')]);
  assert.deepEqual(shown(doc)[2], '(ins){+It starts in May or June.}');
  assert.deepEqual(clashes.map(({ kind, mine, theirs }) => [kind, mine, theirs]), [['line', 'It starts in May or June.', '']]);
  assert.equal(unplaced.size, 0);
  const item = rejoined(FEE, [['two', 'two and a half']], [withoutLine('two')]);
  assert.deepEqual(shown(item.doc).slice(3), ['one', '(ins){+two and a half}']);
  const list = rejoined(FEE, [['two', 'two and a half']], [page => void page.content!.splice(3, 1)]);
  assert.equal(list.doc.blocks.at(-1)!.type, 'list');
  assert.deepEqual(list.clashes.map(({ mine }) => mine), ['one\ntwo and a half']);
});

test('words written after words that are gone are put where the join has them', () => {
  const { doc, unplaced, clashes } = rejoined(FEE, [['month.', 'month. More soon.']], [['The fee is 100 dollars a month.', 'We changed all of it']]);
  assert.match(shown(doc)[1]!, /More soon\./);
  assert.equal(unplaced.size + clashes.length > 0 || blockText(doc.blocks[1]!).includes('More soon.'), true);
});

test('a new block next to one that is gone keeps its ids', () => {
  const session = sideOf('m');
  const groups = edits(FEE, session, page => void page.content!.splice(3, 0, { type: 'paragraph', content: [{ type: 'text', text: 'Mine.' }] }), ['Mine.', 'Mine, and more.']);
  const other = sideOf('s');
  const site = after(FEE, edits(FEE, other, withoutLine('May')), other);
  const mine = after(FEE, groups, sideOf('m'));
  const result = rejoin(FEE, site, groups.map(ops => ({ ops })), session, nothingErased, () => 'sg_1');
  assert.deepEqual(shown(result!.doc).slice(1, 3), ['The fee is 100 dollars a month.', 'Mine, and more.']);
  assert.deepEqual(result!.doc.blocks[2], mine.blocks[3]);
  assert.equal(result!.unplaced.size, 0);
});

const reviewed = (base: DocState, site: DocState, ...mine: Array<[string, string] | ((page: PageNode) => void)>): Rejoined => {
  const session = sideOf('m');
  let made = 0;
  const result = rejoin(base, site, edits(base, session, ...mine).map(ops => ({ ops })), session, nothingErased, () => `sg_${++made}`);
  assert.ok(result);
  return result;
};
/** The tab with `added` suggested after `words` of its second line. */
function suggesting(base: DocState, words: string, added: string): DocState {
  const line = base.blocks[1]!;
  const last = line.inline![blockText(line).indexOf(words) + words.length - 1]!.id;
  const op = { op: 'insert', target: { kind: 'chars', range: [last, last] }, side: 'after', with: { as: 'inline', from: { kind: 'inline', content: [{ type: 'text', text: added }] } }, suggest: 'sg_t', ids: { from: 's.1', count: added.length } };
  return applyOps(base, [op], sideOf('s'), {}).doc;
}
const decided = (doc: DocState, verdict: string): DocState => applyOps(doc, [{ op: 'decide', suggestId: 'sg_t', verdict }], sideOf('d'), {}).doc;

test('what was added to a suggestion that was decided meanwhile is a suggestion of its own', () => {
  const base = suggesting(FEE, '100', ' or 120');
  const more = (page: PageNode): void => {
    lineOf(page, 'or 120').content!.find(({ text }) => text === ' or 120')!.text = ' or 120 or 130';
  };
  const rejected = reviewed(base, decided(base, 'reject'), more);
  assert.equal(shown(rejected.doc)[1], 'The fee is 100{+ or 130} dollars a month.');
  assert.deepEqual([rejected.clashes, rejected.kept, rejected.unplaced.size], [[], [], 0]);
  assert.deepEqual(rejected.toCheck, [{ kind: 'rejected', block: FEE.blocks[1]!.id, text: ' or 120', suggestion: 'sg_1', rejected: 'sg_t' }]);
  assert.ok(suggestionAsOf(rejected.doc.blocks, 'sg_1'));
  const accepted = reviewed(base, decided(base, 'accept'), more);
  assert.equal(shown(accepted.doc)[1], 'The fee is 100 or 120{+ or 130} dollars a month.');
  assert.deepEqual([accepted.toCheck, accepted.unplaced.size], [[], 0]);
});

test('what the page suggested in a place that is gone is still a suggestion of the page’s', () => {
  const line = FEE.blocks[1]!;
  const [last, session] = [line.inline!.at(-1)!.id, sideOf('m')];
  const more = { op: 'insert', target: { kind: 'chars', range: [last, last] }, side: 'after', with: { as: 'inline', from: { kind: 'inline', content: [{ type: 'text', text: ' Or 130.' }] } }, suggest: 'sg_own', ids: { from: 'm.1', count: 8 } };
  const site = after(FEE, edits(FEE, sideOf('s'), [' dollars a month.', '']), sideOf('s'));
  const { doc, unplaced } = rejoin(FEE, site, [{ ops: [more] }], session, nothingErased, () => 'sg_1')!;
  assert.equal(shown(doc)[1], 'The fee is 100{+ Or 130.}');
  assert.equal(unplaced.size, 0);
  assert.ok(suggestionAsOf(doc.blocks, 'sg_own'));
});

test('an addition someone suggested to words the page deleted is told', () => {
  const { doc, kept, toCheck } = reviewed(FEE, suggesting(FEE, '100', ' or 120'), [' 100 dollars', '']);
  assert.equal(shown(doc)[1], 'The fee is {+ or 120}a month.');
  assert.deepEqual(kept, []);
  assert.deepEqual(toCheck, [{ kind: 'suggested', block: FEE.blocks[1]!.id, text: '100 dollars ', suggestion: 'sg_t' }]);
  assert.deepEqual(reviewed(FEE, suggesting(FEE, '100', ' or 120'), ['a month', '']).toCheck, []);
});

const TWO = docOf('One thing here. The second sentence is long. End.\n\nThe other line.');
const moving: Array<[string, string]> = [[' The second sentence is long.', ''], ['The other line.', 'The other line. The second sentence is long.']];

test('a sentence the page moved while someone else deleted it is told', () => {
  const { doc, toCheck } = rejoined(TWO, moving, [[' The second sentence is long.', '']]);
  assert.deepEqual(shown(doc), ['One thing here. End.', 'The other line. The second sentence is long.']);
  assert.deepEqual(toCheck, [{ kind: 'moved', block: TWO.blocks[1]!.id, text: 'The second sentence is long.' }]);
  assert.deepEqual(rejoined(TWO, moving, [['End.', 'The end.']]).toCheck, []);
  assert.deepEqual(rejoined(TWO, moving.slice(0, 1), [[' The second sentence is long.', '']]).toCheck, []);
});

test('the same words written on both sides are told when they stand twice', () => {
  const adding = (at: number, text: string) => (page: PageNode) => void page.content!.splice(at, 0, { type: 'paragraph', content: [{ type: 'text', text }] });
  const blocks = rejoined(FEE, [adding(2, 'The price is reviewed in June.')], [adding(2, 'The price is reviewed in June.')]);
  assert.equal(shown(blocks.doc).filter(line => line === 'The price is reviewed in June.').length, 2);
  assert.deepEqual(blocks.toCheck.map(({ kind, text }) => [kind, text]), [['twice', 'The price is reviewed in June.']]);
  const line = rejoined(FEE, [['month.', 'month. Taxes are extra.']], [['month.', 'month. Taxes are extra.']]);
  assert.deepEqual(line.toCheck, [{ kind: 'twice', block: FEE.blocks[1]!.id, text: 'Taxes are extra.' }]);
  assert.deepEqual(rejoined(FEE, [adding(2, 'Short')], [adding(2, 'Short')]).toCheck, []);
  assert.deepEqual(rejoined(FEE, [adding(1, 'The price is reviewed in June.')], [adding(3, 'The price is reviewed in June.')]).toCheck, []);
});

test('without a way to compare, the ops are left as they are', () => {
  const session = sideOf('m');
  const groups = edits(FEE, session, ['100', '130']);
  assert.equal(rejoin(docOf('Other'), FEE, [{ ops: [{ op: 'delete', target: { kind: 'blocks', ids: ['zz.1'] } }] }], session, nothingErased, () => 'sg_1'), null);
  assert.ok(groups.length);
});

/** Whether each row of a table spans as many columns as the others, with what reaches into it from the rows above. */
function evenTables(doc: DocState): boolean {
  return [...walk(doc.blocks)].every(({ block }) => {
    if (block.type !== 'table') return true;
    const rows = block.children!.filter(row => !row.suggest);
    const taken = rows.map(() => 0);
    rows.forEach((row, at) => {
      for (const { attrs } of row.children!) for (let down = at; down < at + (Number(attrs?.rowspan) || 1); down++) taken[down]! += Number(attrs?.colspan) || 1;
    });
    return new Set(taken).size <= 1;
  });
}

const GRID = docOf('Before.\n\n| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n\nAfter, 100 dollars.');
const rowsOf = (page: PageNode): PageNode[] => page.content!.find(({ type }) => type === 'table')!.content!;
const cellOf = (words: string, header = false): PageNode => ({ type: 'cell', attrs: header ? { header: true } : {}, content: [{ type: 'paragraph', content: words ? [{ type: 'text', text: words }] : [] }] });
const withoutColumn = (at: number) => (page: PageNode) => rowsOf(page).forEach(row => void row.content!.splice(at, 1));
const withColumn = (at: number, ...words: string[]) => (page: PageNode) => rowsOf(page).forEach((row, index) => void row.content!.splice(at, 0, cellOf(words[index] ?? '', !index)));
const withoutRow = (at: number) => (page: PageNode) => void rowsOf(page).splice(at, 1);
const withRow = (at: number, ...words: string[]) => (page: PageNode) => void rowsOf(page).splice(at, 0, { type: 'tableRow', attrs: {}, content: words.map(text => cellOf(text)) });
const merged = (at: number) => (page: PageNode) => {
  const cells = rowsOf(page)[at]!.content!;
  const [gone] = cells.splice(1, 1);
  cells[0] = { ...cells[0]!, attrs: { ...cells[0]!.attrs, colspan: 2 }, content: [...cells[0]!.content!, ...gone!.content!] };
};
/** The first table's rows as text, each checked to be as wide as the others. */
function grid(doc: DocState): string[] {
  assert.ok(evenTables(doc), 'the rows of a table are as wide as each other');
  return doc.blocks.find(({ type }) => type === 'table')!.children!.map(({ children }) => children!.map(blockText).join('|'));
}
const [HEAD, FIRST] = GRID.blocks[1]!.children!;

test('words written in a column someone else deleted stand in paragraphs of their own after the table', () => {
  const { doc, aside, clashes, kept, unplaced } = rejoined(GRID, [['2', '2 and a half'], ['b', 'bee']], [withoutColumn(1)]);
  assert.deepEqual(grid(doc), ['a|c', '1|3', '4|6']);
  assert.deepEqual(shown(doc).slice(-3), ['bee', 'and a half', 'After, 100 dollars.']);
  assert.deepEqual(aside, [{ block: doc.blocks[2]!.id, text: 'bee', gone: HEAD!.children![1]!.id }, { block: doc.blocks[3]!.id, text: 'and a half', gone: FIRST!.children![1]!.id }]);
  assert.deepEqual([clashes, kept, unplaced.size], [[], [], 0]);
  assert.deepEqual(rejoined(GRID, [['2', '']], [withoutColumn(1)]).aside, []);
});

test('a column the page deleted is back, in its place, only when someone wrote in it', () => {
  const written = rejoined(GRID, [withoutColumn(1)], [['2', '2 and a half']]);
  assert.deepEqual(grid(written.doc), ['a|b|c', '1|2 and a half|3', '4|5|6']);
  assert.deepEqual(written.kept, [{ block: FIRST!.children![1]!.id, text: '2 and a half' }]);
  const first = rejoined(GRID, [withoutColumn(0)], [['1', '1 or 2'], ['4', '4 or 5']]);
  assert.deepEqual(grid(first.doc), ['a|b|c', '1 or 2|2|3', '4 or 5|5|6']);
  assert.deepEqual(first.kept.map(({ text }) => text), ['1 or 2']);
  const empty = rejoined(GRID, [withoutColumn(1)], [withRow(2, '7', '', '9')]);
  assert.deepEqual([grid(empty.doc), empty.kept], [['a|c', '1|3', '7|9', '4|6'], []]);
  const filled = rejoined(GRID, [withoutColumn(1)], [withRow(2, '7', '8', '9')]);
  assert.deepEqual(grid(filled.doc), ['a|b|c', '1|2|3', '7|8|9', '4|5|6']);
  assert.deepEqual(filled.kept.map(({ text }) => text), ['8']);
});

test('rows and columns made on both sides leave a table whose rows are as wide as each other', () => {
  const row = rejoined(GRID, [withRow(3, 'x', 'y', 'z')], [withoutColumn(1)]);
  assert.deepEqual([grid(row.doc), row.aside.map(({ text }) => text)], [['a|c', '1|3', '4|6', 'x|z'], ['y']]);
  const wider = rejoined(GRID, [['5', '50']], [withoutRow(2), withColumn(3, 'd', 'four')]);
  assert.deepEqual(grid(wider.doc), ['a|b|c|d', '1|2|3|four', '4|50|6|']);
  assert.deepEqual(wider.clashes.map(({ kind, mine }) => [kind, mine]), [['line', '4\n50\n6\n']]);
  const narrower = rejoined(GRID, [['5', '50']], [withoutRow(2), withoutColumn(1)]);
  assert.deepEqual([grid(narrower.doc), narrower.clashes, narrower.aside.map(({ text }) => text)], [['a|c', '1|3'], [], ['50']]);
  const both = rejoined(GRID, [withColumn(1, 'n'), withoutRow(1)], [['2', '2 and a half']]);
  assert.deepEqual(grid(both.doc), ['a|n|b|c', '1||2 and a half|3', '4||5|6']);
});

test('a table both sides gave other cells is as the doc has it, and the rest of the tab is still joined', () => {
  const { doc, clashes, aside, unplaced } = rejoined(GRID, [merged(1), ['3', '33'], ['6', '60'], ['100', '130']], [withoutColumn(2), ['100', '120']]);
  assert.deepEqual(grid(doc), ['a|b', '1|2', '4|5']);
  assert.deepEqual(clashes.map(({ mine, theirs }) => [mine, theirs]), [['130', '120']]);
  assert.deepEqual([aside.map(({ text }) => text), unplaced.size], [['33', '60'], 0]);
  // Cells joined on one side only are taken as they are.
  const alone = rejoined(GRID, [merged(1)], [['5', '50'], ['100', '120']]);
  assert.deepEqual(grid(alone.doc), ['a|b|c', '1\n2|3', '4|50|6']);
});

test('what was written and has neither a place nor a word told of it counts as unplaced', () => {
  const session = sideOf('m');
  const mine = after(FEE, edits(FEE, session, ['May', 'May or June'], ['one', 'one more']), sideOf('m'));
  const nothing = { words: [], lines: [], aside: [], matched: [] };
  const lost = (joined: Parameters<typeof unaccounted>[1], doc = FEE) => unaccounted({ base: FEE, mine, site: FEE, doc }, joined).length;
  assert.equal(lost(nothing), 'orJunemore'.length);
  assert.equal(lost(nothing, mine), 0);
  assert.equal(lost({ ...nothing, lines: [{ block: mine.blocks[2]!, parent: null, after: null }] }), 'more'.length);
  assert.equal(lost({ ...nothing, matched: mine.blocks.flatMap(subtreeIds) }), 0);
});

test('whatever the two sides did, the words of both are there or told', () => {
  let seed = 7;
  const random = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const below = (count: number) => Math.floor(random() * count);
  const pick = <T>(list: readonly T[]): T => list[below(list.length)]!;
  const base = docOf('# Offline\n\nThe first paragraph has some words in it.\n\n- one item\n- two items\n\n| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n\nBetween them.\n\n| p | q | r |\n| --- | --- | --- |\n| 7 | 8 | 9 |\n| 10 | 11 | 12 |\n\nThe last one, 100 dollars.');
  // The second table has merged cells.
  const head = base.blocks.findLast(({ type }) => type === 'table')!.children![0]!;
  head.children![0]!.attrs = { ...head.children![0]!.attrs, colspan: 2 };
  head.children!.splice(1, 1);
  const seen = { words: 0, line: 0, kept: 0, aside: 0, unplaced: 0, plain: 0 };
  const did: Record<string, number> = {};
  const span = (cell: PageNode) => Number(cell.attrs?.colspan) || 1;
  for (let round = 0; round < 1500; round++) {
    let made = 0;
    const wrote = { m: [] as string[], s: [] as string[] };
    const change = (sess: 'm' | 's') => (page: PageNode) => {
      const top = page.content!;
      const texts = (function* all(node: PageNode): Generator<PageNode> {
        if (node.type === 'paragraph') yield node;
        for (const child of node.content ?? []) yield* all(child);
      });
      const word = () => {
        wrote[sess].push(`${sess}${round}x${++made}`);
        return wrote[sess].at(-1)!;
      };
      const cell = (words: string, header = false): PageNode => ({ type: 'cell', attrs: header ? { header: true } : {}, content: [{ type: 'paragraph', content: words ? [{ type: 'text', text: words }] : [] }] });
      const line = pick(random() < 0.4 ? top.filter(({ type }) => type === 'paragraph') : [...texts(page)]) ?? pick([...texts(page)]);
      const text = (line.content ?? []).map(({ text }) => text ?? '').join('');
      const tables = top.filter(({ type }) => type === 'table');
      const reshape = tables.length > 0 && random() < 0.4;
      if (reshape) {
        const rows = pick(tables).content!;
        const width = rows[0]!.content!.reduce((sum, one) => sum + span(one), 0);
        const plain = rows.every(({ content }) => content!.every(one => span(one) === 1));
        const at = plain ? below(width + 1) : width;
        const kind = pick(['addColumn', 'dropColumn', 'addRow', 'dropRow', 'merge']);
        if (kind === 'addColumn') for (const [index, row] of rows.entries()) row.content!.splice(plain ? at : row.content!.length, 0, cell(random() < 0.5 ? word() : '', !index));
        else if (kind === 'dropColumn') {
          if (width < 2) return;
          for (const row of rows) {
            const last = row.content!.at(-1)!;
            if (!plain && span(last) > 1) last.attrs = { ...last.attrs, colspan: span(last) - 1 };
            else row.content!.splice(plain ? Math.min(at, width - 1) : -1, 1);
          }
        } else if (kind === 'addRow') rows.splice(1 + below(rows.length), 0, { type: 'tableRow', attrs: {}, content: Array.from({ length: width }, () => cell(random() < 0.5 ? word() : '')) });
        else if (kind === 'dropRow') {
          if (rows.length < 2) return;
          rows.splice(below(rows.length), 1);
        } else {
          const cells = pick(rows).content!;
          if (cells.length < 2 || random() < 0.7) return;
          const into = below(cells.length - 1);
          const [gone] = cells.splice(into + 1, 1);
          const kept = cells[into]!;
          kept.attrs = { ...kept.attrs, colspan: span(kept) + span(gone!) };
          kept.content!.push(...gone!.content!);
        }
        did[kind] = (did[kind] ?? 0) + 1;
        return;
      }
      const kind = random();
      if (kind < 0.12 && top.length > 2) top.splice(below(top.length), 1);
      else if (kind < 0.24) top.splice(below(top.length + 1), 0, { type: 'paragraph', content: [{ type: 'text', text: word() }] });
      else {
        const from = below(text.length + 1);
        const to = Math.min(text.length, from + (random() < 0.5 ? 0 : below(12)));
        const next = text.slice(0, from) + (random() < 0.75 ? ` ${word()} ` : '') + text.slice(to);
        line.content = next ? [{ type: 'text', text: next }] : [];
      }
    };
    const many = (sess: 'm' | 's') => Array.from({ length: 1 + below(4) }, () => change(sess));
    const [session, other] = [sideOf('m'), sideOf('s')];
    const groups = edits(base, session, ...many('m'));
    const site = after(base, edits(base, other, ...many('s')), other);
    const mine = after(base, groups, sideOf('m'));
    assert.ok(evenTables(mine) && evenTables(site), `round ${round}`);
    const result = rejoin(base, site, groups.map(ops => ({ ops })), session, nothingErased, () => `sg_${++made}`);
    if (!result) {
      seen.plain++;
      continue;
    }
    const again = applyOps(site, [...result.steps.flat(), ...result.repair], sideOf('m'), {}).doc;
    assert.deepEqual(again.blocks, result.doc.blocks, `round ${round}`);
    assert.ok(evenTables(result.doc), `round ${round}: rows of one table are not as wide`);
    const has = (doc: DocState, word: string) => doc.blocks.map(blockText).join('\n').includes(word);
    for (const word of wrote.s) assert.equal(has(result.doc, word), has(site, word), `round ${round}: ${word}`);
    for (const word of wrote.m) if (has(mine, word)) assert.ok(has(result.doc, word), `round ${round}: ${word}`);
    for (const clash of result.clashes) seen[clash.kind]++;
    seen.kept += result.kept.length;
    seen.aside += result.aside.length;
    if (result.unplaced.size) seen.unplaced++;
  }
  assert.ok(seen.words > 10 && seen.line > 10 && seen.kept > 10 && seen.aside > 10, JSON.stringify(seen));
  assert.deepEqual([seen.unplaced, seen.plain], [0, 0], JSON.stringify(seen));
  for (const kind of ['addColumn', 'dropColumn', 'addRow', 'dropRow', 'merge']) assert.ok(did[kind]! > 50, `${kind}: ${did[kind]}`);
});
