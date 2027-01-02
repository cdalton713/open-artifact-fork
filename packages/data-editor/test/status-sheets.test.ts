import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Dataset, DatasetRun, FailedRun, LoadWording } from '@openartifactsai/data-core';
import { describeLoadFailure, getDashboardNotice, getDatasetNotice } from '../src/data/status.ts';

function source(id: string, url = 'https://example.com/s/1'): Dataset {
  const args = JSON.stringify({ action: 'call', name: 'read', url, args: { kind: 'readCells', sheet: 'Plan', range: 'A1:B2' } });
  return {
    id,
    title: id,
    description: '',
    source: { kind: 'query', call: true, connector: 'files', tool: 'Artifact', args },
    staleAfterHours: null,
    updated: null,
  } as unknown as Dataset;
}

const other = (id: string): Dataset =>
  ({ ...source(id), source: { kind: 'query', call: true, connector: 'sales', tool: 'run', args: '{}' } }) as unknown as Dataset;

const failure = (wording: LoadWording, status: FailedRun['status'] = 'failed'): FailedRun => ({
  status,
  message: describeLoadFailure({ message: '', wording }),
  wording,
  at: 0,
});

const noAccess = failure({ code: 'sheetNoAccess' });
const gone = failure({ code: 'sheetTabGone', name: 'Plan' });
const running = (prev: FailedRun | null): DatasetRun => ({ status: 'running', startedAt: 0, prev });
const runsOf = (runs: Record<string, DatasetRun>) => (id: string) => runs[id] ?? ({ status: 'idle' } as DatasetRun);

describe('what a Sheet source that failed says', () => {
  it('gives only the sentence and a retry, with nothing quoted and no one to ask', () => {
    for (const wording of [
      { code: 'columnGone' },
      { code: 'toolUnavailable', connector: 'files' },
      { code: 'sheetTabGone', name: 'Plan' },
      { code: 'sheetTooBig' },
    ] as LoadWording[]) {
      const run = failure(wording);
      assert.deepEqual(getDatasetNotice(source('a'), { ...run, quoted: true } as DatasetRun), { text: run.message, retry: 'refresh' });
    }
  });

  it('links the sheet to ask for access to, and offers a retry only without one', () => {
    for (const url of ['https://example.com/s/1', 'http://localhost:4000/s/1'])
      assert.deepEqual(getDatasetNotice(source('a', url), noAccess), { text: noAccess.message, sheetUrl: url });
    for (const url of ['open-artifacts://local/abc', '/shared/sheets/plan', '../plan'])
      assert.deepEqual(getDatasetNotice(source('a', url), noAccess), { text: noAccess.message, retry: 'refresh' });
  });

  it('says it on the dashboard when nothing but sheet access stops the sources', () => {
    const datasets = [source('a'), source('b', 'https://example.com/s/2')];
    assert.deepEqual(getDashboardNotice(datasets, runsOf({ a: noAccess, b: noAccess })), {
      text: noAccess.message,
      quiet: true,
      sheetUrl: 'https://example.com/s/1',
    });
    const unlinked = [source('a', 'open-artifacts://local/abc')];
    assert.deepEqual(getDashboardNotice(unlinked, runsOf({ a: noAccess })), { text: noAccess.message });
    const mixed = getDashboardNotice(datasets, runsOf({ a: noAccess, b: gone }));
    assert.equal(mixed?.text, '2 sources didn\u2019t load.');
    assert.equal(mixed?.sheetUrl, undefined);
  });

  it('keeps a source that is loading again over its failure in the notice', () => {
    const datasets = [source('a'), source('b')];
    const notice = getDashboardNotice(datasets, runsOf({ a: running(gone), b: gone }));
    assert.deepEqual(notice?.failed, datasets);
    assert.deepEqual(notice?.ask, datasets);
    assert.equal(getDashboardNotice(datasets, runsOf({ a: running(null) })), null);
  });

  it('words one connector by the source still waiting, then the one tried twice, then the first', () => {
    const datasets = [other('a'), other('b'), other('c')];
    const couldnt = failure({ code: 'couldnt', connector: 'sales' }, 'reauth');
    const apart = failure({ code: 'stillApart', connector: 'sales' }, 'reauth');
    const held = failure({ code: 'heldBack', connector: 'sales' }, 'connect');
    assert.equal(getDashboardNotice(datasets, runsOf({ a: couldnt, b: apart, c: held }))?.text, held.message);
    assert.equal(getDashboardNotice(datasets, runsOf({ a: couldnt, b: apart }))?.text, apart.message);
    assert.equal(getDashboardNotice(datasets, runsOf({ a: couldnt }))?.text, couldnt.message);
  });
});
