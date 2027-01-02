/**
 * Comments, replies and changes to comments that could not reach the server, kept until they can (IndexedDB
 * `oa-docs.comment-outbox`, or memory for this page's life without it). They go out oldest first when the connection
 * comes back, after a wait that doubles from 250 ms up to 30 s, and when the doc is next opened. One the server refuses
 * for any other reason is let go, and the person is told.
 */
import type { AgentTarget, CommentCreate } from '@openartifactsai/runtime';
import type { QuotedWords } from './earlier-version.ts';
import type { sendParts } from './send-parts.ts';
import type { ThreadAct } from './thread-acts.ts';
import { Backoff } from '../sync/backoff.ts';
import { type DocAnchor, parseAnchor } from './anchor.ts';
import { committed, openStore, settle } from '../sync/idb.ts';

export const OUTBOX_DB = 'oa-docs.comment-outbox';
const OUTBOX_STORE = 'comments';

/** A kept comment older than this is let go instead of sent. */
export const OUTBOX_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type OutboxItem = (
  /** `known`: the person's messages that said the same before this one. */
  | { kind: 'create'; input: CommentCreate; quoted?: QuotedWords; known?: string[] }
  | { kind: 'reply'; threadId: string; text: string; key?: string; to?: string[]; assignee?: string; quiet?: true; known?: string[] }
  /** `text`: what an edit makes of its message. `hand`: the reply it followed goes to the agent after it. */
  | { kind: 'act'; threadId: string; text: string; act: ThreadAct; hand?: { to: string[]; quiet?: true } }
) & {
  parts?: ReturnType<typeof sendParts>;
  /** Whom the person chose to send it to. */
  target?: AgentTarget;
};

/**
 * `tries`: how often it was sent, the one on its way included; after the first, an earlier one may have landed though no
 * answer came. `gone`: the person threw it away after a try, so what landed is deleted once the server answers.
 */
export type OutboxEntry = OutboxItem & { id: string; scope: string; at: number; tries?: number; gone?: true };

export interface OutboxStore {
  load(scope: string): Promise<OutboxEntry[]>;
  put(entry: OutboxEntry): Promise<void>;
  /** Makes an entry what `change` answers (`null`: lets it go) in one step; answers it, or `null` when there is none. */
  change(id: string, change: (was: OutboxEntry) => OutboxEntry | null): Promise<OutboxEntry | null>;
}

/** The text an entry would post. */
export const outboxText = (entry: OutboxItem): string => (entry.kind === 'create' ? entry.input.text : entry.text);

export type KeptComment = Extract<OutboxEntry, { kind: 'create' }>;
export type KeptReply = Extract<OutboxEntry, { kind: 'reply' }>;

/** The new comments among kept entries, and what each is on. */
export const keptComments = (entries: readonly OutboxEntry[]): Array<{ id: string; entry: KeptComment; anchor: DocAnchor }> =>
  entries.flatMap(entry => (entry.kind === 'create' ? [{ id: entry.id, entry, anchor: parseAnchor(entry.input.anchor) }] : []));

/** Whether a failure is the connection's (worth sending again), not the server's answer. */
export function isNetworkError(error: unknown): boolean {
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  } catch {
    // No navigator: go by the error.
  }
  if (error instanceof TypeError) return true;
  const { code, retryable } = (error ?? {}) as { code?: unknown; retryable?: unknown };
  return code === 'unavailable' || retryable === true;
}

export function memoryOutboxStore(): OutboxStore {
  const kept = new Map<string, OutboxEntry>();
  return {
    load: async scope => [...kept.values()].filter(entry => entry.scope === scope).sort((a, b) => a.at - b.at),
    put: async entry => {
      kept.set(entry.id, entry);
    },
    change: async (id, change) => {
      const was = kept.get(id);
      const next = was ? change(was) : null;
      if (next) kept.set(id, next);
      else kept.delete(id);
      return next;
    },
  };
}

/** Entries in IndexedDB; when it can't be opened (or fails), in memory for this page's life. */
export function indexedDbOutboxStore(name = OUTBOX_DB): OutboxStore {
  const memory = memoryOutboxStore();
  const db = () => openStore(name, OUTBOX_STORE, 'id');
  return {
    async load(scope) {
      const kept = await memory.load(scope);
      try {
        const open = await db();
        if (!open) return kept;
        const tx = open.transaction(OUTBOX_STORE, 'readonly');
        const all = (await settle(tx.objectStore(OUTBOX_STORE).getAll())) as OutboxEntry[];
        const ids = new Set(kept.map(entry => entry.id));
        return [...kept, ...all.filter(entry => entry.scope === scope && !ids.has(entry.id))].sort((a, b) => a.at - b.at);
      } catch {
        return kept;
      }
    },
    async put(entry) {
      try {
        const open = await db();
        if (open) {
          const tx = open.transaction(OUTBOX_STORE, 'readwrite');
          tx.objectStore(OUTBOX_STORE).put(entry);
          await committed(tx);
          return;
        }
      } catch {
        // Kept in memory instead.
      }
      await memory.put(entry);
    },
    async change(id, change) {
      const inMemory = await memory.change(id, change);
      if (inMemory) return inMemory;
      let next: OutboxEntry | null = null;
      try {
        const open = await db();
        if (!open) return null;
        const tx = open.transaction(OUTBOX_STORE, 'readwrite');
        const entries = tx.objectStore(OUTBOX_STORE);
        const was = (await settle(entries.get(id))) as OutboxEntry | undefined;
        next = was ? change(was) : null;
        if (next) entries.put(next);
        else if (was) entries.delete(id);
        await committed(tx);
      } catch {
        // Nothing more to do.
      }
      return next;
    },
  };
}

/** What a posted entry leaves to do. */
export interface Sent {
  /** Shows it, before the entry is let go. */
  shown?(): void;
  /** Runs once the entry is let go, so a page closed meanwhile doesn't post it twice. */
  after?(): Promise<void>;
  /** What deletes it again: done instead of the two above when the person threw the entry away meanwhile. */
  undo?: OutboxItem;
}

export interface OutboxHandlers {
  /** Whose kept comments these are (the doc and the viewer); `null` while not known yet. */
  scope(): string | null;
  /** Posts an entry (one that is `gone`: only looks for what an earlier try left); throws as the comments capability does. */
  send(entry: OutboxEntry): Promise<Sent | void>;
  /** The server refused an entry for good. */
  refused?(entry: OutboxEntry, error: unknown): void;
  /** The entries that wait, after every change. */
  waiting?(count: number, entries: readonly OutboxEntry[]): void;
}

export const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Kept comments, sent again until they land. */
export class CommentOutbox {
  private readonly store: OutboxStore;
  private readonly backoff: Backoff;
  private readonly now: () => number;
  private handlers: OutboxHandlers | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> | null = null;
  private again = false;
  private listening = false;

  constructor(options: { store?: OutboxStore; backoff?: Backoff; now?: () => number } = {}) {
    this.store = options.store ?? memoryOutboxStore();
    this.backoff = options.backoff ?? new Backoff();
    this.now = options.now ?? Date.now;
  }

  /** Says how to send; sends what an earlier page kept. */
  start(handlers: OutboxHandlers): Promise<void> {
    this.handlers = handlers;
    this.listen();
    return this.flush();
  }

  /** Keeps a comment that could not be sent (`tried`: it was, and no answer came); it goes out after the next wait. */
  async keep(item: OutboxItem, tried = false): Promise<OutboxEntry | null> {
    const scope = this.handlers?.scope() ?? null;
    if (!scope) return null;
    const entry = { ...item, id: newId(), scope, at: this.now(), ...(tried ? { tries: 1 } : {}) } as OutboxEntry;
    await this.store.put(entry);
    this.listen();
    await this.report(scope);
    this.schedule(this.backoff.fail());
    return entry;
  }

  /** Takes a kept comment back, deleting it again if it has landed; answers whether it still waited. */
  async drop(id: string): Promise<boolean> {
    let waited = false;
    await this.store.change(id, was => {
      waited = !was.gone;
      return was.tries && was.kind !== 'act' ? { ...was, gone: true } : null;
    });
    const scope = this.handlers?.scope() ?? null;
    if (scope) await this.report(scope);
    return waited;
  }

  /** Sends every kept comment in order; stops at the first the connection fails, and tries again later. */
  flush(): Promise<void> {
    if (this.flushing) {
      this.again = true;
      return this.flushing;
    }
    this.flushing = this.alone(() => this.run()).finally(() => {
      this.flushing = null;
      if (this.again) {
        this.again = false;
        void this.flush();
      }
    });
    return this.flushing;
  }

  /** The server answers again: what waits goes now, not after the wait it is in. */
  retryNow(): void {
    this.backoff.succeed();
    void this.flush();
  }

  /** Other windows on the doc keep the same comments: one of them sends at a time, so none goes out twice. */
  private async alone(run: () => Promise<void>): Promise<void> {
    const scope = this.handlers?.scope();
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    if (scope && locks) await locks.request(`${OUTBOX_DB}:${scope}`, run);
    else await run();
  }

  private async run(): Promise<void> {
    const handlers = this.handlers;
    const scope = handlers?.scope() ?? null;
    if (!handlers || !scope) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const ids = (await this.report(scope)).map(entry => entry.id);
    for (let id = ids.shift(); id !== undefined; id = ids.shift()) {
      // As it is now: it may have been taken back while the ones before it went out.
      const entry = await this.store.change(id, was => (this.now() - was.at > OUTBOX_MAX_AGE_MS ? null : { ...was, tries: (was.tries ?? 0) + 1 }));
      if (!entry) {
        await this.report(scope);
        continue;
      }
      let sent: Sent | void = undefined;
      let refusal: { error: unknown } | null = null;
      try {
        sent = await handlers.send(entry);
      } catch (error) {
        if (isNetworkError(error)) {
          this.schedule(this.backoff.fail());
          return;
        }
        refusal = { error };
      }
      let gone = false;
      const undo = await this.store.change(id, was => {
        gone = !!was.gone;
        return gone && sent?.undo ? ({ ...sent.undo, id, scope, at: was.at } as OutboxEntry) : null;
      });
      this.backoff.succeed();
      if (!gone && refusal) handlers.refused?.(entry, refusal.error);
      if (!gone) sent?.shown?.();
      await this.report(scope);
      if (undo) ids.unshift(id);
      else if (!gone) await sent?.after?.().catch(() => undefined);
    }
  }

  private schedule(wait: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, wait);
  }

  private entries(scope: string): Promise<OutboxEntry[]> {
    return this.store.load(scope).catch(() => []);
  }

  private async report(scope: string): Promise<OutboxEntry[]> {
    const entries = await this.entries(scope);
    const waiting = entries.filter(entry => !entry.gone);
    this.handlers?.waiting?.(waiting.length, waiting);
    return entries;
  }

  /** The browser came back online: what waits goes now. */
  private listen(): void {
    if (this.listening || typeof window === 'undefined' || !window.addEventListener) return;
    this.listening = true;
    window.addEventListener('online', () => this.retryNow());
  }
}
