/**
 * The write-ahead log of a tab's edits: every group of ops the page makes is kept in IndexedDB (`oa-docs.op-wal`) from
 * before it goes out until the server has it, so edits made while the server can't be reached outlive the page.
 *
 * Entries are keyed by doc, tab, the page life that wrote them, and their order in that life. A page opening a tab
 * claims what earlier lives of the same doc and tab left behind (moving it under its own life in one step, so two pages
 * opening at once don't both send it) and sends it again. An entry that already went out keeps the `opId` of the call
 * that carried it: sent again under that `opId`, the server answers it once instead of landing it twice.
 *
 * A page that is still open holds a lock on its life (Web Locks), so another page of the same doc never takes edits
 * that page is still sending. Without IndexedDB nothing is kept and the page works as it would without the log.
 */
import type { DiskDoc } from '@openartifactsai/docs-core';
import { getDocs } from '../app/store.ts';
import { committed, openStore, settle } from './idb.ts';

type Json = Record<string, unknown>;

export const WAL_DB = 'oa-docs.op-wal';
const WAL_STORE = 'ops';
const LOCK_PREFIX = `${WAL_DB}:`;

/** Edits older than this are let go instead of sent again. */
export const WAL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface WalEntry {
  doc: string;
  tab: string;
  /** The page life that wrote it (or claimed it). */
  life: string;
  /** Its order in that life; claimed entries come first, at negative places. */
  seq: number;
  ops: Json[];
  /** The call that carried it, once one went out (or the call it goes out in, for a claimed entry). */
  opId?: string;
  /** A call carrying it went out: it may have landed already. */
  sent?: boolean;
  /** The tab as the server had it before this entry, on the first one the server could not be reached for. */
  base?: DiskDoc;
  /** Its tab was deleted and what it wrote is in a tab of its own: it goes out only if its tab comes back. */
  aside?: boolean;
  /** The name of the tab what it wrote is being put in: one page may make that tab and another go on from there. */
  into?: string;
  /** When it was written, in ms since the epoch. */
  at: number;
}

export type WalKey = [doc: string, tab: string, life: string, seq: number];

export const walKey = (entry: Pick<WalEntry, 'doc' | 'tab' | 'life' | 'seq'>): WalKey => [entry.doc, entry.tab, entry.life, entry.seq];

/** Why the log keeps nothing now: the device is full, or this browser gives the page no storage. */
export type WalTrouble = 'full' | 'none';

/** Whose an entry is, without what it holds. */
export type KeptEdit = Pick<WalEntry, 'tab' | 'life' | 'seq'>;

/** Where entries are kept. */
export interface WalStore {
  /** Answers why they were not kept, if they weren't. */
  put(entries: WalEntry[]): Promise<WalTrouble | void>;
  remove(keys: WalKey[]): Promise<void>;
  /** In one step: moves what lives other than `life` (and not `alive`) left for `doc`/`tab` under `life`, as {@link claimPlan} says. */
  claim(doc: string, tab: string, life: string, alive: ReadonlySet<string>, now: number): Promise<Pick<ClaimPlan, 'take' | 'tooOld'>>;
  /** What is kept for `doc` and isn't laid {@link WalEntry.aside aside}. */
  kept(doc: string): Promise<KeptEdit[]>;
}

interface ClaimPlan {
  take: WalEntry[];
  /** Every key taken, claimed or too old. */
  drop: WalKey[];
  /** When the last of the edits let go for their age was written. */
  tooOld: number | null;
}

/** Which page lives are still open. */
export interface Lives {
  /** Marks `life` open until the answer is called. */
  hold(life: string): () => void;
  alive(): Promise<Set<string>>;
}

/**
 * What a page claims of the entries kept for its doc and tab: those of other lives that are not open, younger than
 * {@link WAL_MAX_AGE_MS}, in the order they were written, under `life` at places -n … -1. An entry that never went
 * out is given a call of its own (consecutive ones of one life share it), named after where it was kept, so it is the
 * same `opId` whoever sends it.
 */
export function claimPlan(entries: readonly WalEntry[], life: string, alive: ReadonlySet<string>, now: number): ClaimPlan {
  const theirs = entries.filter(entry => entry.life !== life && !alive.has(entry.life));
  const drop = theirs.map(walKey);
  const holds = theirs.filter(entry => Array.isArray(entry.ops) && entry.ops.length > 0);
  const fresh = holds.filter(entry => now - entry.at <= WAL_MAX_AGE_MS);
  const lost = holds.filter(entry => !fresh.includes(entry) && !entry.aside).map(entry => entry.at);
  // Each life's entries stay together and in their order (a call's entries are next to each other); lives go oldest first.
  const started = new Map<string, number>();
  for (const entry of fresh) started.set(entry.life, Math.min(started.get(entry.life) ?? Infinity, entry.at));
  fresh.sort((a, b) => started.get(a.life)! - started.get(b.life)! || (a.life < b.life ? -1 : a.life > b.life ? 1 : 0) || a.seq - b.seq);
  const take: WalEntry[] = [];
  let run: { life: string; opId: string } | null = null;
  fresh.forEach((entry, index) => {
    // An entry keeps the call it went out in (or was given by an earlier claim).
    let opId = entry.opId;
    if (opId) run = null;
    else {
      if (!run || run.life !== entry.life) run = { life: entry.life, opId: `${entry.life}.wal${entry.seq}` };
      opId = run.opId;
    }
    take.push({ doc: entry.doc, tab: entry.tab, life, seq: index - fresh.length, ops: entry.ops, opId, ...(entry.sent ? { sent: true } : {}), ...(entry.base ? { base: entry.base } : {}), ...(entry.aside ? { aside: true } : {}), ...(entry.into ? { into: entry.into } : {}), at: entry.at });
  });
  return { take, drop, tooOld: lost.length ? Math.max(...lost) : null };
}

const tooOldListeners = new Set<(at: number) => void>();

/** Hears of edits let go for their age: when the last of them was written. */
export function onTooOld(listener: (at: number) => void): () => void {
  tooOldListeners.add(listener);
  return () => tooOldListeners.delete(listener);
}

/** One page life's log of one tab. Every write is queued in order; a failing store is ignored (the edit still goes out). */
export class TabWal {
  readonly doc: string;
  readonly tab: string;
  readonly life: string;
  private readonly store: WalStore;
  private readonly lives: Lives | null;
  private readonly entries = new Map<number, WalEntry>();
  private seq = 0;
  private chain: Promise<void> = Promise.resolve();
  private release: (() => void) | null;
  /** Why what was last logged is not in the store, if it isn't. */
  trouble: WalTrouble | null = null;
  private readonly now: () => number;

  constructor(options: { store: WalStore; doc: string; tab: string; life: string; lives?: Lives | null; now?: () => number }) {
    this.store = options.store;
    this.doc = options.doc;
    this.tab = options.tab;
    this.life = options.life;
    this.lives = options.lives ?? null;
    this.now = options.now ?? Date.now;
    this.release = this.lives ? safely(() => this.lives!.hold(this.life), null) : null;
  }

  /** Keeps a group of ops; answers its place. */
  append(ops: Json[]): number {
    const entry: WalEntry = { doc: this.doc, tab: this.tab, life: this.life, seq: ++this.seq, ops, at: this.now() };
    this.entries.set(entry.seq, entry);
    this.put([entry]);
    return entry.seq;
  }

  /** These groups go out in the call `opId`. */
  sent(seqs: readonly number[], opId: string): void {
    const changed: WalEntry[] = [];
    for (const seq of seqs) {
      const entry = this.entries.get(seq);
      if (!entry || (entry.sent && entry.opId === opId)) continue;
      entry.opId = opId;
      entry.sent = true;
      changed.push({ ...entry });
    }
    if (changed.length) this.put(changed);
  }

  /** Keeps what the entries at `seq` and after it were made on, for the page that sends them to compare with. */
  based(seq: number, base: DiskDoc): void {
    const entry = this.entries.get(seq);
    if (!entry) return;
    entry.base = base;
    this.put([{ ...entry }]);
  }

  /** These groups were laid on the tab as it is now, as `ops`: what they were made on says nothing any more. */
  relaid(groups: ReadonlyArray<{ seq: number; ops: Json[] }>): void {
    const changed: WalEntry[] = [];
    for (const { seq, ops } of groups) {
      const entry = this.entries.get(seq);
      if (!entry || (entry.ops === ops && !entry.base)) continue;
      entry.ops = ops;
      delete entry.base;
      changed.push({ ...entry });
    }
    if (changed.length) this.put(changed);
  }

  /** These groups landed, or never will: they are let go. */
  done(seqs: readonly number[]): void {
    const keys: WalKey[] = [];
    for (const seq of seqs) {
      if (!this.entries.delete(seq)) continue;
      keys.push([this.doc, this.tab, this.life, seq]);
    }
    if (keys.length) this.queue(() => this.store.remove(keys));
  }

  /** What is kept is in a tab of its own now ({@link WalEntry.aside}). */
  setAside(): void {
    for (const entry of this.entries.values()) entry.aside = true;
    if (this.entries.size) this.put([...this.entries.values()].map(entry => ({ ...entry })));
  }

  /** What is kept goes in a tab called `name`, which may be there before the log says it is {@link setAside set aside}. */
  goesInto(name: string): void {
    for (const entry of this.entries.values()) entry.into = name;
    if (this.entries.size) this.put([...this.entries.values()].map(entry => ({ ...entry })));
  }

  /** Whether what this life kept is there still: no other has taken it over. */
  async waits(): Promise<boolean> {
    await this.chain;
    return (await this.store.kept(this.doc)).some(({ tab, life }) => tab === this.tab && life === this.life);
  }

  /** Everything kept is let go. */
  forget(): void {
    this.done([...this.entries.keys()]);
  }

  /** Takes over what earlier lives left of this tab, oldest first. */
  async recover(): Promise<WalEntry[]> {
    try {
      const alive = this.lives ? await this.lives.alive().catch(() => new Set<string>()) : new Set<string>();
      alive.delete(this.life);
      let taken: WalEntry[] = [];
      let tooOld: number | null = null;
      await this.queue(async () => {
        ({ take: taken, tooOld } = await this.store.claim(this.doc, this.tab, this.life, alive, this.now()));
      });
      if (tooOld !== null) for (const listener of tooOldListeners) listener(tooOld);
      for (const entry of taken) this.entries.set(entry.seq, entry);
      return taken;
    } catch {
      return [];
    }
  }

  /** Resolves once every write asked for so far is kept (or `waitMs` passed). */
  flushed(waitMs: number): Promise<void> {
    return new Promise(resolve => {
      const timer = setTimeout(resolve, waitMs);
      void this.chain.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** The page closes this tab: another page may take what is left. */
  close(): void {
    const release = this.release;
    this.release = null;
    if (release) safely(release, undefined);
  }

  private put(entries: WalEntry[]): void {
    void this.queue(async () => {
      this.trouble = (await this.store.put(entries).catch((error): WalTrouble => (error instanceof DOMException && error.name === 'QuotaExceededError' ? 'full' : 'none'))) ?? null;
    });
  }

  private queue(work: () => Promise<void>): Promise<void> {
    this.chain = this.chain.then(work).catch(() => undefined);
    return this.chain;
  }
}

function safely<T>(run: () => T, fallback: T): T {
  try {
    return run();
  } catch {
    return fallback;
  }
}

const keptEdits = (entries: readonly WalEntry[]): KeptEdit[] => entries.filter(entry => !entry.aside).map(({ tab, life, seq }) => ({ tab, life, seq }));

// ---- stores --------------------------------------------------------------------------------------------------------

/** Entries kept in memory (tests, and a page without IndexedDB that still wants the bookkeeping). */
export function memoryWalStore(): WalStore & { all(): WalEntry[] } {
  const kept = new Map<string, WalEntry>();
  const id = (key: WalKey) => JSON.stringify(key);
  const copy = (entry: WalEntry): WalEntry => ({ ...entry, ops: entry.ops });
  return {
    async put(entries) {
      for (const entry of entries) kept.set(id(walKey(entry)), copy(entry));
    },
    async remove(keys) {
      for (const key of keys) kept.delete(id(key));
    },
    async claim(doc, tab, life, alive, now) {
      const mine = [...kept.values()].filter(entry => entry.doc === doc && entry.tab === tab);
      const { take, drop, tooOld } = claimPlan(mine, life, alive, now);
      for (const key of drop) kept.delete(id(key));
      for (const entry of take) kept.set(id(walKey(entry)), copy(entry));
      return { take: take.map(copy), tooOld };
    },
    kept: async doc => keptEdits([...kept.values()].filter(entry => entry.doc === doc)),
    all: () => [...kept.values()].map(copy),
  };
}

/** Entries kept in IndexedDB; with none, nothing is kept and nothing is claimed. */
export function indexedDbWalStore(name = WAL_DB): WalStore {
  const db = () => openStore(name, WAL_STORE, ['doc', 'tab', 'life', 'seq']);
  return {
    async put(entries) {
      const open = await db();
      if (!open) return 'none';
      const tx = open.transaction(WAL_STORE, 'readwrite');
      const store = tx.objectStore(WAL_STORE);
      for (const entry of entries) store.put(entry);
      await committed(tx);
    },
    async remove(keys) {
      const open = await db();
      if (!open) return;
      const tx = open.transaction(WAL_STORE, 'readwrite');
      const store = tx.objectStore(WAL_STORE);
      for (const key of keys) store.delete(key);
      await committed(tx);
    },
    async claim(doc, tab, life, alive, now) {
      const open = await db();
      if (!open) return { take: [], tooOld: null };
      const tx = open.transaction(WAL_STORE, 'readwrite');
      const done = committed(tx);
      const store = tx.objectStore(WAL_STORE);
      const range = IDBKeyRange.bound([doc, tab], [doc, tab, []]);
      let claimed: Pick<ClaimPlan, 'take' | 'tooOld'> = { take: [], tooOld: null };
      const read = store.getAll(range);
      // The moves are asked for in the read's own callback, so the read and the moves are one transaction. (Not
      // `settle(read)`: it sets the read's onsuccess too, and the moves would never be asked for.)
      await new Promise<void>((resolve, reject) => {
        read.onsuccess = () => {
          const plan = claimPlan(read.result as WalEntry[], life, alive, now);
          claimed = plan;
          for (const key of plan.drop) store.delete(key);
          for (const entry of plan.take) store.put(entry);
          resolve();
        };
        read.onerror = () => reject(read.error ?? new Error('IndexedDB request failed'));
      }).catch(() => undefined);
      await done;
      return claimed;
    },
    async kept(doc) {
      const open = await db();
      if (!open) return [];
      return keptEdits(await settle(open.transaction(WAL_STORE).objectStore(WAL_STORE).getAll(IDBKeyRange.bound([doc], [doc, []])) as IDBRequest<WalEntry[]>));
    },
  };
}

/** Page lives as Web Locks: an open page holds its life's lock until it closes the tab. */
export function webLockLives(): Lives | null {
  const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  if (!locks || typeof locks.request !== 'function' || typeof locks.query !== 'function') return null;
  return {
    hold(life) {
      let release: () => void = () => undefined;
      const held = new Promise<void>(resolve => {
        release = resolve;
      });
      void locks.request(`${LOCK_PREFIX}${life}`, () => held).catch(() => undefined);
      return release;
    },
    async alive() {
      const snapshot = await locks.query();
      const names = [...(snapshot.held ?? []), ...(snapshot.pending ?? [])].map(lock => lock.name ?? '');
      return new Set(names.filter(name => name.startsWith(LOCK_PREFIX)).map(name => name.slice(LOCK_PREFIX.length)));
    },
  };
}

/** The doc the page has open, as the log names it. */
export function currentDocKey(): string {
  try {
    const id = getDocs().project?.id;
    if (id) return id;
  } catch {
    // No store yet: the page's address names the doc.
  }
  return typeof location !== 'undefined' ? `${location.origin}${location.pathname}` : 'doc';
}

/** A new page life's name, under the writing session it starts with. */
export function newLife(sess: string): string {
  return `${sess}~${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** The lives this page has had. */
const ownLives = new Set<string>();

/** The page's log of one tab, or `null` without IndexedDB. */
export function browserTabWal(tab: string, sess: string, doc = currentDocKey()): TabWal | null {
  try {
    if (typeof indexedDB === 'undefined' || !indexedDB) return null;
  } catch {
    return null;
  }
  const life = newLife(sess);
  ownLives.add(life);
  return new TabWal({ store: indexedDbWalStore(), doc, tab, life, lives: webLockLives() });
}

/** What other pages of this browser keep of a doc. */
export interface OthersEdits {
  /** The edits of pages that are still open, by name. */
  open: string[];
  /** The tabs that pages closed since left edits in. */
  left: string[];
}

export function othersEdits(kept: readonly KeptEdit[], own: ReadonlySet<string>, alive: ReadonlySet<string>): OthersEdits {
  const others = kept.filter(({ life }) => !own.has(life));
  return {
    open: others.filter(({ life }) => alive.has(life)).map(({ life, seq }) => `${life} ${seq}`),
    left: [...new Set(others.filter(({ life }) => !alive.has(life)).map(({ tab }) => tab))],
  };
}

/** The same of the doc the page has open. Without Web Locks no page counts as open. */
export async function readOthersEdits(doc = currentDocKey()): Promise<OthersEdits> {
  const kept = await indexedDbWalStore().kept(doc);
  return othersEdits(kept, ownLives, kept.length ? ((await webLockLives()?.alive()) ?? new Set()) : new Set());
}

/** Whether the page can tell which other pages are open. */
export const tellsOpenPages = (): boolean => webLockLives() !== null;
