import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BIGQUERY_POLL_TOOL,
  createLoaderResultReaders,
  DATABRICKS_POLL_TOOL,
  formatScannedBytes,
  parseBigQueryResult,
  parseGovernedQueryXml,
  readBigQueryResult,
  readDatabricksResult,
  readSheetResult,
  readSnowflakeResult,
  ResultReaderError,
} from '../src/index.ts';
import type { PollAnswer, PollClock, ReaderContext, UnknownRecord } from '../src/index.ts';

const plain = (rows: object[]): object[] => rows.map((row) => ({ ...row }));

function fakeClock(): PollClock {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    random: () => 0.5,
  };
}

function context(answers: PollAnswer[], calls: [string, UnknownRecord][] = []): ReaderContext {
  return {
    args: {},
    stale: () => false,
    clock: fakeClock(),
    call: async (tool, args) => {
      calls.push([tool, args]);
      return answers.shift() ?? { error: 'no more answers' };
    },
  };
}

describe('BigQuery', () => {
  const done = {
    jobComplete: true,
    jobReference: { projectId: 'p', location: 'EU', jobId: 'j1' },
    schema: { fields: [{ name: 'n', type: 'INTEGER' }, { name: 'ok', type: 'BOOLEAN' }, { name: 'name', type: 'STRING' }] },
    rows: [{ f: [{ v: '5' }, { v: 'true' }, { v: 'a' }] }, { f: [{ v: '6' }, { v: 'false' }, { v: null }] }],
    totalRows: '3',
  };

  it('reads rows with their types and marks a cut answer', () => {
    const result = parseBigQueryResult(done);
    assert.ok(result !== null && 'table' in result);
    assert.deepEqual(result.table.columns, ['n', 'ok', 'name']);
    assert.deepEqual(plain(result.table.rows), [
      { n: 5, ok: true, name: 'a' },
      { n: 6, ok: false, name: null },
    ]);
    assert.equal(result.table.cut, 'rows');
    assert.deepEqual(result.table.meta, [{ label: 'Job', value: 'p:EU.j1', type: 'text' }]);
  });

  it('polls a running job until it completes', async () => {
    const calls: [string, UnknownRecord][] = [];
    const answer = await readBigQueryResult(
      { jobComplete: false, jobReference: { jobId: 'j1', location: 'EU' } },
      context([{ value: { jobComplete: false, jobReference: { jobId: 'j1' } } }, { value: { ...done, totalRows: '2' } }], calls),
    );
    assert.ok(answer !== null && 'table' in answer);
    assert.equal(answer.table.rows.length, 2);
    assert.equal(answer.table.cut, undefined);
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.[0], BIGQUERY_POLL_TOOL);
    assert.equal(calls[0]?.[1].jobId, 'j1');
  });

  it('passes on an error the answer carries', async () => {
    const answer = await readBigQueryResult({ error: { message: 'Syntax error' } }, context([]));
    assert.ok(answer !== null && 'error' in answer);
    assert.equal(answer.error, 'Syntax error');
  });
});

describe('Snowflake', () => {
  it('reads a result set', () => {
    const answer = readSnowflakeResult(
      {
        query_id: 'q1',
        result_set: {
          resultSetMetaData: { numRows: 3, rowType: [{ name: 'N', type: 'fixed' }, { name: 'S', type: 'text' }] },
          data: [
            ['1', 'a'],
            ['2', 'b'],
          ],
        },
      },
      context([]),
    );
    assert.ok(answer !== null && !(answer instanceof Promise) && 'table' in answer);
    assert.deepEqual(plain(answer.table.rows), [
      { N: 1, S: 'a' },
      { N: 2, S: 'b' },
    ]);
    assert.equal(answer.table.cut, 'rows');
    assert.equal(answer.table.meta?.[0]?.value, 'q1');
  });

  it('is not read from another shape', () => {
    assert.equal(readSnowflakeResult({ rows: [] }, context([])), null);
  });
});

describe('Databricks', () => {
  const succeeded = {
    statement_id: 's1',
    status: { state: 'SUCCEEDED' },
    manifest: { schema: { columns: [{ name: 'x', type_name: 'INT' }, { name: 'y', type_name: 'STRING' }] }, total_row_count: 1 },
    result: { data_array: [['7', 'seven']] },
  };

  it('polls a pending statement and reads its rows', async () => {
    const calls: [string, UnknownRecord][] = [];
    const answer = await readDatabricksResult({ statement_id: 's1', status: { state: 'PENDING' } }, context([{ value: succeeded }], calls));
    assert.ok(answer !== null && 'table' in answer);
    assert.deepEqual(plain(answer.table.rows), [{ x: 7, y: 'seven' }]);
    assert.deepEqual(calls, [[DATABRICKS_POLL_TOOL, { statement_id: 's1' }]]);
  });

  it('reports a failed statement in its own words', async () => {
    const answer = await readDatabricksResult(
      { statement_id: 's1', status: { state: 'FAILED', error: { message: 'Table not found' } } },
      context([]),
    );
    assert.ok(answer !== null && 'error' in answer);
    assert.match(answer.error, /Table not found/);
  });
});

describe('governed XML', () => {
  it('reads columns and rows', () => {
    const answer = parseGovernedQueryXml(
      '<query_result><results total_rows="1"><column name="n" type="INTEGER"/><column name="s" type="STRING"/>' +
        '<row><field name="n">4</field><field name="s">a &amp; b</field></row></results></query_result>',
    );
    assert.ok(answer !== null && 'table' in answer);
    assert.deepEqual(plain(answer.table.rows), [{ n: 4, s: 'a & b' }]);
  });

  it('reads an error, busy when retryable', () => {
    const answer = parseGovernedQueryXml('<query_result retryable="true"><error>Too many queries</error></query_result>');
    assert.ok(answer !== null && 'error' in answer);
    assert.equal(answer.error, 'Too many queries');
    assert.equal(answer.busy, true);
  });

  it('formats scanned bytes', () => {
    assert.equal(formatScannedBytes('512'), '512 bytes');
    assert.equal(formatScannedBytes('1572864'), '1.5 MB');
  });
});

describe('sheet cells', () => {
  const ctx = context([]);

  it('reads value.rows: the first filled row names the columns, blank rows are skipped', async () => {
    const answer = await readSheetResult(
      {
        value: {
          rows: {
            '1': [null, ''],
            '2': ['Region', { markdown: "'Total" }],
            '3': ["'North", { formula: '=B9*2', value: 12 }],
            '4': ['', null],
            '5': ['South', { formula: '=1/0', error: '#DIV/0!' }],
          },
        },
      },
      ctx,
    );
    assert.ok(answer !== null && 'table' in answer);
    assert.deepEqual(answer.table.columns, ['Region', 'Total']);
    assert.deepEqual(plain(answer.table.rows), [
      { Region: 'North', Total: 12 },
      { Region: 'South', Total: '#DIV/0!' },
    ]);
  });

  it('takes typed fields in order and joins lists', async () => {
    const answer = await readSheetResult(
      {
        rows: {
          '1': ['When', 'Who', 'Amount', 'At'],
          '2': [{ date: '2026-01-02' }, [{ user: 'u1', name: 'Ana' }, { user: 'u2', name: 'Bo' }], { number: 3, shown: '$3' }, { time: '09:30' }],
          '3': [{ dateTime: '2026-01-02T09:30' }, { value: { value: 'deep' } }, { number: 4, error: '#N/A' }, 'x'],
        },
        revision: 4,
      },
      ctx,
    );
    assert.ok(answer !== null && 'table' in answer);
    assert.deepEqual(plain(answer.table.rows), [
      { When: '2026-01-02', Who: 'Ana, Bo', Amount: 3, At: '09:30' },
      { When: '2026-01-02T09:30', Who: 'deep', Amount: 4, At: 'x' },
    ]);
  });

  it('names blank and repeated headers, and pads short rows', async () => {
    const answer = await readSheetResult({ value: { rows: { '1': ['a', '', 'a'], '2': ['x'] } } }, ctx);
    assert.ok(answer !== null && 'table' in answer);
    assert.deepEqual(answer.table.columns, ['a', 'column_2', 'a_']);
    assert.deepEqual(plain(answer.table.rows), [{ a: 'x', column_2: null, a_: null }]);
  });

  it('fails as too slow when the calculation took too long, and declines other shapes', async () => {
    const slow = await readSheetResult({ value: { rows: {}, calculationTookTooLong: true } }, ctx);
    assert.ok(slow !== null && 'error' in slow);
    assert.equal(slow.timedOut, true);
    assert.equal(await readSheetResult({ value: { rows: [] } }, ctx), null);
    assert.equal(await readSheetResult({ rows: { '1': 'a' } }, ctx), null);
    assert.equal(await readSheetResult('rows', ctx), null);
  });

  it('is a loader reader', async () => {
    const readers = createLoaderResultReaders(context([]));
    const rows = await readers.sheet({ value: { rows: { '1': ['n'], '2': [{ number: 1 }] } } });
    assert.deepEqual(rows.columns, ['n']);
    assert.deepEqual(plain(rows.data), [{ n: 1 }]);
    await assert.rejects(readers.sheet({ value: { rows: {}, calculationTookTooLong: true } }), ResultReaderError);
  });
});

describe('sheet columns by name', () => {
  const readers = createLoaderResultReaders(context([]));
  const total = (formula: string, value: number): object => ({ formula, value });
  const sheet = (lines: unknown[][], range = 'A1:H40'): object => ({
    value: { range, rows: Object.fromEntries(lines.map((line, index) => [String(index + 1), line])) },
  });
  const read = async (answer: object, columns: string[], totals?: boolean): Promise<object[]> =>
    plain((await readers.sheet(answer, totals === undefined ? { columns } : { columns, totals })).data);

  it('finds the heading row below a title and brings back only the columns asked for, in the order asked', async () => {
    const answer = sheet([
      ['Orders report'],
      [null],
      ['Note', "'City", 'Units'],
      ['a', 'Oslo', 3],
      ['', '', ''],
      ['b', 'Lima', { number: 4 }],
    ]);
    const rows = await readers.sheet(answer, { columns: ['Units', 'City'] });
    assert.deepEqual(rows.columns, ['Units', 'City']);
    assert.deepEqual(plain(rows.data), [
      { Units: 3, City: 'Oslo' },
      { Units: 4, City: 'Lima' },
    ]);
  });

  it('takes the heading with the most rows under it, the lower of equals, and the topmost of its repeats', async () => {
    const longer = sheet([['City', 'Units'], ['old', 1], [null], ['Units', 'City'], [5, 'Oslo'], [6, 'Lima']]);
    assert.deepEqual(await read(longer, ['City']), [{ City: 'Oslo' }, { City: 'Lima' }]);
    const equal = sheet([['City', 'Units'], ['old', 1], [null], ['Units', 'City'], [5, 'new']]);
    assert.deepEqual(await read(equal, ['City']), [{ City: 'new' }]);
    const repeated = sheet([['City', 'Units'], ['Oslo', 1], ['City', 'Units'], ['Lima', 2]]);
    assert.deepEqual(await read(repeated, ['City']), [{ City: 'Oslo' }, { City: 'Lima' }]);
  });

  it('ends a table where another heading starts in the same stretch of cells', async () => {
    const answer = sheet([
      ['City', 'Units'],
      ['a', 1],
      ['Units', 'City'],
      [2, 'b'],
      [3, 'c'],
    ]);
    assert.deepEqual(await read(answer, ['City']), [{ City: 'b' }, { City: 'c' }]);
  });

  it('takes columns from the one stretch of the heading row that names them all', async () => {
    const answer = sheet([
      ['City', null, 'City', 'Units'],
      ['left', null, 'right', 7],
    ]);
    assert.deepEqual(await read(answer, ['City', 'Units']), [{ City: 'right', Units: 7 }]);
  });

  it('leaves out rows that total their own column, unless totals are kept', async () => {
    const formulas = [
      '=SUM(C2:C3)',
      '= sum( $C$2 : C )',
      '=AVERAGE(C2:C3)',
      '=Count(C2:C3)',
      '=COUNTA(C2:C3)',
      '=MIN(C2:C3)',
      '=MAX(C2:C3)',
      '=SUBTOTAL(109, C2:C3)',
    ];
    for (const formula of formulas) {
      const answer = sheet([['City', 'Units'], ['Oslo', 3], ['All', total(formula, 3)]], 'B1:C3');
      assert.deepEqual(await read(answer, ['City']), [{ City: 'Oslo' }], formula);
      assert.equal((await read(answer, ['City'], true)).length, 2, formula);
    }
    const others = ['=SUM(A2:A3)', '=SUM(C2:D3)', '=SUM(C2:C3)*2', '=SUM(C2,C3)', '=PRODUCT(C2:C3)', 'SUM(C2:C3)', '=SUBTOTAL(C2:C3)'];
    for (const formula of others) {
      const answer = sheet([['City', 'Units'], ['Oslo', 3], ['All', total(formula, 3)]], 'B1:C3');
      assert.equal((await read(answer, ['Units'])).length, 2, formula);
    }
  });

  it('counts columns from where the range starts, past Z', async () => {
    const answer = sheet([['City', 'Units'], ['Oslo', 3], ['All', total('=SUM(AA2:AA3)', 3)]], 'Z1:AA3');
    assert.deepEqual(await read(answer, ['Units']), [{ Units: 3 }]);
  });

  it('fails the load when no row names every column', async () => {
    await assert.rejects(readers.sheet(sheet([['City', 'Units'], ['Oslo', 3]]), { columns: ['City', 'Price'] }), (error) => {
      assert.ok(error instanceof ResultReaderError);
      assert.equal(error.failure.wording?.code, 'columnGone');
      return true;
    });
  });

  it('reads the whole range without a column list', async () => {
    const answer = sheet([['City', 'Units'], ['All', total('=SUM(B2:B3)', 3)]]);
    for (const options of [undefined, {}, { totals: false }]) {
      assert.deepEqual(plain((await readers.sheet(answer, options)).data), [{ City: 'All', Units: 3 }]);
    }
    assert.deepEqual(plain((await readers.sheet(answer, { columns: [] })).data), []);
  });

  it('counts a cell whose formula shows nothing as in use', async () => {
    const answer = sheet([['City', '', 'Units'], ['Oslo', '', total('=SUM(C1:C1)', 3)], ['Rome', null, 4]]);
    assert.deepEqual(plain((await readers.sheet(answer, { columns: ['City'] })).data), [{ City: 'Rome' }]);
  });
});

describe('loader readers', () => {
  it('give rows to a loader, and throw a reader failure', async () => {
    const readers = createLoaderResultReaders(context([]));
    const rows = await readers.snowflake({
      result_set: { resultSetMetaData: { numRows: 1, rowType: [{ name: 'a', type: 'text' }] }, data: [['x']] },
    });
    assert.deepEqual(rows.columns, ['a']);
    assert.equal(rows.truncated, false);
    await assert.rejects(
      readers.databricks({ statement_id: 's', status: { state: 'FAILED', error: { message: 'nope' } } }),
      ResultReaderError,
    );
    await assert.rejects(readers.snowflake({ other: true }));
  });
});
