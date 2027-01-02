/** Edits that waited in a tab when it was deleted: handed over, kept in the log, and sent again once the tab is back. */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { blockText, parseMarkdown } from '@openartifactsai/docs-core';
import { proposeOnce } from '../src/offline/propose-once.ts';
import { leftBehind } from '../src/sync/left-behind.ts';
import { docToPage } from '../src/sync/page.ts';
import { textOfOps } from '../src/sync/tab-sync.ts';
import { duplicateMembers, mintedTab } from '../src/tabs/members.ts';
import type { DiskDoc } from '@openartifactsai/docs-core';
import type { DocCallAnswer, DocSessionResponse, DocTabResponse } from '@openartifactsai/runtime/doc-api';
import { type WalEntry, memoryWalStore, othersEdits, TabWal } from '../src/sync/wal.ts';
import { type DocServer, type Page, startDocServer, texts } from './harness.ts';

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));

function type(page: Page, line: number, words: string): void {
  const doc = docToPage(page.sync.shadow);
  const node = doc.content![line]!;
  node.content = [{ type: 'text', text: `${(node.content ?? []).map(part => part.text ?? '').join('')}${words}` }];
  page.sync.editPage(doc);
}

describe('a tab deleted while edits made in it waited', () => {
  let doc: DocServer;
  before(async () => {
    doc = await startDocServer('Notes\n\nShip it soon', ['Second tab']);
  });
  after(() => doc.stop());

  it('hands them over with the tab they were made on, and sends them if the tab comes back', async () => {
    const store = memoryWalStore();
    let cut = false;
    const page = await doc.open('mine', {
      wal: sess => new TabWal({ store, doc: 'd', tab: doc.tab, life: `${sess}~a` }),
      transport: base => ({
        ...base,
        call: request => (cut ? Promise.reject(new TypeError('fetch failed')) : base.call(request)),
        read: tab => (cut ? Promise.reject(new TypeError('fetch failed')) : base.read(tab)),
      }),
    });
    const known = (await doc.post<{ rev: number }>('_api/doc/read', { tab: doc.tab })).rev;
    cut = true;
    type(page, 1, ' enough');
    await wait(30);
    assert.deepEqual((await store.kept('d')).map(({ tab }) => tab), [doc.tab]);

    const { edits, wal, offline, rev } = page.sync.leave();
    assert.deepEqual({ offline, rev }, { offline: true, rev: known });
    assert.equal(page.sync.shadow.blocks.length, 2);
    const left = leftBehind(edits, { sess: 'me', next: 1 }, textOfOps);
    assert.deepEqual(left.blocks.map(blockText), ['Ship it soon enough']);

    wal!.setAside();
    await wal!.flushed(1000);
    wal!.close();
    assert.deepEqual(await store.kept('d'), [], 'nothing is left to put in another tab');
    assert.equal(store.all().length, 1);

    const back = await doc.open('later', { wal: sess => new TabWal({ store, doc: 'd', tab: doc.tab, life: `${sess}~b` }) });
    await doc.settle(back);
    assert.deepEqual(texts(back.sync.shadow), ['Notes', 'Ship it soon enough']);
    await wait(10);
    assert.equal(store.all().length, 0);
  });

  it('keeps the name of the tab they are being put in for the page that goes on from there', async () => {
    const store = memoryWalStore();
    const alive = new Set<string>();
    const lives = { hold: (life: string) => (alive.add(life), () => void alive.delete(life)), alive: async () => new Set(alive) };
    const first = new TabWal({ store, doc: 'd', tab: 'one', life: 'a', lives });
    first.append([{ op: 'set' }]);
    first.append([{ op: 'delete' }]);
    first.goesInto('From a deleted tab');
    assert.equal(await first.waits(), true);
    first.close();

    const next = new TabWal({ store, doc: 'd', tab: 'one', life: 'b', lives });
    assert.deepEqual((await next.recover()).map(({ into }) => into), ['From a deleted tab', 'From a deleted tab']);
    assert.equal(await first.waits(), false, 'another took them over');
    assert.equal(await next.waits(), true);
  });

  it('lists the edits kept for a doc, and forgets them when asked', async () => {
    const store = memoryWalStore();
    const entry = (tab: string, life: string, more: Partial<WalEntry> = {}): WalEntry => ({ doc: 'd', tab, life, seq: 1, at: Date.now(), ops: [{ op: 'set' }], ...more });
    await store.put([entry('one', 'a'), entry('one', 'b'), entry('two', 'a', { aside: true }), { ...entry('three', 'a'), doc: 'other' }]);
    assert.deepEqual(await store.kept('d'), [{ tab: 'one', life: 'a', seq: 1 }, { tab: 'one', life: 'b', seq: 1 }]);
    const wal = new TabWal({ store, doc: 'd', tab: 'one', life: 'c' });
    await wal.recover();
    wal.forget();
    await wal.flushed(1000);
    assert.deepEqual(store.all().map(item => item.tab), ['two', 'three']);
  });

  it('tells what open pages keep from what closed ones left', () => {
    const kept = [{ tab: 'one', life: 'mine', seq: 1 }, { tab: 'one', life: 'open', seq: 3 }, { tab: 'two', life: 'gone', seq: 1 }, { tab: 'two', life: 'gone', seq: 2 }];
    assert.deepEqual(othersEdits(kept, new Set(['mine']), new Set(['mine', 'open'])), { open: ['open 3'], left: ['two'] });
  });
});

describe('a page closed while edits made in it waited', () => {
  let doc: DocServer;
  before(async () => {
    doc = await startDocServer('Notes\n\nShip it soon');
  });
  after(() => doc.stop());

  it('leaves them to a page that is open, once that has nothing of its own under way', async () => {
    const store = memoryWalStore();
    const alive = new Set<string>();
    const lives = { hold: (life: string) => (alive.add(life), () => void alive.delete(life)), alive: async () => new Set(alive) };
    let cut = false;
    const page = await doc.open('closed', {
      wal: sess => new TabWal({ store, doc: 'd', tab: doc.tab, life: `${sess}~a`, lives }),
      transport: base => ({ ...base, call: request => (cut ? Promise.reject(new TypeError('fetch failed')) : base.call(request)) }),
    });
    const other = await doc.open('open', { wal: sess => new TabWal({ store, doc: 'd', tab: doc.tab, life: `${sess}~b`, lives }) });
    cut = true;
    type(page, 1, ' enough');
    await wait(30);
    other.sync.takeLeft();
    await wait(30);
    assert.deepEqual(texts(other.sync.shadow), ['Notes', 'Ship it soon'], 'an open page keeps its own');

    page.sync.stop();
    other.sync.takeLeft();
    await wait(30);
    await doc.settle(other);
    assert.deepEqual(texts(other.sync.shadow), ['Notes', 'Ship it soon enough']);
    await wait(10);
    assert.equal(store.all().length, 0);
  });

  it('writes nothing more to the log once closed, though a read it asked for is answered then', async () => {
    const store = memoryWalStore();
    let cut = false;
    let answer: (() => void) | undefined;
    const page = await doc.open('reading', {
      wal: sess => new TabWal({ store, doc: 'd', tab: doc.tab, life: `${sess}~a` }),
      transport: base => ({
        ...base,
        call: request => (cut ? Promise.reject(new TypeError('fetch failed')) : base.call(request)),
        read: async tab => {
          if (cut) await new Promise<void>(done => (answer = done));
          return base.read(tab);
        },
      }),
    });
    cut = true;
    type(page, 0, ' for today');
    while (!answer) await wait(5);
    page.sync.stop();
    await store.remove(store.all().map(({ doc: kept, tab, life, seq }) => [kept, tab, life, seq]));
    answer();
    await wait(60);
    assert.deepEqual(store.all(), [], 'what another page took over is not put back');
  });

  it('still says which words the server refused, if it is closed before the tab is read again', async () => {
    let refuse = false;
    let answer: (() => void) | undefined;
    const said: string[] = [];
    const page = await doc.open('refused', {
      transport: base => ({
        ...base,
        call: async request => (refuse ? { verdict: 'deny', reason: 'locked', detail: 'The doc is locked.' } : base.call(request)),
        read: async tab => {
          if (refuse) await new Promise<void>(done => (answer = done));
          return base.read(tab);
        },
      }),
      onUnsaved: words => said.push(words),
    });
    refuse = true;
    type(page, 0, ' for today');
    while (!answer) await wait(5);
    page.sync.stop();
    answer();
    await wait(60);
    assert.deepEqual(said, ['for today']);
  });
});

describe('what was proposed in a deleted tab', () => {
  let doc: DocServer;
  before(async () => {
    doc = await startDocServer('');
  });
  after(() => doc.stop());

  it('is proposed in the new tab once, though a page closed before it was sent', async () => {
    const store = memoryWalStore();
    let n = 0;
    const blocks = parseMarkdown('Ship it soon\n\nAnd tell them', { take: () => `x.${++n}` });
    let cut = false;
    const open = (label: string) =>
      doc.open(label, {
        wal: sess => new TabWal({ store, doc: 'd', tab: doc.tab, life: `${sess}~${label}` }),
        transport: base => ({ ...base, call: request => (cut ? Promise.reject(new TypeError('fetch failed')) : base.call(request)) }),
      });
    const closed = await open('closed');
    cut = true;
    void proposeOnce(closed.sync, blocks);
    await wait(30);
    assert.ok(store.all().length);
    closed.sync.stop();
    cut = false;

    const next = await open('next');
    await proposeOnce(next.sync, blocks);
    await proposeOnce(next.sync, blocks);
    assert.deepEqual((await doc.serverTexts()).filter(Boolean), ['Ship it soon', 'And tell them']);
  });
});

describe('a tab the page itself had made', () => {
  let doc: DocServer;
  before(async () => {
    doc = await startDocServer('# Trip\n\nThe fee is 100 dollars.\n\nBring the red folder.\n\nThe end.');
  });
  after(() => doc.stop());

  it('takes what is typed in it where it was typed, on the page and on the server', async () => {
    const page = await doc.open('mine');
    const { project } = await doc.post<DocSessionResponse>('_api/doc/session', { client: page.name });
    const source = await doc.post<DocTabResponse>('_api/doc/read', { tab: doc.tab });
    const { members } = duplicateMembers(project.files, doc.tab, source.doc as unknown as DiskDoc)!;
    const answer = await doc.post<DocCallAnswer & Record<string, unknown>>('_api/doc/call', { client: page.name, sess: page.session.sess, opId: 'copy.1', batch: members });
    const copy = mintedTab(answer)!;
    const listed = await doc.post<DocSessionResponse>('_api/doc/session', { client: 'another' });
    doc.tabs.push({ tab: copy, node: listed.project.files.find(({ id }) => id === copy)!.content.id });

    const open = await doc.open('copy', { tab: copy, alongside: page });
    for (const letter of ' And a pen.') type(open, 2, letter);
    await open.sync.settled();
    const want = ['Trip', 'The fee is 100 dollars.', 'Bring the red folder. And a pen.', 'The end.'];
    assert.deepEqual(texts(open.sync.shadow), want);
    assert.deepEqual(await doc.textsOf(copy), want);
    await open.stop();
    await page.stop();
  });
});
