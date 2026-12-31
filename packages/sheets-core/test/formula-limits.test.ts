import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sheetsEngine } from '@openartifactsai/wasm-sheets/node';
import { EngineClient, NEWEST_FORMAT_VERSION, type CellAt, type CauseOfErrorAnswer, type ReadXlsxFileRequest, type ValueContents } from '../src/engine/index.ts';
import { xlsxRequest } from '../src/index.ts';

const SHEET = 'sht_baaaaaaaaa.0';
const at = (row: number, column: number): CellAt => ({ r: `row_baaaaaaaaa.${row}`, c: `col_baaaaaaaaa.${column}` });
const run = (base: string, count: number) => ({ base: `${base}_baaaaaaaaa`, first: 0, count });

/** A sheet with these texts typed from A1, a row at a time, and what is asked of it. */
function withSheet<T>(rows: string[][], ask: (sheet: { value(row: number, column: number): ValueContents | undefined; cause(row: number, column: number): CauseOfErrorAnswer['cause']; excel(): { sheet: string; told: string[] } }) => T): T {
  const client = new EngineClient(sheetsEngine().session());
  try {
    client.request({ kind: 'receiveServerRevision', revision: 1 });
    const load = client.request({
      kind: 'linesOfLoad',
      ops: [
        { kind: 'insertSheet', sheetId: SHEET, name: 'Data', after: null },
        { kind: 'insertRows', sheetId: SHEET, after: null, rows: run('row', Math.max(8, rows.length)) },
        { kind: 'insertColumns', sheetId: SHEET, after: null, columns: run('col', 12) },
      ],
    });
    assert.ok('lines' in load, JSON.stringify(load));
    client.request({ kind: 'receiveLinesOfLoad', from: 0, revision: 1, v: NEWEST_FORMAT_VERSION, lines: load.lines, next: null });
    const typed = client.request({
      kind: 'queueEdit',
      opId: 'op1',
      newIdCode: 'caaaaaaaaa',
      edit: {
        kind: 'pasteTexts',
        sheetId: SHEET,
        cells: rows.flatMap((row, r) => row.flatMap((text, c) => (text === '' ? [] : [{ ...at(r, c), text }]))),
        pastedTextIs: 'asTyped',
        localeOfTexts: 'en-US',
      },
    });
    assert.equal(typed.kind, 'editQueued', JSON.stringify(typed).slice(0, 300));
    client.request({ kind: 'calculate' });
    return ask({
      value(row, column) {
        const answer = client.request({ kind: 'readCells', sheetId: SHEET, cells: [at(row, column)] });
        if (answer.kind !== 'cellsContents') throw new Error(JSON.stringify(answer));
        return answer.cells[0]?.value;
      },
      cause(row, column) {
        const answer = client.request({ kind: 'readCauseOfError', sheetId: SHEET, cell: at(row, column) });
        if (answer.kind !== 'causeOfError') throw new Error(JSON.stringify(answer));
        return answer.cause;
      },
      excel() {
        const file = client.request(xlsxRequest([]) as unknown as ReadXlsxFileRequest);
        if (file.kind !== 'xlsxFile') throw new Error(JSON.stringify(file));
        return { sheet: file.parts.find(({ path }) => path === 'xl/worksheets/sheet1.xml')?.xml ?? '', told: [...file.notCarriedOver] };
      },
    });
  } finally {
    client.free();
  }
}

const VALUE_ERROR = { kind: 'error', value: '#VALUE!' };
const x = (count: number): string => 'x'.repeat(count);
const nested = (open: string, count: number, held: string, close = ')'): string => `${open.repeat(count)}${held}${close.repeat(count)}`;
const ones = (count: number): string => Array<string>(count).fill('1').join(',');

/** The formula of B1 as the .xlsx file has it (null when the cell holds its value alone), and whether the export says so. */
const inExcel = (formula: string): { formula: string | null; isTold: boolean } =>
  withSheet([['1', formula], ['2'], ['3']], (sheet) => {
    const { sheet: xml, told } = sheet.excel();
    return { formula: /<f(?: [^>]*)?>([^<]*)<\/f>/.exec(xml)?.[1] ?? null, isTold: told.includes('formulasWrittenAsValues') };
  });

test('a formula past what Excel takes in one is saved as its value, and the export says so', () => {
  // Excel's name for IFNA is _xlfn.IFNA: a formula is longer in the file than in its cell.
  const asLongAs = (length: number): string => {
    const formula = (last: number): string => `IFNA(${Array<string>(40).fill(`"${x(200)}"`).join('&')}&"${x(last)}",1)`;
    return `=${formula(length - `_xlfn.${formula(0)}`.length)}`;
  };
  for (const [what, fits, tooMuch] of [
    ['a text of 255 characters', `=LEN("${x(255)}")`, `=LEN("${x(256)}")`],
    ['a text counted in UTF-16 units', `=LEN("${'😀'.repeat(127)}")`, `=LEN("${'😀'.repeat(128)}")`],
    ['a text of an array', `=COUNTA({"${x(255)}",1})`, `=COUNTA({"${x(256)}",1})`],
    ['functions 64 deep', `=${nested('ABS(', 64, 'A1')}`, `=${nested('ABS(', 65, 'A1')}`],
    ['a LAMBDA among them', `=MAP(A1:A3,LAMBDA(a,${nested('ABS(', 62, 'a')}))`, `=MAP(A1:A3,LAMBDA(a,${nested('ABS(', 63, 'a')}))`],
    ['255 arguments', `=SUM(${ones(255)})`, `=SUM(${ones(256)})`],
    ['253 arguments of a LET', `=LET(${Array.from({ length: 126 }, (_, i) => `n_${i},1`).join(',')},2)`, `=LET(${Array.from({ length: 127 }, (_, i) => `n_${i},1`).join(',')},2)`],
    ['8,192 characters as Excel writes them', asLongAs(8192), asLongAs(8193)],
  ] as const) {
    const [kept, left] = [inExcel(fits), inExcel(tooMuch)];
    assert.ok(kept.formula !== null && !kept.isTold, `${what}: kept`);
    assert.deepEqual(left, { formula: null, isTold: true }, `${what}: one more`);
  }
  // Operators and parentheses are no functions.
  assert.notEqual(inExcel(`=${nested('(', 100, 'A1')}`).formula, null);
  assert.notEqual(inExcel(`=${'-'.repeat(100)}A1`).formula, null);
});

test('an ARRAYFORMULA within a formula is written to Excel as parentheses', () => {
  assert.equal(inExcel('=ARRAYFORMULA(A1:A3*2)').formula, 'A1:A3*2');
  assert.equal(inExcel('=SUM(ARRAYFORMULA(A1:A3*2))').formula, 'SUM((A1:A3*2))');
  assert.equal(inExcel('=2*ARRAYFORMULA(A1+1)').formula, '2*(A1+1)');
});

test('a formula reads as deep as its parentheses and operators together go to 255', () => {
  const comesTo = (formula: string): unknown => withSheet([[`=${formula}`]], (sheet) => sheet.value(0, 0)?.kind);
  assert.equal(comesTo(nested('(', 255, '1')), 'number');
  assert.equal(comesTo(nested('(', 256, '1')), 'error');
  // Each pair of parentheses around a sum of its own: the sums are not one deeper than the pairs.
  assert.equal(comesTo(nested('(', 200, '1', '+1)')), 'number');
  assert.equal(comesTo(nested('(', 200, `1${'+1'.repeat(60)}`)), 'error');
});

test('a condition, a lookup with wildcards and SEARCH take a pattern of 255 characters', () => {
  const calls = ['COUNTIF(A2:A3,A1)', 'SUMIFS(B2:B3,A2:A3,A1)', 'COUNTIFS(A2:A3,"<>"&A1)', 'MATCH(A1,A2:A3,0)', 'VLOOKUP(A1,A2:B3,2,FALSE)', 'XMATCH(A1,A2:A3,2)', 'SEARCH(A1,A2)'];
  const answers = (length: number, asked: string[]) =>
    withSheet([[x(length), '', ...asked.map((call) => `=${call}`)], [x(300), '1'], [x(length), '2']], (sheet) => asked.map((_, i) => sheet.value(0, 2 + i)));
  for (const [i, answer] of answers(255, calls).entries()) assert.notEqual(answer?.kind, 'error', calls[i]);
  for (const [i, answer] of answers(256, calls).entries()) assert.deepEqual(answer, VALUE_ERROR, calls[i]);
  // These look for the text itself, however long.
  const itself = ['XMATCH(A1,A2:A3)', 'XLOOKUP(A1,A2:A3,B2:B3)', 'FIND(A1,A2)', 'LEN(SUBSTITUTE(A2,A1,""))'];
  assert.deepEqual(answers(256, itself), [2, 2, 1, 44].map((value) => ({ kind: 'number', value })));
});

test('why a condition or a lookup is an error is told by what the function met first', () => {
  const cause = (formula: string, a1 = '1') => withSheet([[a1, '', `=${formula}`], ['2', '5'], ['3', '6']], (sheet) => sheet.cause(0, 2));
  assert.deepEqual(cause('COUNTIFS(A1:A3,1,A1:A2,1)'), { kind: 'rangesOfDifferentSizes', function: 'COUNTIFS' });
  assert.deepEqual(cause('COUNTUNIQUEIFS(B1:B3,A1:A2,1)'), { kind: 'rangesOfDifferentSizes', function: 'COUNTUNIQUEIFS' });
  assert.deepEqual(cause('MATCH(9,A1:A3,0)'), { kind: 'lookupFindsNothing', function: 'MATCH' });
  // The condition too long comes before the range of another size, and a range of two columns is not one to look in.
  assert.equal(cause('COUNTIFS(A1:A3,A1,A1:A2,1)', x(256)), null);
  assert.equal(cause('MATCH(9,A1:B3,0)'), null);
  assert.equal(cause('LOOKUP(0,A1:A3,A1:B3)'), null);
});

test('texts the same for their first 64 characters are ordered by the characters after them', () => {
  const isBefore = (one: string, other: string): unknown => withSheet([[one, other, '=A1<B1']], (sheet) => sheet.value(0, 2));
  const yes = { kind: 'boolean', value: true };
  // As people order them, é comes before z; by its character, after.
  assert.deepEqual(isBefore(`${x(40)}é`, `${x(40)}z`), yes);
  assert.deepEqual(isBefore(`${x(70)}z`, `${x(70)}é`), yes);
  // A sort goes by the same order.
  const sorted = withSheet([[`${x(70)}é`, '=INDEX(SORT(A1:A3),2)'], [`${x(70)}z`], [`${x(70)}a`]], (sheet) => sheet.value(0, 1));
  assert.deepEqual(sorted, { kind: 'text', value: `${x(70)}z` });
});
