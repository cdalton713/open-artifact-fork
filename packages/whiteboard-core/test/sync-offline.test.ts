/**
 * Two pages on one board while one of them cannot reach the store: what each
 * typed in the same element is joined, and never written over words the page
 * has not read.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RecoveryWindow, roomLink } from '../src/sync/room-link.ts';
import { textRecovery } from '../src/sync/text-recovery.ts';
import { applyJsonMergePatch } from '../src/json.ts';
import { documentSha256 } from '../src/sync/doc-hash.ts';
import { MAX_OFFLINE_CONFLICTS } from '../src/sync/engine.ts';
import { createLiveBoardDocument, OPEN_TYPING_MS, type LiveBoardDocument } from '../src/sync/live-board.ts';
import type { BoardElement, NoteElement } from '../src/schema.ts';
import { collectionOfPath, type SyncChangeEvent, type SyncDocument, type SyncTimers, type SyncTransport, type SyncWrite } from '../src/sync/transport.ts';

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

class FakeTimers implements SyncTimers {
  time = 1_000_000;
  private nextId = 1;
  private readonly queue = new Map<number, { at: number; callback: () => void }>();
  setTimeout = (callback: () => void, ms: number): number => {
    const id = this.nextId++;
    this.queue.set(id, { at: this.time + Math.max(0, ms), callback });
    return id;
  };
  clearTimeout = (handle: unknown): void => void this.queue.delete(handle as number);
  now = (): number => this.time;
  random = (): number => 0;
  async advance(ms: number): Promise<void> {
    const target = this.time + ms;
    await settle();
    for (;;) {
      const next = [...this.queue].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (next === undefined) break;
      this.queue.delete(next[0]);
      this.time = Math.max(this.time, next[1].at);
      next[1].callback();
      await settle();
    }
    this.time = target;
    await settle();
  }
}

type Stored = Record<string, unknown>;

/** A store one page writes to; `others` changes it as someone else does. */
class Store implements SyncTransport {
  readonly docs = new Map<string, Stored>();
  readonly batches: SyncWrite[][] = [];
  private listener: ((event: SyncChangeEvent) => void) | undefined;
  /** `refused`: writes do not arrive. `unanswered`: they are stored, but the answer is lost. */
  network: 'up' | 'refused' | 'unanswered' = 'up';
  /** Runs just before each write to the note is looked at. */
  beforeWrite: (() => void) | undefined;

  constructor(docs: Record<string, Stored>) {
    for (const [path, data] of Object.entries(docs)) this.docs.set(path, structuredClone(data));
  }

  async get(path: string): Promise<Stored | null> {
    return structuredClone(this.docs.get(path) ?? null);
  }

  async list(collection: string): Promise<SyncDocument[]> {
    return [...this.docs].filter(([path]) => collectionOfPath(path) === collection).map(([path, data]) => ({ path, data: structuredClone(data) }));
  }

  async write(writes: SyncWrite[]): Promise<void> {
    if (this.network === 'refused') throw Object.assign(new Error('offline'), { code: 'unavailable' });
    if (writes.some((write) => write.path === 'elements/n1')) this.beforeWrite?.();
    this.batches.push(structuredClone(writes));
    for (const write of writes) {
      const now = this.docs.get(write.path);
      if (write.ifMatch !== undefined && (now === undefined ? null : documentSha256(now)) !== write.ifMatch) throw Object.assign(new Error('changed'), { code: 'conflict' });
    }
    for (const write of writes) {
      if (write.op === 'delete') this.docs.delete(write.path);
      else this.docs.set(write.path, structuredClone(write.op === 'set' ? write.data : applyJsonMergePatch(this.docs.get(write.path), write.patch)));
    }
    if (this.network === 'unanswered') throw Object.assign(new Error('timed out'), { code: 'unavailable' });
  }

  onChange(listener: (event: SyncChangeEvent) => void): () => void {
    this.listener = listener;
    return () => (this.listener = undefined);
  }

  /** The batches that wrote the note. */
  noteWrites(): SyncWrite[][] {
    return this.batches.filter((batch) => batch.some((write) => write.path === 'elements/n1'));
  }

  /** Someone else changes a document; `heard` is whether this page's stream says so. */
  others(path: string, patch: Stored, heard = true): void {
    const next = applyJsonMergePatch(this.docs.get(path), patch) as Stored;
    this.docs.set(path, next);
    if (heard) this.listener?.({ changes: { [path]: structuredClone(next) } });
  }
}

const seed = (text = 'Buy milk'): Record<string, Stored> => ({
  'board/meta': { v: 1, title: 'Trip', order: ['n1'] },
  'elements/n1': { type: 'note', x: 0, y: 0, w: 200, h: 200, text, color: '#ffe8a3' },
});

async function open(store: Store, connection?: { offline(): boolean; listen(changed: () => void): () => void }): Promise<{ timers: FakeTimers; doc: LiveBoardDocument; note(): NoteElement; type(text: string): void; change(fields: Partial<NoteElement>): void }> {
  const timers = new FakeTimers();
  const doc = createLiveBoardDocument({ transport: store, timers, ...(connection && { connection }) });
  await timers.advance(10);
  const note = (): NoteElement => doc.getSnapshot().value.content.elements.find((element) => element.id === 'n1') as NoteElement;
  const change = (fields: Partial<NoteElement>): void => {
    const { content } = doc.getSnapshot().value;
    doc.setContent({ ...content, elements: content.elements.map((element): BoardElement => (element.id === 'n1' ? ({ ...element, ...fields } as NoteElement) : element)) });
  };
  return { timers, doc, note, change, type: (text) => change({ text }) };
}

const WRITTEN = 60_000;

describe('typing while the store is out of reach', () => {
  it('joins words someone else stored meanwhile', async () => {
    const store = new Store(seed());
    const page = await open(store);
    store.network = 'refused';
    page.type('Buy milk and bread');
    await page.timers.advance(3000);
    store.others('elements/n1', { text: 'Buy milk, eggs' });
    assert.equal(page.note().text, 'Buy milk, eggs and bread', 'the page shows both');
    store.network = 'up';
    await page.timers.advance(WRITTEN);
    assert.equal(store.docs.get('elements/n1')?.text, 'Buy milk, eggs and bread');
    assert.equal(page.note().text, 'Buy milk, eggs and bread');
    assert.equal(store.noteWrites().length, 1);
  });

  it('reads the note again when it changed without this page hearing of it', async () => {
    const store = new Store(seed());
    const page = await open(store);
    store.network = 'refused';
    page.type('Buy milk and bread');
    await page.timers.advance(3000);
    store.others('elements/n1', { text: 'Buy milk, eggs' }, false);
    store.network = 'up';
    await page.timers.advance(WRITTEN);
    assert.equal(store.docs.get('elements/n1')?.text, 'Buy milk, eggs and bread');
    assert.equal(page.note().text, 'Buy milk, eggs and bread');
    assert.equal(page.doc.getSnapshot().lastError, undefined, 'a changed note is not a problem to show');
  });

  it('does not double words that were stored though the answer was lost', async () => {
    const store = new Store(seed());
    const page = await open(store);
    store.network = 'unanswered';
    page.type('Buy milk and bread');
    await page.timers.advance(400);
    assert.equal(store.docs.get('elements/n1')?.text, 'Buy milk and bread');
    page.type('Buy milk and bread rolls');
    store.network = 'up';
    await page.timers.advance(WRITTEN);
    assert.equal(store.docs.get('elements/n1')?.text, 'Buy milk and bread rolls');
  });

  it('keeps joining when the note changes again before each write', async () => {
    const store = new Store(seed());
    const page = await open(store);
    store.network = 'refused';
    page.type('Buy milk and bread');
    await page.timers.advance(3000);
    const others = ['Buy milk, eggs', 'Buy milk, eggs, tea'];
    store.beforeWrite = () => {
      const text = others.shift();
      if (text !== undefined) store.others('elements/n1', { text }, false);
    };
    store.network = 'up';
    await page.timers.advance(WRITTEN);
    assert.equal(store.docs.get('elements/n1')?.text, 'Buy milk, eggs, tea and bread');
    assert.equal(store.noteWrites().length, 3);
  });

  it('writes anyway after a few refusals in a row', async () => {
    const store = new Store(seed());
    const page = await open(store);
    store.network = 'refused';
    page.type('Buy milk and bread');
    await page.timers.advance(3000);
    let round = 0;
    store.beforeWrite = () => store.others('elements/n1', { text: `Buy milk, eggs ${++round}` }, false);
    store.network = 'up';
    await page.timers.advance(WRITTEN);
    assert.equal(store.noteWrites().length, MAX_OFFLINE_CONFLICTS + 1);
    assert.equal(store.noteWrites().at(-1)?.[0]?.ifMatch, undefined);
    assert.match(String(store.docs.get('elements/n1')?.text), /and bread$/);
    assert.equal(page.doc.getSnapshot().pending, 0);
  });

  it('goes on joining what is typed in an editor that still shows the page\'s own words', async () => {
    const store = new Store(seed());
    const page = await open(store);
    store.network = 'refused';
    page.type('Buy milk and bread');
    await page.timers.advance(3000);
    store.others('elements/n1', { text: 'Buy milk, eggs' });
    page.type('Buy milk and bread r');
    page.type('Buy milk and bread rolls');
    assert.equal(page.note().text, 'Buy milk, eggs and bread rolls');
    page.type('Buy milk, eggs and bread rolls today');
    assert.equal(page.note().text, 'Buy milk, eggs and bread rolls today', 'typing on the joined words is taken as it is');
    store.network = 'up';
    await page.timers.advance(WRITTEN);
    assert.equal(store.docs.get('elements/n1')?.text, 'Buy milk, eggs and bread rolls today');
  });

  it('lets the words that were joined in be taken out again', async () => {
    const store = new Store(seed('Ship on Tuesday'));
    const page = await open(store);
    store.network = 'refused';
    page.type('Ship on Friday');
    await page.timers.advance(3000);
    store.others('elements/n1', { text: 'Ship on Monday' });
    store.network = 'up';
    assert.equal(page.note().text, 'Ship on Monday\nShip on Friday');
    page.type('Ship on Friday');
    assert.equal(page.note().text, 'Ship on Monday\nShip on Friday', 'an editor that is still open says its own words again');
    await page.timers.advance(OPEN_TYPING_MS);
    page.type('Ship on Friday');
    await page.timers.advance(WRITTEN);
    assert.deepEqual([page.note().text, store.docs.get('elements/n1')?.text], ['Ship on Friday', 'Ship on Friday']);
  });

  it('takes the page\'s own line out as soon as the lines are joined', async () => {
    const store = new Store(seed('Ship on Tuesday'));
    const page = await open(store);
    store.network = 'refused';
    page.type('Ship on Friday');
    await page.timers.advance(3000);
    store.others('elements/n1', { text: 'Ship on Monday' });
    page.type('Ship on Monday');
    assert.equal(page.note().text, 'Ship on Monday');
  });

  it('does not double words someone else added to before the page heard they were stored', async () => {
    const store = new Store(seed('alpha\nzeta'));
    const page = await open(store);
    store.network = 'unanswered';
    page.type('alpha\nmine\nzeta');
    await page.timers.advance(400);
    store.network = 'refused';
    await page.timers.advance(3000);
    store.others('elements/n1', { text: 'alpha\ntheirs\nmine\nzeta' });
    store.network = 'up';
    await page.timers.advance(WRITTEN);
    assert.deepEqual([page.note().text, store.docs.get('elements/n1')?.text], ['alpha\ntheirs\nmine\nzeta', 'alpha\ntheirs\nmine\nzeta']);
  });

  it('keeps words that were sent but never stored', async () => {
    const store = new Store(seed('alpha\nzeta'));
    const page = await open(store);
    store.network = 'refused';
    page.type('alpha\nmine\nzeta');
    await page.timers.advance(3000);
    store.others('elements/n1', { text: 'alpha\ntheirs\nzeta' });
    store.network = 'up';
    await page.timers.advance(WRITTEN);
    assert.equal(store.docs.get('elements/n1')?.text, 'alpha\ntheirs\nmine\nzeta');
  });

  it('moves a note without a condition, and keeps the other person\'s words', async () => {
    const store = new Store(seed());
    const page = await open(store);
    store.network = 'refused';
    page.change({ x: 500 });
    await page.timers.advance(3000);
    store.others('elements/n1', { text: 'Buy milk, eggs' }, false);
    store.network = 'up';
    await page.timers.advance(WRITTEN);
    assert.deepEqual([store.docs.get('elements/n1')?.x, store.docs.get('elements/n1')?.text], [500, 'Buy milk, eggs']);
    assert.ok(store.batches.flat().every((write) => write.ifMatch === undefined));
  });
});

describe('typing while the store answers', () => {
  it('lets the later write win', async () => {
    const store = new Store(seed());
    const page = await open(store);
    page.type('Buy milk and bread');
    store.others('elements/n1', { text: 'Buy milk, eggs' });
    await page.timers.advance(WRITTEN);
    assert.equal(store.docs.get('elements/n1')?.text, 'Buy milk and bread');
    assert.ok(store.batches.flat().every((write) => write.ifMatch === undefined));
  });
});

describe('words set aside in the stored board', () => {
  it('are joined when the board is read, and tidied with the next edit', async () => {
    const docs = seed('Buy milk, eggs');
    docs['elements/n1']!.late_p1 = ['Buy milk and bread', 'Buy milk'];
    const store = new Store(docs);
    const page = await open(store);
    assert.equal(page.note().text, 'Buy milk, eggs and bread');
    page.change({ x: 40 });
    await page.timers.advance(WRITTEN);
    const stored = store.docs.get('elements/n1')!;
    assert.deepEqual([stored.text, stored.x, 'late_p1' in stored], ['Buy milk, eggs and bread', 40, false]);
  });
});

describe('writing to a board with pending words', () => {
  const path = 'elements/n1';

  it('keeps the original field while moving a note and restarts the delay only for changed text', async () => {
    const docs = seed('Buy milk, eggs');
    docs[path]!.late_a = ['Buy milk and bread', 'Buy milk'];
    const store = new Store(docs);
    const page = await open(store);
    page.change({ x: 40 });
    await page.timers.advance(14000);
    assert.equal(store.docs.get(path)?.text, 'Buy milk, eggs');
    assert.equal(store.docs.get(path)?.x, 40);
    store.others(path, { late_a: ['Buy milk tonight', 'Buy milk'] });
    await page.timers.advance(12000);
    assert.ok(store.docs.get(path)?.late_a);
    store.others(path, { x: 60 });
    await page.timers.advance(6000);
    assert.equal(store.docs.get(path)?.text, 'Buy milk, eggs tonight');
    assert.equal(store.docs.get(path)?.x, 60);
    assert.equal(store.docs.get(path)?.late_a, undefined);
    assert.ok(store.noteWrites().at(-1)?.[0]?.ifMatch);
    page.doc.dispose();
  });

  it('saves a separate version for an existing note and keeps typing on the same base', async () => {
    const store = new Store(seed());
    let down = false;
    let notify = (): void => {};
    const page = await open(store, {
      offline: () => down,
      listen(changed) { notify = changed; return () => { notify = () => {}; }; },
    });
    down = true;
    notify();
    page.type('Buy milk and');
    await page.timers.advance(4000);
    const key = Object.keys(store.docs.get(path)!).find(field => field.startsWith('late_'));
    assert.ok(key);
    assert.deepEqual(store.docs.get(path)?.[key], ['Buy milk and', 'Buy milk']);
    page.type('Buy milk and bread');
    await page.timers.advance(5000);
    assert.deepEqual(store.docs.get(path)?.[key], ['Buy milk and bread', 'Buy milk']);
    assert.equal(store.docs.get(path)?.text, 'Buy milk');
    down = false;
    notify();
    await page.timers.advance(42000);
    assert.ok(store.docs.get(path)?.[key]);
    await page.timers.advance(6500);
    assert.equal(store.docs.get(path)?.[key], undefined);
    assert.equal(store.docs.get(path)?.text, 'Buy milk and bread');
    page.doc.dispose();
  });

  it('does not remove a newer edit that arrived between listing and writing', async () => {
    const docs = seed('Base');
    docs[path]!.late_a = ['Draft', 'Base'];
    const store = new Store(docs);
    const page = await open(store);
    store.beforeWrite = () => {
      store.beforeWrite = undefined;
      store.others(path, { late_a: ['Final', 'Base'] });
    };
    await page.timers.advance(20000);
    assert.deepEqual(store.docs.get(path)?.late_a, ['Final', 'Base']);
    await page.timers.advance(20000);
    assert.equal(store.docs.get(path)?.text, 'Final');
    page.doc.dispose();
  });
});


describe('connection changes and delayed text', () => {
  it('allows a reconnect, uses the browser signal immediately and releases both subscriptions', async () => {
    const clock = new FakeTimers();
    let down = false;
    let signal = (_online: boolean): void => {};
    let browser = (): void => {};
    let closed = 0;
    const link = roomLink({
      offline: () => down,
      listen(fn) { browser = fn; return () => { closed++; }; },
    }, fn => {
      signal = fn;
      return () => { closed++; };
    }, clock);
    const seen: boolean[] = [];
    const stop = link.listen(() => seen.push(link.offline()));
    signal(false);
    await clock.advance(3000);
    signal(true);
    signal(false);
    await clock.advance(1999);
    signal(true);
    assert.deepEqual(seen, []);
    down = true;
    browser();
    down = false;
    browser();
    signal(false);
    await clock.advance(2000);
    signal(true);
    assert.deepEqual(seen, [true, false, true, false]);
    signal(false);
    stop();
    await clock.advance(2000);
    assert.equal(closed, 2);
    assert.equal(seen.length, 4);
  });

  for (const success of [true, false]) {
    it(`waits 45 seconds after an outstanding write ${success ? 'commits' : 'fails'}`, async () => {
      let down = true;
      let notify = (): void => {};
      let now = 0;
      const window = new RecoveryWindow({
        offline: () => down,
        listen(changed) { notify = changed; return () => {}; },
      }, () => now, () => {});
      let finish!: () => void;
      const task = new Promise<void>((resolve, reject) => {
        finish = () => success ? resolve() : reject(new Error('disconnected'));
      });
      assert.equal(window.track(task), task);
      down = false;
      notify();
      now = 50000;
      assert.equal(window.offline(), true);
      finish();
      await settle();
      now = 94999;
      assert.equal(window.offline(), true);
      now++;
      assert.equal(window.offline(), false);
      window.cached();
      notify();
      now += 60000;
      window.snapshot(true);
      assert.equal(window.offline(), true);
      window.snapshot(false);
      assert.equal(window.offline(), false);
      window.dispose();
    });
  }

  it('dates each version by its value, not by a move or a read', () => {
    for (const changed of [true, false]) {
      const clock = new FakeTimers();
      const text = textRecovery(clock);
      const path = 'elements/n1';
      const a = { type: 'shape', text: 'A', late_x: ['B', 'A'] };
      const b = { ...a, x: 40, late_x: [changed ? 'C' : 'B', 'A'] };
      text.read(new Map([[path, a]]));
      clock.time += 14999;
      text.read(new Map([[path, b]]));
      clock.time++;
      assert.equal(!!text.ready(path), !changed);
      if (changed) clock.time += 14999;
      const patch = text.ready(path)!;
      assert.deepEqual(patch(b), { text: changed ? 'C' : 'B', late_x: null });
      assert.equal(patch({ ...b, text: 'D' }), undefined);
      text.read(new Map([[path, { ...b, late_y: ['E'] }]]));
      assert.equal(patch(b), undefined);
    }
  });
});
