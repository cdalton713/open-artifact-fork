import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Dataset, LoadFailure, LoadResult, PollClock, ToolCall } from '@openartifactsai/data-core';
import { connectorMissing, connectorReauthenticationRequired } from '../src/data/queries.ts';
import { createLiveDatasetStore } from '../src/data/query-store.ts';
import { createRereadAllowance } from '../src/data/sheet-rereads.ts';

const clock: PollClock = { now: () => 0, sleep: () => new Promise<void>(() => undefined), random: () => 0 };

async function flush(): Promise<void> {
  for (let index = 0; index < 20; index++) await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function source(id: string, tool = 'run', args = '{}'): Dataset {
  return {
    id,
    title: id,
    description: '',
    source: { kind: 'query', call: true, connector: 'sales', tool, args },
    staleAfterHours: null,
    updated: null,
  } as unknown as Dataset;
}

const sheetArgs = JSON.stringify({ action: 'call', name: 'read', url: 'https://example.com/s/1', args: { kind: 'readCells', sheet: 'Plan', range: 'A1:B2' } });
const sheet = (id: string): Dataset => source(id, 'Artifact', sheetArgs);

const ok = (n = 1): LoadResult => ({ ok: true, table: { columns: ['n'], rows: [{ n }] }, ms: 1 });
const failed = (extra: Partial<LoadFailure> = {}): LoadResult => ({ ok: false, kind: 'failed', message: 'It broke.', ...extra });
const noAccess = failed({ message: 'You need access to the sheet behind these numbers.', wording: { code: 'sheetNoAccess' } });
const reauth = connectorReauthenticationRequired('sales');

/** A store whose loads wait to be answered by the test, in the order they went out. */
function heldStore() {
  let time = 1000;
  let shownAside = false;
  const waiting: { id: string; answer: (result: LoadResult) => void }[] = [];
  const loads: string[] = [];
  const store = createLiveDatasetStore({
    load: (dataset) =>
      new Promise<LoadResult>((answer) => {
        loads.push(dataset.id);
        waiting.push({ id: dataset.id, answer });
      }),
    clock,
    now: () => time,
    aside: () => shownAside,
  });
  return {
    store,
    showAside: (on: boolean) => (shownAside = on),
    loads,
    wait: (ms: number) => (time += ms),
    async answer(result: LoadResult, id?: string): Promise<void> {
      const at = id === undefined ? 0 : waiting.findIndex((load) => load.id === id);
      const [load] = waiting.splice(at, 1);
      assert.ok(load !== undefined, 'no load is waiting');
      load.answer(result);
      await flush();
    },
  };
}

const wordingOf = (store: ReturnType<typeof heldStore>['store'], id: string): string | undefined => {
  const run = store.get(id);
  return run.status === 'ok' || run.status === 'idle' || run.status === 'running' ? undefined : run.wording?.code;
};

describe('loads the reader asked for', () => {
  it('loads once more, once for the connector, when asked during a load that ends without its connection', async () => {
    const { store, loads, answer } = heldStore();
    store.sync([source('a'), source('b')]);
    await flush();
    await answer(reauth, 'a');
    await answer(reauth, 'b');
    store.nudge(1_000_000);
    await flush();
    assert.equal(loads.length, 4);
    // Both are loading over their failure when the reader asks.
    store.retry('sales', undefined, true);
    await answer(reauth, 'a');
    assert.equal(loads.length, 5);
    await answer(reauth, 'a');
    await answer(reauth, 'b');
    await store.settled();
    assert.equal(loads.length, 5);
    assert.equal(wordingOf(store, 'a'), 'stillApart');
    assert.equal(wordingOf(store, 'b'), 'stillApart');
  });

  it('does not load again for a retry nobody asked for, or when the connection came', async () => {
    const { store, loads, answer } = heldStore();
    store.sync([source('a')]);
    await flush();
    await answer(reauth);
    store.retry('sales');
    await flush();
    store.retry('sales');
    await answer(reauth);
    await store.settled();
    assert.equal(loads.length, 2);
    store.retry('sales', undefined, true);
    await flush();
    store.retry('sales', undefined, true);
    await answer(ok());
    await store.settled();
    assert.equal(loads.length, 3);
  });

  it('says who can connect it once a reconnect or an add is tried again and still fails, whoever tried it', async () => {
    for (const failure of [reauth, connectorMissing('sales')]) {
      const { store, answer } = heldStore();
      store.sync([source('a')]);
      await flush();
      await answer(failure);
      assert.equal(wordingOf(store, 'a'), 'couldnt');
      for (const again of [() => store.refresh(source('a')), () => store.retry('sales', undefined, true)]) {
        again();
        await flush();
        await answer(failure);
        assert.equal(wordingOf(store, 'a'), 'stillApart');
      }
      store.retry('sales');
      await flush();
      await answer(failure);
      assert.equal(wordingOf(store, 'a'), 'stillApart');
    }
  });
});

describe('reading Sheets again', () => {
  async function loaded(first: LoadResult, dataset = sheet('s')) {
    const held = heldStore();
    held.store.sync([dataset]);
    await flush();
    await held.answer(first);
    return held;
  }

  it('reads an answer older than the interval, loading over it', async () => {
    const { store, loads, answer, wait } = await loaded(ok(1));
    const before = store.get('s');
    wait(999);
    store.rereadSheets(1000);
    await flush();
    assert.equal(loads.length, 1);
    wait(1);
    store.rereadSheets(1000);
    await flush();
    assert.equal(loads.length, 2);
    assert.deepEqual(store.get('s'), { status: 'running', startedAt: 2000, prev: before });
    assert.equal(store.retrying('s'), false);
    await answer(ok(2));
    const after = store.get('s');
    assert.ok(after.status === 'ok');
    assert.equal(after.at, 2000);
    assert.deepEqual(after.table?.rows, [{ n: 2 }]);
  });

  it('keeps a good answer and its time when the read fails in passing, and does not retry', async () => {
    for (const passing of [{ busy: true }, { crowded: true as const }, { unanswered: true }, { timedOut: true }]) {
      const { store, loads, answer } = await loaded(ok());
      const before = store.get('s');
      store.rereadSheets(0);
      await flush();
      await answer(failed(passing));
      await store.settled();
      assert.equal(store.get('s'), before);
      assert.equal(loads.length, 2);
    }
  });

  it('shows a lasting failure over the kept answer, and leaves a run that fails the same way as it is', async () => {
    const { store, answer } = await loaded(ok());
    store.rereadSheets(0);
    await flush();
    await answer(noAccess);
    const shown = store.get('s');
    assert.ok(shown.status === 'failed');
    assert.equal(shown.kept?.status, 'ok');
    const version = store.version();
    store.rereadSheets(0);
    await flush();
    assert.equal(store.retrying('s'), true);
    await answer(noAccess);
    assert.equal(store.get('s'), shown);
    assert.equal(store.version(), version);
    assert.equal(store.retrying('s'), false);
  });

  it('shows a load asked for while a failure is read again as running at once', async () => {
    const { store, loads, answer } = await loaded(noAccess);
    store.rereadSheets(0);
    await flush();
    assert.equal(store.get('s').status, 'failed');
    store.refresh(sheet('s'));
    assert.equal(store.get('s').status, 'running');
    await flush();
    await answer(ok(2));
    await answer(ok(3));
    assert.equal(loads.length, 3);
    const run = store.get('s');
    assert.ok(run.status === 'ok');
    assert.deepEqual(run.table?.rows, [{ n: 3 }]);
  });

  it('leaves alone other queries, fresh answers and failures nobody can retry', async () => {
    for (const [first, dataset] of [
      [ok(), source('s')],
      [failed({ kind: 'declined' }), sheet('s')],
      [reauth, sheet('s')],
    ] as [LoadResult, Dataset][]) {
      const { store, loads } = await loaded(first, dataset);
      store.rereadSheets(0);
      await flush();
      assert.equal(loads.length, 1);
    }
  });

  it('waits while a draft or an earlier version is shown', async () => {
    const { store, loads, showAside } = await loaded(ok(1));
    showAside(true);
    store.rereadSheets(0);
    await flush();
    assert.equal(loads.length, 1);
    showAside(false);
    store.rereadSheets(0);
    await flush();
    assert.equal(loads.length, 2);
  });

  it('reads none when the calls together would pass the hour\u2019s hundred', async () => {
    const calls = (n: number): ToolCall[] => [{ tool: 'Artifact', n, ms: 1, ok: true, got: { kind: 'rows', rows: 1 } } as unknown as ToolCall];
    const held = heldStore();
    held.store.sync([sheet('a'), sheet('b')]);
    await flush();
    await held.answer({ ...ok(), calls: calls(50) } as LoadResult);
    await held.answer({ ...ok(), calls: calls(51) } as LoadResult);
    held.store.rereadSheets(0);
    await flush();
    assert.equal(held.loads.length, 2);
  });

  it('counts a rolling hour: a hundred calls, not one more, and they free up an hour later', () => {
    const allow = createRereadAllowance();
    assert.equal(allow(101, 0), false);
    assert.equal(allow(60, 0), true);
    assert.equal(allow(41, 1), false);
    assert.equal(allow(40, 1), true);
    assert.equal(allow(1, 3_599_999), false);
    assert.equal(allow(60, 3_600_000), true);
    assert.equal(allow(1, 3_600_000), false);
    assert.equal(allow(40, 3_600_001), true);
  });

  it('tries a sheet it had no access to on a retry that names no connector', async () => {
    const { store, loads } = await loaded(noAccess);
    store.retry();
    await flush();
    assert.equal(loads.length, 2);
  });
});
