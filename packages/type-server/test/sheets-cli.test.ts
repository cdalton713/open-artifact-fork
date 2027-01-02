/**
 * A Sheet's commands on a folder, as an agent runs them: what they refuse and how they say so, what an export says is
 * left out, and an Excel file uploaded on the open page for the agent that waits. The store under them is in
 * sheets-store.test.ts, the calls through a running server in sheets-agent-calls.test.ts.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { TypeServer } from '../src/index.ts';
import { cliJson, runCli, serveCli, useOwnState, type CliAnswer } from './cli-fixture.ts';

interface Reading {
  revision: number;
  namedRanges: unknown;
  defaults: unknown;
  limits: unknown;
  rows: Record<string, unknown[]>;
}

const edits = (base: number, list: unknown[]): string => JSON.stringify({ kind: 'applyEdits', base, edits: list });
const writeCells = (topLeft: string, rows: unknown[][]): unknown => ({ kind: 'writeCells', sheet: 'Sheet1', topLeft, rows });
const cellsAt = (range: string): string => JSON.stringify({ kind: 'readCells', sheet: 'Sheet1', range });
const refusalOf = (out: CliAnswer): string => (JSON.parse(out.stderr) as { data: { refusal: string } }).data.refusal;

describe('sheets commands', () => {
  let dir: string;
  const folder = async (name: string): Promise<string> => {
    const root = join(dir, name);
    await mkdir(root, { recursive: true });
    return root;
  };

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-sheets-cli-'));
    useOwnState(dir);
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it('refuses a read of a folder with no Sheet, and makes none there', async () => {
    const root = await folder('empty');
    const out = await runCli('read', root);
    assert.equal(out.code, 2);
    assert.equal(out.stdout, '');
    assert.equal((JSON.parse(out.stderr) as { error: string }).error, 'NOT_A_SHEET');
    assert.equal(existsSync(join(root, 'sheet')), false);
  });

  it('refuses a stale base, an unknown edit and an unknown key with JSON on stderr, writing nothing', async () => {
    const root = await folder('refused');
    assert.equal((await cliJson('update', root, edits(1, [writeCells('A1', [['Rent', 1200]])]))).revision, 2);
    const stale = await runCli('update', root, edits(1, [{ kind: 'addSheet', name: 'Late' }]));
    assert.equal(stale.code, 1);
    assert.equal(refusalOf(stale), 'baseIsNotTheRevision');
    const unknown = await runCli('update', root, edits(2, [{ kind: 'paintCells', sheet: 'Sheet1' }]));
    assert.equal(unknown.code, 1);
    assert.equal(refusalOf(unknown), 'unreadableEdit');
    const extra = await runCli('update', root, edits(2, [{ kind: 'addSheet', name: 'X', color: 'red' }]));
    assert.equal(extra.code, 1);
    assert.equal((await cliJson('info', root, '--json')).revision, 2);
  });

  // openartifactsai/open-artifacts#17: the page shows a formula with many words of its own to the person before pasting
  // it (toBeShownFirst, and more than 50 such texts refuse); an agent's writeCells shows nothing first.
  it('takes formulas with many words of their own, in any script, and more than 50 of them at once', async () => {
    const root = await folder('orders');
    const summary = '="数据区间 "&TEXT(MIN(A:A),"yyyy-mm-dd")&" 至 "&TEXT(MAX(A:A),"yyyy-mm-dd")&" · 共 "&C1&" 笔订单"';
    const cjk = '=IF(C1>=40,"高毛利核心产品线","常规需优化产品线")';
    const ascii = '=IF(C1>=40,"a high margin core product line","a regular line to optimize")';
    const many = Array.from({ length: 60 }, (_, i) => [`=IF(C1>=40,"第${i + 1}组高毛利核心产品线","常规需优化产品线")`]);
    const out = await cliJson('update', root, edits(1, [
      writeCells('A1', [[{ date: '2026-01-05' }, summary, 42], [{ date: '2026-03-31' }, cjk, null], [null, ascii, null]]),
      writeCells('E1', many),
    ]));
    assert.equal(out.revision, 2);
    assert.deepEqual((await cliJson<Reading>('read', root, cellsAt('B1:B3'))).rows, {
      1: [{ formula: summary, value: '数据区间 2026-01-05 至 2026-03-31 · 共 42 笔订单' }],
      2: [{ formula: cjk, value: '高毛利核心产品线' }],
      3: [{ formula: ascii, value: 'a high margin core product line' }],
    });
    assert.deepEqual((await cliJson<Reading>('read', root, cellsAt('E60'))).rows, { 60: [{ formula: many[59]![0], value: '第60组高毛利核心产品线' }] });
  });

  // Export of a Sheet with protection and defaults says in words what Excel loses, never the engine's codes; and a name
  // whose cells were deleted reads with no range (null), not "#REF!", in readSheets.
  it('names in words what an export loses of a protection and defaults, and gives a name of deleted cells no range', async () => {
    const root = await folder('prices');
    await cliJson('update', root, edits(1, [
      writeCells('A1', [['Item', 'Price'], ['Tea', 4], ['Cake', 6]]),
      { kind: 'setNamedRange', name: 'Prices', range: 'Sheet1!B2:B3' },
      writeCells('D1', [['=SUM(Prices)']]),
      { kind: 'saveAsDefaults', sheet: 'Sheet1', ranges: ['B2:B3'] },
      { kind: 'setLimits', sheet: 'Sheet1', ranges: ['B2:B3'], minimum: 0, maximum: 50 },
      { kind: 'setProtection', sheet: 'Sheet1', protection: { range: 'A1:B1' } },
    ]));
    assert.deepEqual((await cliJson<Reading>('read', root)).namedRanges, [{ name: 'Prices', range: 'Sheet1!B2:B3' }]);
    const read = await cliJson<Reading>('read', root, cellsAt('B2:B3'));
    assert.deepEqual(read.defaults, [{ address: 'B2', default: 4 }, { address: 'B3', default: 6 }]);
    assert.deepEqual(read.limits, [{ ranges: ['B2:B3'], minimum: 0, maximum: 50 }]);
    const { notCarriedOver } = await cliJson<{ notCarriedOver: string[] }>('export', root);
    assert.ok(notCarriedOver.includes('Cells can’t be reset to their defaults.'), JSON.stringify(notCarriedOver));
    assert.ok(notCarriedOver.some((words) => /anyone who opens the file can unlock them/.test(words)), JSON.stringify(notCarriedOver));
    for (const words of notCarriedOver) assert.match(words, /\s/, `an engine code reached the agent: ${words}`);
    const dropPrices = [{ kind: 'deleteColumns', sheet: 'Sheet1', columns: 'B' }];
    const guarded = await runCli('update', root, edits(2, dropPrices));
    assert.equal(guarded.code, 1);
    assert.equal(refusalOf(guarded), 'linesProtected');
    await cliJson('update', root, JSON.stringify({ kind: 'applyEdits', base: 2, edits: dropPrices, changesProtectedCells: true }));
    assert.deepEqual((await cliJson<Reading>('read', root)).namedRanges, [{ name: 'Prices', range: null }]);
  });

  describe('with the Sheet open', () => {
    let server: TypeServer;
    before(async () => {
      ({ server } = await serveCli(dir, ['sheets']));
    });
    after(() => server.stop());

    it('hands an Excel upload to a listening agent, and removes one nobody takes', async () => {
      const root = await folder('import');
      const { url } = await cliJson<{ url: string }>('open', root, '--type', 'sheets', '--json');
      await cliJson('update', root, edits(1, [writeCells('A1', [['Costs'], [24]])]));
      const bytes = readFileSync((await cliJson<{ file: string }>('export', root)).file);
      const upload = async (): Promise<{ path: string; sentToAgent: boolean }> => {
        const response = await fetch(new URL('_api/sheet/import?name=Costs.xlsx', url), { method: 'POST', body: bytes });
        assert.equal(response.status, 200);
        return (await response.json()) as { path: string; sentToAgent: boolean };
      };
      const declined = await upload();
      assert.equal(declined.sentToAgent, false);
      assert.equal(existsSync(join(root, declined.path)), false);

      const waiting = runCli('wait', root, '--timeout', '60');
      const started = Date.now();
      while (!existsSync(join(root, '_agent', 'waiting'))) {
        assert.ok(Date.now() - started < 30_000, 'the agent never began to listen');
        await new Promise((done) => setTimeout(done, 20));
      }
      const taken = await upload();
      assert.equal(taken.sentToAgent, true);
      assert.deepEqual(readFileSync(join(root, taken.path)), bytes);
      const waited = await waiting;
      assert.equal(waited.code, 0, waited.stderr);
      assert.match(waited.stdout, /sheet\/imports\/Costs\.xlsx/);
    });
  });
});
