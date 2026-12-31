/** Edits made while the server can't be reached, joined with what others wrote meanwhile once it can. */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { DocState } from '@openartifactsai/docs-core';
import { docToPage, type PageNode } from '../src/sync/page.ts';
import { changesSince } from '../src/offline/changes.ts';
import { type CaughtUp, type DocTransport, onCaughtUp, type Rejoin } from '../src/sync/tab-sync.ts';
import { memoryWalStore, TabWal } from '../src/sync/wal.ts';
import { type DocServer, type Page, type PageOptions, startDocServer, texts } from './harness.ts';

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
async function until(check: () => boolean | Promise<boolean>, what = 'it'): Promise<void> {
  for (let tries = 0; tries < 200; tries++) {
    if (await check()) return;
    await wait(10);
  }
  assert.fail(`waited for ${what}`);
}

/** A line of the page rewritten: `words` become `others`. */
function change(page: Page, line: number, words: string, others: string, how: { undo?: boolean } = {}): void {
  const doc = docToPage(page.sync.shadow);
  const node = doc.content![line]!;
  const text = (node.content ?? []).map((part: PageNode) => part.text ?? '').join('');
  assert.ok(text.includes(words), `${text}: ${words}`);
  node.content = [{ type: 'text', text: text.replace(words, others) }];
  page.sync.editPage(doc, how);
}
const plain = (doc: DocState, line: number): string => doc.blocks[line]!.inline!.map(item => `${item.suggest ? (item.suggest.op === 'ins' ? '+' : '-') : ''}${'ch' in item ? item.ch : '*'}`).join('');
const versions = (doc: DocState, line: number, id: string): [string, string] => {
  const parts = doc.blocks[line]!.inline!.filter(item => item.suggest?.id === id);
  const of = (op: string) => parts.filter(item => item.suggest!.op === op).map(item => ('ch' in item ? item.ch : '*')).join('');
  return [of('del'), of('ins')];
};

/** A connection that can be cut: calls and reads fail, as a browser without a network does. */
function wire() {
  const state = { cut: false, calls: [] as string[], reads: 0, loseAnswers: false };
  const transport = (base: DocTransport): DocTransport => ({
    ...base,
    call: async request => {
      if (state.cut) throw new TypeError('fetch failed');
      state.calls.push(request.opId);
      const answer = await base.call(request);
      if (state.loseAnswers) throw new TypeError('connection reset');
      return answer;
    },
    read: async tab => {
      if (state.cut || state.loseAnswers) throw new TypeError('fetch failed');
      state.reads++;
      return base.read(tab);
    },
  });
  return { state, transport };
}

describe('a page that could not reach the server for a while', () => {
  let doc: DocServer;
  before(async () => {
    doc = await startDocServer('# Plan\n\nThe fee is 100 dollars a month.\n\nIt starts in May.\n\nThe end.');
  });
  after(() => doc.stop());

  const opened = async (label: string, options: PageOptions = {}) => {
    const { state, transport } = wire();
    const page = await doc.open(label, { transport, ...options });
    const found: Rejoin[] = [];
    (page.sync as unknown as { events: { rejoined(found: Rejoin): void } }).events.rejoined = one => found.push(one);
    return { page, state, found };
  };

  it('adds its edits to what others wrote, without asking', async () => {
    const { page, state, found } = await opened('mine');
    const other = await doc.open('other');
    state.cut = true;
    change(page, 2, 'May', 'June');
    change(other, 1, 'month', 'year');
    await other.sync.settled();
    await wait(30);
    state.cut = false;
    await doc.settle(page, other);
    assert.deepEqual((await doc.serverTexts()).slice(1, 3), ['The fee is 100 dollars a year.', 'It starts in June.']);
    assert.deepEqual(found, []);
    assert.equal(state.calls.length, 1);
    await page.stop();
    await other.stop();
  });

  it('keeps both versions of a place both wrote: the doc’s stands, the page’s is offered, once', async () => {
    const { page, state, found } = await opened('mine');
    const other = await doc.open('other');
    const seen: string[] = [];
    (other.sync as unknown as { events: { shadow(doc: DocState): void } }).events.shadow = shown => seen.push(plain(shown, 1));
    state.cut = true;
    change(page, 1, '100', '130');
    change(other, 1, '100', '120');
    await other.sync.settled();
    await until(() => page.sync.hasLocalChanges);
    state.cut = false;
    await doc.settle(page, other);
    assert.equal(found.length, 1);
    const [clash] = found[0]!.clashes;
    assert.deepEqual([clash!.kind, clash!.mine, clash!.theirs], ['words', '130', '120']);
    assert.ok(found[0]!.to > found[0]!.from);
    for (const side of [page, other]) assert.deepEqual(versions(side.sync.shadow, 1, clash!.suggestion), ['120', '130']);
    assert.equal(seen.length, 1, 'the two versions come in one write');

    // What the page wrote comes back to it, and it goes away again: nothing new to choose.
    await page.reconnect();
    state.cut = true;
    change(page, 3, 'end', 'very end');
    await wait(30);
    state.cut = false;
    await doc.settle(page, other);
    assert.equal(found.length, 1);

    // The person may take their own version.
    page.sync.write([{ op: 'decide', suggestId: clash!.suggestion, verdict: 'accept' }]);
    await doc.settle(page, other);
    assert.equal((await doc.serverTexts())[1], 'The fee is 130 dollars a year.');
    await page.stop();
    await other.stop();
  });

  it('compares the edits a closed page left with the tab they were made on', async () => {
    const store = memoryWalStore();
    const log = (life: string) => (sess: string) => new TabWal({ store, doc: 'd', tab: doc.tab, life: `${sess}~${life}` });
    const { page, state } = await opened('closed', { wal: log('a') });
    change(page, 3, 'very', 'real');
    await doc.settle(page);
    state.cut = true;
    change(page, 1, '130', '99');
    change(page, 2, 'June', 'late June');
    await until(() => store.all().some(entry => entry.base));
    await page.sync.logged();
    await page.stop();

    const other = await doc.open('other');
    change(other, 1, '130', '150');
    await doc.settle(other);
    const next = await opened('opened', { wal: log('b') });
    await until(() => store.all().length === 0);
    await doc.settle(next.page, other);
    assert.deepEqual(next.found.flatMap(({ clashes }) => clashes.map(({ mine, theirs }) => [mine, theirs])), [['99', '150']]);
    assert.deepEqual((await doc.serverTexts())[2], 'It starts in late June.');
    next.page.sync.write([{ op: 'decide', suggestId: next.found[0]!.clashes[0]!.suggestion, verdict: 'withdraw' }]);
    await doc.settle(next.page, other);
    assert.deepEqual((await doc.serverTexts()).slice(1, 4), ['The fee is 150 dollars a year.', 'It starts in late June.', 'The real end.']);
    await next.page.stop();
    await other.stop();
  });

  it('does not make twice, or miss, what landed though no answer came', async () => {
    const { page, state, found } = await opened('mine', { onUnsaved: words => assert.fail(words) });
    let lostUndo = 0;
    (page.sync as unknown as { events: { undoLost(): void } }).events.undoLost = () => lostUndo++;
    state.loseAnswers = true;
    change(page, 3, 'end', 'end, twice');
    await until(async () => (await doc.serverTexts())[3] === 'The real end, twice.');
    state.loseAnswers = false;
    await doc.settle(page);
    assert.equal((await doc.serverTexts())[3], 'The real end, twice.');
    state.loseAnswers = true;
    change(page, 3, ', twice', '', { undo: true });
    await until(async () => (await doc.serverTexts())[3] === 'The real end.');
    state.loseAnswers = false;
    await doc.settle(page);
    assert.deepEqual([page.sync.needsRescue, lostUndo, found], [false, 0, []]);
    assert.deepEqual(texts(page.sync.shadow), await doc.serverTexts());
    await page.stop();
  });

  it('lets go of a choice on a suggestion that changed meanwhile', async () => {
    const { page, state, found } = await opened('mine');
    const other = await doc.open('other');
    const line = page.sync.shadow.blocks[2]!;
    const place = { kind: 'chars', range: [line.inline!.at(-1)!.id, line.inline!.at(-1)!.id] };
    const words = (text: string) => ({ as: 'inline', from: { kind: 'inline', content: [{ type: 'text', text }] } });
    other.sync.write([{ op: 'insert', target: place, side: 'before', with: words(' or later'), suggest: 'sg_one' }]);
    other.sync.write([{ op: 'insert', target: { kind: 'blocks', ids: [line.id] }, side: 'start', with: words('Maybe. '), suggest: 'sg_two' }]);
    await doc.settle(page, other);
    state.cut = true;
    page.sync.write([{ op: 'decide', suggestId: 'sg_one', verdict: 'accept' }]);
    page.sync.write([{ op: 'decide', suggestId: 'sg_two', verdict: 'accept' }]);
    other.sync.write([{ op: 'decide', suggestId: 'sg_one', verdict: 'withdraw' }]);
    await other.sync.settled();
    await wait(30);
    state.cut = false;
    await doc.settle(page, other);
    assert.deepEqual(found.map(({ undecided, clashes }) => [undecided, clashes.length]), [[['sg_one'], 0]]);
    assert.equal((await doc.serverTexts())[2], 'Maybe. It starts in late June.');
    await page.stop();
    await other.stop();
  });

  it('reads nothing in, and sends nothing, while an input method composes', async () => {
    const { page, state } = await opened('mine');
    state.cut = true;
    change(page, 3, 'end', 'last');
    await wait(30);
    page.sync.hold(true);
    state.cut = false;
    const [calls, reads] = [state.calls.length, state.reads];
    await wait(80);
    assert.deepEqual([state.calls.length, state.reads], [calls, reads]);
    page.sync.hold(false);
    await doc.settle(page);
    assert.equal((await doc.serverTexts())[3], 'The real last.');
    await page.stop();
  });

  it('tells the words that find no place, and keeps the rest', async () => {
    const lost: string[] = [];
    const { page, state, found } = await opened('mine', { onUnsaved: words => lost.push(words) });
    const other = await doc.open('other');
    state.cut = true;
    change(page, 2, 'late June', 'early July');
    const gone = docToPage(other.sync.shadow);
    gone.content!.splice(2, 1);
    other.sync.editPage(gone);
    await other.sync.settled();
    await wait(30);
    state.cut = false;
    await doc.settle(page, other);
    assert.deepEqual(lost, []);
    assert.deepEqual(found.flatMap(({ clashes }) => clashes.map(({ kind, mine }) => [kind, mine])), [['line', 'Maybe. It starts in early July.']]);
    assert.deepEqual((await doc.serverTexts())[2], 'Maybe. It starts in early July.');
    await page.stop();
    await other.stop();
  });

  it('takes a choice back before it goes out, with what was typed since left as it is', async () => {
    const store = memoryWalStore();
    const { page, state, found } = await opened('mine', { wal: sess => new TabWal({ store, doc: 'd', tab: doc.tab, life: `${sess}~t` }) });
    const suggested = (id: string, text: string) => {
      const line = page.sync.shadow.blocks.at(-1)!;
      page.sync.write([{ op: 'insert', target: { kind: 'blocks', ids: [line.id] }, side: 'start', with: { as: 'inline', from: { kind: 'inline', content: [{ type: 'text', text }] } }, suggest: id }]);
    };
    suggested('sg_back', 'Once. ');
    await doc.settle(page);
    const before = await doc.serverTexts();
    const chosen = (op: Record<string, unknown>) => op.op === 'decide' && op.suggestId === 'sg_back';
    assert.equal(page.sync.takeBack(chosen), false, 'nothing waits');

    state.cut = true;
    page.sync.write([{ op: 'decide', suggestId: 'sg_back', verdict: 'accept' }]);
    change(page, 0, 'Plan', 'The plan');
    await until(() => page.sync.unreached);
    assert.equal(page.sync.takeBack(chosen), true);
    assert.equal(page.sync.shadow.suggestions?.sg_back !== undefined || JSON.stringify(page.sync.shadow.blocks).includes('sg_back'), true);
    assert.equal(texts(page.sync.shadow)[0], 'The plan');
    await page.sync.logged();
    assert.equal(store.all().some(entry => entry.ops.some(op => op.op === 'decide')), false);
    assert.ok(store.all()[0]!.base, 'the log still knows what the rest was made on');
    state.cut = false;
    await doc.settle(page);
    assert.deepEqual(await doc.serverTexts(), ['The plan', ...before.slice(1)]);
    assert.ok(JSON.stringify(page.sync.shadow.blocks).includes('sg_back'), 'still open');
    assert.deepEqual(found, []);
    page.sync.write([{ op: 'decide', suggestId: 'sg_back', verdict: 'withdraw' }]);
    await doc.settle(page);
    await page.stop();
  });

  it('keeps what it typed in words a suggestion strikes once that is accepted, and tells the words the server refuses again and again', async () => {
    const lost: string[] = [];
    let refuse = false;
    const page = await doc.open('mine', {
      onUnsaved: words => lost.push(words),
      transport: base => ({ ...base, call: async request => (refuse ? ({ verdict: 'deny', reason: 'bad_target' } as never) : base.call(request)) }),
    });
    const other = await doc.open('other');
    const line = page.sync.shadow.blocks[1]!;
    const range = (from: number, to: number) => ({ kind: 'chars', range: [line.inline![from]!.id, line.inline![to]!.id] });
    other.sync.write([{ op: 'replace', target: range(0, 6), with: { as: 'inline', from: { kind: 'inline', content: [{ type: 'text', text: 'A price' }] } }, suggest: 'sg_over' }]);
    await doc.settle(page, other);
    change(page, 1, 'fee', 'monthly fee');
    page.sync.write([{ op: 'decide', suggestId: 'sg_over', verdict: 'accept' }]);
    await doc.settle(page, other);
    assert.match((await doc.serverTexts())[1]!, /monthly/);

    refuse = true;
    change(page, 0, 'plan', 'plan of ours');
    await page.sync.settled();
    assert.deepEqual(lost, ['of ours']);
    await page.stop();
    await other.stop();
  });

  it('tells once what others wrote meanwhile, and nothing of its own', async () => {
    const { page, state } = await opened('mine');
    const other = await doc.open('other');
    const told: CaughtUp[] = [];
    const stop = onCaughtUp(found => told.push(found));
    try {
      state.cut = true;
      change(page, 3, 'last', 'very last');
      change(other, 1, 'dollars', 'euros');
      await other.sync.settled();
      await wait(30);
      state.cut = false;
      await doc.settle(page, other);
      assert.equal(told.length, 1);
      const { added, removed, more } = changesSince(told[0]!);
      assert.deepEqual({ added: added.map(({ was, text }) => [was, text]), removed, more }, { added: [['dollars', 'euros']], removed: [], more: false });

      change(other, 1, 'euros', 'pounds');
      await doc.settle(page, other);
      assert.equal(told.length, 1, 'what comes in with a connection is not told');
    } finally {
      stop();
      await page.stop();
      await other.stop();
    }
  });
});
