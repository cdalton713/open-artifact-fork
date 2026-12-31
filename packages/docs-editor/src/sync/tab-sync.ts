/**
 * One tab kept in step with the server.
 *
 * The page edits a shadow of the tab: the tab as the server will hold it once every op sent so far lands. Each edit is
 * diffed into ops against the shadow (diff.ts) and queued; one call is in flight at a time and carries everything
 * queued. Someone else's write (a frame, or a rev that jumped) makes the tab stale: once nothing is in flight the tab
 * is read again, the ops still queued are laid on top of it (an op the new tab refuses is dropped), and the editor is
 * told to show the result. Ids make the ops land where they were meant on a tab that moved on, so there is nothing to
 * transform.
 *
 * Every group of ops is also kept in the write-ahead log (wal.ts) until the server has it. When the tab opens, what an
 * earlier page left there goes out first, under the `opId` it went out with before (the server answers a call it
 * already landed instead of landing it twice). When the server can't be reached it is tried again after a wait that
 * doubles from 250 ms up to 30 s (backoff.ts), or at once when the connection comes back. The tab is read before
 * anything goes out then, and what waited is joined with what others wrote meanwhile (apart.ts).
 */
import { type DocState, Refusal, type Session, applyOps, docFromDisk, docToDisk, type DiskDoc, proposalIds, splitId, subtreeIds, suggestionAsOf, walk } from '@openartifactsai/docs-core';
import type { DocCallAnswer, DocMember, DocSuggestion, DocTabFrame, DocTabResponse } from '@openartifactsai/runtime/doc-api';
import { type Clash, type KeptWords, type OwnParagraph, rejoin } from './apart.ts';
import { Backoff, BACKOFF_BASE_MS } from './backoff.ts';
import { type PageDiff, type TopWindow, diffPage, diffTop, withErased } from './diff.ts';
import { erasedIn, forgetErased } from './erased.ts';
import { type PageNode, docToPage } from './page.ts';
import type { LeftEdits } from './left-behind.ts';
import type { ToCheck } from './to-check.ts';
import { type TabWal, browserTabWal } from './wal.ts';

type Json = Record<string, unknown>;

export interface DocTransport {
  call(request: { sess: string; opId: string; member: DocMember }): Promise<DocCallAnswer>;
  read(tab: string): Promise<DocTabResponse>;
  /**
   * The server let the page's session go (its event stream closed for a while): takes a new one into the session the
   * tabs share. Answers false when the page may no longer write.
   */
  renew?(): Promise<boolean>;
  /**
   * A call or read was rejected: answers whether the page's server no longer has this page open (it restarted, or
   * closed the doc), so nothing it sends will ever land and only a reload opens the doc again. Left out, every
   * rejection is taken for a server that can't be reached for now.
   */
  gone?(error: unknown): Promise<boolean>;
}

/**
 * `saved`: nothing waits; `saving`: edits are going out; `syncing`: others' writes are being read in; `unsaved`: edits
 * have waited a while, or can't go out because the server can't be reached; `reconnecting`: the server can't be reached
 * (it is tried again) and nothing of the page's waits; `stopped`: the page may write no more (its detail `not_open`: the
 * page's server no longer has the page open, and what waits stays in the log for the page a reload opens).
 */
export type SyncStatus = 'saved' | 'saving' | 'syncing' | 'unsaved' | 'reconnecting' | 'stopped';

/** Why the shadow changed under the editor. */
export type ShadowCause = 'remote' | 'refused' | 'local';

/** What came of joining the edits a page made while the server could not be reached with what others wrote meanwhile. */
export interface Rejoin {
  /** The rev the page's edits were made on, and the one they were laid on. */
  from: number;
  to: number;
  clashes: Clash[];
  /** What the page deleted that stays, for someone else wrote in it. */
  kept: KeptWords[];
  /** What the page wrote in a cell that is gone, where it stands now. */
  aside: OwnParagraph[];
  /** What was joined and may not read right. */
  toCheck: ToCheck[];
  /** The suggestions whose decision was let go because they changed or were decided meanwhile. */
  undecided: string[];
}

export interface TabSyncEvents {
  /** The editor shows this doc (it already shows every edit it made itself). */
  shadow(doc: DocState, cause: ShadowCause): void;
  status?(status: SyncStatus, detail?: string): void;
  suggestions?(suggestions: DocSuggestion[]): void;
  /** What a call answered, for the edits that wait on it (a decision's undo). */
  answered?(answer: DocCallAnswer & Json, ops: Json[]): void;
  /**
   * Edits the server would not take were dropped; `words` is the whole text they would have added, a line
   * for each place ({@link textOfOps}). Without this
   * handler the words go to {@link onUnsavedWords}.
   */
  unsaved?(words: string, reason?: string): void;
  /** Edits made while the server could not be reached met others' in one place. Without this handler {@link onRejoined} hears it. */
  rejoined?(found: Rejoin): void;
  /** An undo or redo couldn't be saved: the page halted, showing what it shows, and {@link TabSync.rescue} may restore it. */
  undoLost?(): void;
}

export interface TabSyncOptions {
  tab: string;
  /** The tab's body node, which the page writes through. */
  node: string;
  session: Session;
  transport: DocTransport;
  events: TabSyncEvents;
  /** The first wait before a call that could not reach the server is sent again, in ms; it doubles, up to 30 s. */
  retryMs?: number;
  /** Names the suggestions the page makes of its own edits (left out: a random id). */
  newSuggestion?: () => string;
  /** The write-ahead log; left out, the page's IndexedDB log (none without IndexedDB). `null`: no log. */
  wal?: TabWal | null;
}

const DENIALS_BEFORE_GIVING_UP = 3;

/** How long the page remembers when it made what it wrote. */
const MADE_KEPT_MS = 10 * 60_000;

/** How long edits may wait for the server before the page says they aren't saved. */
export const UNSAVED_AFTER_MS = 4000;

/** How late edits reach the server for the history to say when they were made. */
export const LATE_MS = 60_000;

/** How long a call waits for its ops to be in the write-ahead log. */
const WAL_WAIT_MS = 500;

/** How long a reload waits for the page's edits to be in the write-ahead log. */
const WAL_RELOAD_WAIT_MS = 2000;

/** The most of the dropped words a notice quotes. */
const WORDS_MAX = 80;

/** A group of ops waiting to land. */
interface Pending {
  ops: Json[];
  /** Its place in the write-ahead log. */
  seq?: number;
  /** When it was made (ms). */
  at: number;
  /** When an earlier page made it, if one did. */
  madeAt?: number;
  /** Left by an earlier page: it goes out under this call's `opId`, so the server lands it once. */
  opId?: string;
  /** Left by an earlier page that had sent it: it may have landed already. */
  landed?: boolean;
  /** It went out and no answer came: it may have landed already. */
  unanswered?: boolean;
  /** Left by an earlier page: what it was made on, on the first of a run made on it. */
  base?: { doc: DocState; rev: number };
  recovered?: boolean;
  /** Made by an undo or redo. */
  undo?: boolean;
  /** Made by the page, to mend what edits joined with others' left. */
  mends?: boolean;
}

/** Refusals no retry gets past: what was sent is dropped at once. */
const TERMINAL = new Set(['locked', 'doc_too_large']);

/** How a {@link TabSync.rescue} ended. */
export type RescueOutcome = 'restored' | 'changed_since' | 'refused' | 'not_seen';

// ---- dropped words, for whoever shows them -------------------------------------------------------------------------

type HearsUnsaved = (words: string, tab: string, reason: string | undefined, since: number) => void;

const unsavedListeners = new Set<HearsUnsaved>();

/**
 * Hears the words of edits a tab dropped (when its sync has no `unsaved` handler). `reason` is the server's, when a
 * refusal no retry gets past dropped them (`locked`, `doc_too_large`); `words` is empty when they added none, and
 * `since` the rev the page had when it made them.
 */
export function onUnsavedWords(listener: HearsUnsaved): () => void {
  unsavedListeners.add(listener);
  return () => unsavedListeners.delete(listener);
}

const rejoinedListeners = new Set<(found: Rejoin, tab: string) => void>();

/** Hears of edits that met others' in one place while the server could not be reached (when a sync has no `rejoined` handler). */
export function onRejoined(listener: (found: Rejoin, tab: string) => void): () => void {
  rejoinedListeners.add(listener);
  return () => rejoinedListeners.delete(listener);
}

/** The tab read again after the page may have missed writes: as it was read last, as the page showed it, as it is. */
export interface CaughtUp {
  before: DocState;
  shown: DocState;
  after: DocState;
  /** The rev of `before`. */
  from: number;
}

const caughtUpListeners = new Set<(found: CaughtUp, tab: string) => void>();

/** Hears of a tab read again after a while without the server. */
export function onCaughtUp(listener: (found: CaughtUp, tab: string) => void): () => void {
  caughtUpListeners.add(listener);
  return () => caughtUpListeners.delete(listener);
}

const undoLostListeners = new Set<(sync: TabSync) => void>();

/** Hears a tab halting because an undo or redo couldn't be saved (when its sync has no `undoLost` handler). */
export function onUndoLost(listener: (sync: TabSync) => void): () => void {
  undoLostListeners.add(listener);
  return () => undoLostListeners.delete(listener);
}

/**
 * The text ops would add, as it was typed: an insert that goes on right after the last character the one before it
 * made continues its words (typing one letter at a time makes an insert per letter); words in another place, and each
 * inserted block, start a line of their own.
 */
export function textOfOps(ops: readonly Json[]): string {
  const lines: string[] = [];
  /** The id of the last character the previous insert made, while the next may go on after it. */
  let last: string | null = null;
  const inline = (content: unknown): string =>
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map(item => (item && typeof item === 'object' && typeof (item as Json).text === 'string' ? ((item as Json).text as string) : '')).join('')
        : '';
  const blocks = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    for (const item of value) {
      if (!item || typeof item !== 'object') continue;
      const content = (item as Json).content;
      if (Array.isArray(content) && content.some(child => child && typeof child === 'object' && typeof (child as Json).text === 'string')) lines.push(inline(content));
      else blocks(content);
    }
  };
  for (const op of ops) {
    if (op.op !== 'insert' && op.op !== 'replace') continue;
    const from = ((op.with as Json | undefined)?.from ?? null) as Json | null;
    if (!from) continue;
    if ((op.with as Json).as === 'blocks' || from.kind === 'blocks') {
      blocks(from.content);
      last = null;
      continue;
    }
    const target = op.target as Json | undefined;
    const range = target?.kind === 'chars' && Array.isArray(target.range) ? (target.range as unknown[]) : null;
    const after = op.side === 'after' && range ? range[range.length - 1] : null;
    const text = inline(from.content);
    if (last !== null && after === last && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
    last = lastIdOf(op.ids);
  }
  return lines
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n');
}

/** The last id ops' `ids` name: a list, or a run (`{ from, count }`). */
function lastIdOf(ids: unknown): string | null {
  if (Array.isArray(ids)) return typeof ids.at(-1) === 'string' ? (ids.at(-1) as string) : null;
  if (!ids || typeof ids !== 'object' || typeof (ids as Json).from !== 'string') return null;
  const start = splitId((ids as Json).from as string);
  const count = Number((ids as Json).count ?? 1);
  return start && Number.isInteger(count) && count > 0 ? `${start.sess}.${start.n + count - 1}` : null;
}

/** The text ops would add (inserted words, and the words of inserted blocks) on one line, cut to `max` characters. */
export function wordsOfOps(ops: readonly Json[], max = WORDS_MAX): string {
  return cutWords(textOfOps(ops), max);
}

/** `text` on one line, cut to `max` characters. */
export function cutWords(text: string, max = WORDS_MAX): string {
  const words = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(words);
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : words;
}

/** The ids ops name for what they make. */
function idsOfOps(ops: readonly Json[]): string[] {
  const out: string[] = [];
  for (const op of ops) {
    const ids = op.ids;
    if (ids && typeof ids === 'object' && !Array.isArray(ids) && typeof (ids as Json).from === 'string') {
      const start = splitId((ids as Json).from as string);
      const count = Number((ids as Json).count ?? 1);
      if (start && Number.isInteger(count) && count > 0) for (let n = 0; n < Math.min(count, 4096); n++) out.push(`${start.sess}.${start.n + n}`);
    } else if (Array.isArray(ids)) {
      for (const id of ids) if (typeof id === 'string') out.push(id);
    }
  }
  return out;
}

/** Whether the tab holds any of the ids the ops make: they landed before. */
function madeAlready(doc: DocState, ops: readonly Json[]): boolean {
  const ids = idsOfOps(ops);
  if (!ids.length) return false;
  const wanted = new Set(ids);
  for (const { block } of walk(doc.blocks)) {
    if (wanted.has(block.id)) return true;
    for (const item of block.inline ?? []) if (wanted.has(item.id)) return true;
  }
  return false;
}

export class TabSync {
  readonly tab: string;
  readonly node: string;
  private session: Session;
  private transport: DocTransport;
  private events: TabSyncEvents;
  private backoff: Backoff;
  private current: DocState;
  private queued: Pending[] = [];
  private sending: { opId: string; items: Pending[]; replay: boolean } | null = null;
  private reading = false;
  private stale = false;
  /** The server could not be reached: what waits is joined with the tab once it is read. */
  private apart = false;
  /** Others' writes may have been missed since the tab was read. */
  private missed = false;
  /** When the first and the last of the late edits going out now were made, until everything is out. */
  private late: [from: number, to: number] | null = null;
  /** When the server last took an edit of this page's. */
  private landed = 0;
  /** The tab as the server last had it, to the page's knowledge, and the page's ops it took since. */
  private base: { doc: DocState; rev: number };
  private taken: Json[][] = [];
  /** The log entry that keeps {@link base}. */
  private basedOn: number | null = null;
  private readonly newSuggestion: () => string;
  private stopped = false;
  private denials = 0;
  private dropped: Pending[] = [];
  private renewed = false;
  private renewing = false;
  /**
   * Names this sync's calls apart from every other sync's: the page's tabs share one session, and the server answers
   * a call whose `opId` it has seen as a replay of the first, so a second tab counting from 1 again would land nothing.
   */
  private readonly opBase: string;
  private calls = 0;
  private localEdits = 0;
  /** When this page made each character and block it wrote, for a while. */
  private readonly madeAt = new Map<string, number>();
  /** The rev at which each of those reached the server. */
  private readonly landedAt = new Map<string, number>();

  get editCount(): number {
    return this.localEdits;
  }

  get hasLocalChanges(): boolean {
    return !!(this.sending || this.queued.length || this.recovered?.length || this.halted);
  }

  /** What waits to be saved outlives the page: it is in the write-ahead log, or nothing waits. */
  get keepsEdits(): boolean {
    return !this.hasLocalChanges || (this.wal !== null && !this.wal.trouble);
  }

  /** What is typed now goes in the write-ahead log. */
  get canKeep(): boolean {
    return this.wal !== null && !this.wal.trouble;
  }

  /** The log has no room for more edits. */
  get deviceFull(): boolean {
    return this.wal?.trouble === 'full';
  }

  /** Since when the oldest edit that isn't saved waits, or `null`. */
  get waitsSince(): number | null {
    return this.queued[0]?.at ?? this.recovered?.[0]?.at ?? null;
  }

  /** When the server last took an edit of this page's (ms); 0: it has taken none. */
  get landedLast(): number {
    return this.landed;
  }

  /** The last call or read did not reach the server. */
  get unreached(): boolean {
    return this.offline;
  }

  /** Resolves once the edits made so far are in the write-ahead log (or after a while), so a reload finds them. */
  logged(): Promise<void> {
    return this.wal ? this.wal.flushed(WAL_RELOAD_WAIT_MS) : Promise.resolve();
  }
  private rev: number;
  private waiters: Array<() => void> = [];
  private status: SyncStatus = 'saved';
  private held = false;
  /** The server could not be reached; `retry` runs when it is tried again. */
  private offline = false;
  private retry: { timer: ReturnType<typeof setTimeout>; run: () => void } | null = null;
  private unsavedTimer: ReturnType<typeof setTimeout> | null = null;
  private wal: TabWal | null;
  /** What an earlier page left in the log, waiting to go to the front of the queue. */
  private recovered: Pending[] | null = null;
  private readonly forgetOnline: () => void;
  /** Why what went out last was dropped at once, until the tab is read again. */
  private terminal: string | null = null;
  /** Halted after an undo or redo was lost: the tab as saved, and its rev, for {@link rescue}. */
  private halted: { saved: DocState; rev: number } | null = null;

  constructor(options: TabSyncOptions, tab: DocTabResponse) {
    this.tab = options.tab;
    this.node = options.node;
    this.session = options.session;
    this.opBase = `${options.tab}.${nonce()}`;
    this.transport = options.transport;
    this.events = options.events;
    this.backoff = new Backoff(options.retryMs ?? BACKOFF_BASE_MS);
    this.current = docFromDisk(tab.doc as unknown as DiskDoc);
    this.rev = tab.rev;
    this.base = { doc: this.current, rev: tab.rev };
    this.newSuggestion = options.newSuggestion ?? (() => `sg_${nonce()}`);
    // A reader (the page names its session so) writes nothing: it keeps no log and sends nothing left over either.
    const reader = this.session.sess === 'reader';
    this.wal = options.wal === undefined ? (reader ? null : safeWal(this.tab, this.session.sess)) : options.wal;
    this.passIdsOf(this.current);
    this.events.suggestions?.(tab.suggestions);
    this.forgetOnline = listenOnline(() => this.tryNow());
    if (this.wal && !reader) void this.recover();
  }

  /**
   * The server gives ids of this page's session too, to a tab the page has made (a copy of one). Ids the page went on
   * to use again would name two characters of the tab, and what is typed would land beside the other one.
   */
  private passIdsOf(doc: DocState): void {
    const { sess } = this.session;
    for (const id of doc.blocks.flatMap(subtreeIds)) {
      const parts = splitId(id);
      if (parts?.sess === sess && parts.n >= this.session.next) this.session.next = parts.n + 1;
    }
  }

  /** Whether this page made `id` and it reached the server after rev `rev` (or hasn't yet). */
  madeAfter(id: string, rev: number): boolean {
    if (!this.madeAt.has(id)) return false;
    const landed = this.landedAt.get(id);
    return landed === undefined || landed > rev;
  }

  /** Whether this page made the character or block `id` within the last `ms`. */
  madeWithin(id: string, ms: number): boolean {
    const at = this.madeAt.get(id);
    return at !== undefined && Date.now() - at <= ms;
  }

  /** The session this page writes under: the ids it makes start with it. */
  get sess(): string {
    return this.session.sess;
  }

  /** The tab as the page shows it. */
  get shadow(): DocState {
    return this.current;
  }

  /** The rev of the tab the server last answered with. */
  get serverRev(): number {
    return this.rev;
  }

  get busy(): boolean {
    return this.queued.length > 0 || this.recovered !== null || this.sending !== null || this.reading || this.renewing;
  }

  /**
   * The editor changed the top-level blocks of `window`. Answers the ids the editor writes on its new blocks. `undo`:
   * an undo or redo made the change.
   */
  edit(window: TopWindow, how: { undo?: boolean } = {}): PageDiff {
    return this.take(withErased(erasedIn(this.tab), () => diffTop(this.current, window, this.session)), how.undo);
  }

  /** The editor's doc as a whole (tests, and an editor that can't say what changed). */
  editPage(page: PageNode, how: { undo?: boolean } = {}): PageDiff {
    return this.take(withErased(erasedIn(this.tab), () => diffPage(this.current, page, this.session)), how.undo);
  }

  /** Halted because an undo or redo couldn't be saved; {@link rescue} may restore the tab to what the page shows. */
  get needsRescue(): boolean {
    return this.halted !== null;
  }

  /**
   * Makes the saved tab what the page shows: one write, refused if the tab changed since the page read it. On
   * `restored` the page should be reloaded; on anything else the tab is as it was, and the page stays halted.
   */
  async rescue(): Promise<RescueOutcome> {
    const halted = this.halted;
    if (!halted) return 'refused';
    const next = this.session.next;
    let ops: Json[];
    try {
      ops = diffPage(halted.saved, docToPage(this.current), this.session).ops;
    } catch {
      this.session.next = next;
      return 'refused';
    }
    const finish = (rev: number): RescueOutcome => {
      this.wal?.done(seqsOf(this.queued));
      this.queued = [];
      this.halted = null;
      this.rev = Math.max(this.rev, rev);
      return 'restored';
    };
    if (!ops.length) return finish(halted.rev);
    const opId = `${this.session.sess}.${this.opBase}.r${++this.calls}`;
    const member: DocMember = { verb: 'update', ref: { object: 'node', id: this.node }, payload: { ops, ifRev: halted.rev, strict: true } as DocMember['payload'] };
    let answer: DocCallAnswer & Json;
    try {
      answer = (await this.transport.call({ sess: this.session.sess, opId, member })) as DocCallAnswer & Json;
    } catch {
      return 'not_seen';
    }
    if (answer.verdict === 'allow') return finish(typeof answer.rev === 'number' ? answer.rev : halted.rev + 1);
    // Nothing landed: the ids it minted are free again.
    this.session.next = next;
    return answer.reason === 'guard_mismatch' ? 'changed_since' : 'refused';
  }

  /** Ops the page writes itself (a decision on a suggestion): the editor is shown what they make. */
  write(ops: Json[]): DocState {
    const { doc, results } = applyOps(this.current, ops, this.session, { erased: erasedIn(this.tab) });
    this.current = doc;
    // An insert laid again on the tab as read later has to make the same parts, not more of them.
    this.enqueue(ops.map((op, index) => (op.op === 'insert' && op.ids === undefined && results[index]!.minted ? { ...op, ids: results[index]!.minted } : op)));
    this.events.shadow(doc, 'local');
    this.pump();
    return doc;
  }

  /**
   * Takes back writes of the page's own that still wait ({@link write}; `these`: their ops), with what was made since
   * left as it is. Answers false, and changes nothing, when they are on their way or something made since needs them.
   * One that went out without an answer is taken back too: the tab is read before anything goes out again.
   */
  takeBack(these: (op: Json) => boolean): boolean {
    const taken = this.queued.filter(item => item.ops.every(these));
    if (!taken.length || this.recovered || this.queued.some(item => item.recovered || this.sending?.items.includes(item))) return false;
    const left = this.queued.filter(item => !taken.includes(item));
    let doc = this.madeOn();
    if (!doc) return false;
    try {
      for (const item of left) doc = applyOps(doc, item.ops, this.session, { erased: erasedIn(this.tab) }).doc;
    } catch (error) {
      if (error instanceof Refusal) return false;
      throw error;
    }
    this.queued = left;
    this.wal?.done(seqsOf(taken));
    this.basedOn = null;
    if (this.offline) this.keepBase();
    this.current = doc;
    this.events.shadow(doc, 'local');
    this.pump();
    return true;
  }

  /** A frame of someone else's write to this tab. */
  heard(frame: DocTabFrame): void {
    if (frame.tab !== this.tab || (frame.sess && frame.sess === this.session.sess)) return;
    if (frame.rev <= this.rev && !this.sending) return;
    this.stale = true;
    this.pump();
  }

  /** The server answers again: what waits for a retry goes now, and the waits start over. */
  retryNow(): void {
    this.tryNow();
  }

  /** The event stream came back after a gap: whatever was written meanwhile is read, and a waiting call goes now. */
  reconnected(): void {
    this.stale = true;
    this.missed = true;
    if (this.retry) this.tryNow();
    else this.pump();
  }

  /** Resolves once nothing is queued, out or being read (or nothing more will go out: the page's server closed it). */
  settled(): Promise<void> {
    if (this.halted || this.status === 'stopped' || (!this.busy && (!this.stale || this.held))) return Promise.resolve();
    return new Promise(done => this.waiters.push(done));
  }

  /**
   * While held, others' writes are not read in (the editor can't take them now: an input method is composing); the
   * page's own edits still go out. Letting go reads what came meanwhile.
   */
  hold(held: boolean): void {
    this.held = held;
    if (!held) this.pump();
  }

  /**
   * The tab is no longer in the doc: nothing more goes out. What waited, whether for a server out of reach, the rev of
   * the tab the page knew, and the log that keeps the edits (still open).
   */
  leave(): { edits: LeftEdits[]; at: number; offline: boolean; rev: number; wal: TabWal | null } {
    const waited = [...(this.recovered ?? []), ...(this.halted ? [] : this.queued)];
    if (waited.length) this.keepBase();
    const own = waited.some(item => !item.recovered) ? this.madeOn() : null;
    const { wal } = this;
    this.wal = null;
    this.stop();
    return { edits: waited.map(({ ops, base, recovered }) => ({ base: recovered ? (base?.doc ?? null) : own, ops })), at: waited.length ? madeAt(waited.at(-1)!) : 0, offline: this.apart, rev: this.rev, wal };
  }

  stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry.timer);
    this.retry = null;
    if (this.unsavedTimer) clearTimeout(this.unsavedTimer);
    this.unsavedTimer = null;
    this.forgetOnline();
    this.wal?.close();
    this.setStatus('stopped');
  }

  /**
   * The page's server no longer has this page open: nothing more goes out, and the page writes no more. What waits stays
   * in the write-ahead log, for the page that opens the doc again to send.
   */
  closed(): void {
    if (this.stopped) return;
    this.keepBase();
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry.timer);
    this.retry = null;
    if (this.unsavedTimer) clearTimeout(this.unsavedTimer);
    this.unsavedTimer = null;
    this.forgetOnline();
    this.setStatus('stopped', 'not_open');
    const waiters = this.waiters.splice(0);
    for (const done of waiters) done();
  }

  private take(diff: PageDiff, undo?: boolean): PageDiff {
    if (diff.ops.length) {
      this.current = diff.shadow;
      this.enqueue(diff.ops, undo);
      this.pump();
    }
    return diff;
  }

  /** Queues ops the page made, kept in the log first. */
  private enqueue(ops: Json[], undo?: boolean): void {
    this.localEdits++;
    const now = Date.now();
    for (const [id, at] of this.madeAt) {
      if (now - at <= MADE_KEPT_MS) continue;
      this.madeAt.delete(id);
      this.landedAt.delete(id);
    }
    for (const id of idsOfOps(ops)) this.madeAt.set(id, now);
    const seq = this.wal?.append(ops);
    this.queued.push({ ops, at: Date.now(), ...(seq !== undefined ? { seq } : {}), ...(undo ? { undo: true } : {}) });
    if (this.offline) this.keepBase();
  }

  /** The tab the page's own waiting edits were made on. */
  private madeOn(): DocState | null {
    if (!this.taken.length) return this.base.doc;
    try {
      const doc = this.taken.reduce((doc, ops) => applyOps(doc, ops, this.session, { erased: erasedIn(this.tab) }).doc, this.base.doc);
      this.base = { doc, rev: this.base.rev };
      this.taken = [];
      return doc;
    } catch (error) {
      if (error instanceof Refusal) return null;
      throw error;
    }
  }

  /** Keeps that in the log, for the page that sends the edits if this one is closed first. */
  private keepBase(): void {
    const first = this.queued.find(item => !item.recovered)?.seq;
    if (!this.wal || first === undefined || first === this.basedOn) return;
    const doc = this.madeOn();
    if (!doc) return;
    this.basedOn = first;
    this.wal.based(first, docToDisk({ ...doc, rev: this.base.rev }));
  }

  /** Sends what a page closed since left of this tab, if the page has nothing of its own under way. Resolves once it is taken over. */
  async takeLeft(): Promise<void> {
    if (this.wal && !this.stopped && !this.offline && !this.busy) await this.recover();
  }

  /** Takes what an earlier page left of this tab: it goes out before anything else waiting. */
  private async recover(): Promise<void> {
    const entries = await this.wal!.recover();
    if (!entries.length || this.stopped) return;
    const now = Date.now();
    this.recovered = entries.map(entry => ({
      ops: entry.ops,
      seq: entry.seq,
      at: now,
      madeAt: entry.at,
      recovered: true,
      ...(entry.opId ? { opId: entry.opId } : {}),
      ...(entry.sent ? { landed: true } : {}),
      ...(entry.base ? { base: { doc: docFromDisk(entry.base), rev: entry.base.rev } } : {}),
    }));
    if (entries.some(({ base }) => base)) this.apart = true;
    this.stale = true;
    this.pump();
  }

  private setStatus(status: SyncStatus, detail?: string): void {
    if (this.status === status && !detail) return;
    this.status = status;
    this.events.status?.(status, detail);
  }

  /** The status the page is in now; edits that waited long enough to count as unsaved are checked again later. */
  private refresh(): void {
    if (this.stopped) return;
    const oldest = this.queued[0]?.at ?? (this.recovered?.length ? Date.now() : null);
    if (this.unsavedTimer) clearTimeout(this.unsavedTimer);
    this.unsavedTimer = null;
    const waited = oldest === null ? 0 : Date.now() - oldest;
    if (oldest !== null && !this.offline && waited < UNSAVED_AFTER_MS) {
      this.unsavedTimer = setTimeout(() => {
        this.unsavedTimer = null;
        this.refresh();
      }, UNSAVED_AFTER_MS - waited);
    }
    let status: SyncStatus;
    if (this.offline) status = oldest !== null ? 'unsaved' : 'reconnecting';
    else if (oldest !== null && waited >= UNSAVED_AFTER_MS) status = 'unsaved';
    else if (oldest !== null || this.sending || this.renewing) status = 'saving';
    else if (this.reading || (this.stale && !this.held)) status = 'syncing';
    else status = 'saved';
    this.setStatus(status);
  }

  private pump(): void {
    if (this.stopped) return;
    if (this.sending || this.reading || this.renewing || this.retry) {
      // An edit made meanwhile may change what the page says (edits waiting while the server can't be reached).
      this.refresh();
      return;
    }
    if (this.recovered) {
      this.queued.unshift(...this.recovered);
      this.recovered = null;
    }
    if (this.stale && !this.held) {
      void this.reread();
      return;
    }
    // Nothing goes out unread after a while apart: it waits for the input method too.
    if (this.apart && this.stale) return this.refresh();
    if (!this.queued.length) {
      if (this.stale) return this.refresh();
      this.late = null;
      this.refresh();
      const waiters = this.waiters.splice(0);
      for (const done of waiters) done();
      return;
    }
    // Ops an earlier page sent go again alone under their call's opId; the page's own go together under a new one.
    const first = this.queued[0]!;
    let count = 1;
    while (count < this.queued.length && this.queued[count]!.opId === first.opId) count++;
    const items = this.queued.slice(0, count);
    const opId = first.opId ?? `${this.session.sess}.${this.opBase}.w${++this.calls}`;
    this.wal?.sent(seqsOf(items), opId);
    this.sending = { opId, items, replay: first.opId !== undefined && !first.unanswered };
    this.refresh();
    void this.send(opId, items.flatMap(item => item.ops), this.lateness(items));
  }

  /** When the first and the last of the edits going out were made, if they go out long after. */
  private lateness(items: readonly Pending[]): [from: number, to: number] | null {
    const times = items.filter(item => !item.mends).map(madeAt);
    if (times.length && (this.late || Date.now() - Math.min(...times) >= LATE_MS)) {
      this.late = [Math.min(...times, ...(this.late ?? [])), Math.max(...times, ...(this.late ?? []))];
    }
    return this.late;
  }

  private async send(opId: string, ops: Json[], typedOffline: [from: number, to: number] | null): Promise<void> {
    if (this.wal) await this.wal.flushed(WAL_WAIT_MS);
    if (this.stopped) return;
    const member: DocMember = { verb: 'update', ref: { object: 'node', id: this.node }, payload: { ops, ...(typedOffline ? { typedOffline } : {}) } as DocMember['payload'] };
    let answer: DocCallAnswer & Json;
    try {
      answer = (await this.transport.call({ sess: this.session.sess, opId, member })) as DocCallAnswer & Json;
    } catch (error) {
      if (await this.gone(error)) return this.closed();
      // Unreachable: the tab is read once it isn't, and the same call goes again (its opId makes a second landing a replay).
      for (const item of this.sending!.items) Object.assign(item, { opId, unanswered: true });
      this.sending = null;
      this.stale = true;
      this.unreachable(() => this.pump());
      return;
    }
    this.reachable();
    const sent = this.sending!;
    this.sending = null;
    if (answer.verdict === 'allow') {
      this.denials = 0;
      this.renewed = false;
      this.landed = Date.now();
      this.queued.splice(0, sent.items.length);
      this.wal?.done(seqsOf(sent.items));
      this.taken.push(ops);
      if (!this.queued.length && !this.recovered) {
        this.base = { doc: this.current, rev: this.base.rev };
        this.taken = [];
      }
      const rev = typeof answer.rev === 'number' ? answer.rev : undefined;
      if (rev !== undefined) for (const id of idsOfOps(sent.items.flatMap(item => item.ops))) this.landedAt.set(id, rev);
      if (rev !== undefined) {
        // A rev past ours plus this write: someone else wrote in between.
        if (rev > this.rev + (answer.noop || answer.replayed ? 0 : 1)) this.stale = true;
        this.rev = Math.max(this.rev, rev);
        if (!this.stale) this.base.rev = this.rev;
      }
      // What an earlier page sent is read back rather than taken from an answer the page didn't ask for.
      if (sent.replay) this.stale = true;
      // A restored undecide changes the tab beyond this write, and the page keeps no record of its decisions.
      if ((answer.undecided as { outcome?: string } | undefined)?.outcome === 'restored') this.stale = true;
      // Words written back to bring a suggestion back: the tab is read again, for its record (or, when the server had
      // none and the words went in plain, for what it holds).
      const results = Array.isArray(answer.results) ? (answer.results as Array<{ revived?: unknown; notRevived?: unknown }>) : [];
      for (const result of results) for (const id of [result.revived, result.notRevived]) if (typeof id === 'string') forgetErased(this.tab, id);
      if (results.some(result => typeof result.revived === 'string' || typeof result.notRevived === 'string')) this.stale = true;
      const undecided = sent.items.some(asked) && Array.isArray(answer.notices) ? (answer.notices as Json[]).flatMap(({ code, suggestId }) => (code === 'nothing_open' ? [String(suggestId)] : [])) : [];
      if (undecided.length) this.tellRejoined({ from: this.base.rev, to: this.rev, clashes: [], kept: [], aside: [], toCheck: [], undecided });
      if (!sent.replay) this.events.answered?.(answer, ops);
    } else if (answer.reason === 'not_your_session' && this.transport.renew && !this.renewed) {
      // Ids already minted under the old session still land: they are taken as given.
      this.renewed = true;
      this.renewing = true;
      const renewed = await this.transport.renew().catch(() => false);
      this.renewing = false;
      if (!renewed) return this.giveUp(answer.reason);
      this.stale = true;
    } else if (answer.reason === 'not_your_session' || answer.reason === 'not_writer') {
      return this.giveUp(answer.reason);
    } else if (TERMINAL.has(String(answer.reason))) {
      // Sent again it is refused again: what went out is dropped now (all of it when nothing may be written).
      const lost = answer.reason === 'locked' ? this.queued.length : sent.items.length;
      const items = this.queued.splice(0, lost);
      this.dropped.push(...items);
      this.wal?.done(seqsOf(items));
      this.terminal = String(answer.reason);
      this.denials = 0;
      this.stale = true;
    } else {
      this.denials++;
      if (this.denials >= DENIALS_BEFORE_GIVING_UP) {
        this.dropped.push(...this.queued);
        this.wal?.done(seqsOf(this.queued));
        this.queued = [];
        this.denials = 0;
      }
      this.stale = true;
    }
    this.pump();
  }

  /** Whether a rejected call or read means the page's server no longer has this page open. */
  private async gone(error: unknown): Promise<boolean> {
    if (!this.transport.gone) return false;
    return this.transport.gone(error).catch(() => false);
  }

  /** The server could not be reached: `again` runs after the next wait (sooner when the connection comes back). */
  private unreachable(again: () => void): void {
    if (this.stopped) return;
    const wait = this.backoff.fail();
    this.offline = true;
    this.apart = true;
    this.missed = true;
    this.keepBase();
    this.refresh();
    if (this.retry) clearTimeout(this.retry.timer);
    this.retry = { timer: setTimeout(() => this.runRetry(), wait), run: again };
  }

  private reachable(): void {
    this.backoff.succeed();
    this.offline = false;
  }

  private runRetry(): void {
    const retry = this.retry;
    if (!retry) return;
    clearTimeout(retry.timer);
    this.retry = null;
    if (!this.stopped) retry.run();
  }

  /** The connection is back: what waits for a retry goes now, and the waits start over. */
  private tryNow(): void {
    if (!this.retry) return;
    this.backoff.succeed();
    this.runRetry();
  }

  /** Nothing queued can land: the page shows the tab as the server holds it, and writes no more. */
  private async giveUp(reason: string): Promise<void> {
    this.dropped.push(...this.queued);
    // Edits the person may no longer make are let go; edits that lost their session wait for a page that has one.
    if (reason === 'not_writer') this.wal?.done(seqsOf(this.queued));
    this.queued = [];
    await this.reread(true);
    this.stopped = true;
    if (this.unsavedTimer) clearTimeout(this.unsavedTimer);
    this.unsavedTimer = null;
    this.setStatus('stopped', reason);
  }

  private async reread(dropped = false): Promise<void> {
    this.reading = true;
    this.stale = false;
    this.refresh();
    let tab: DocTabResponse;
    try {
      tab = await this.transport.read(this.tab);
    } catch (error) {
      this.reading = false;
      this.stale = true;
      if (dropped) {
        // Giving up: the page keeps what it shows.
        this.tellDropped([]);
        return;
      }
      if (await this.gone(error)) return this.closed();
      this.unreachable(() => this.pump());
      return;
    }
    this.reading = false;
    // Closed meanwhile: what waits is another page's by now, and is not written back to the log.
    if (this.stopped) return this.tellDropped([], this.terminal ?? undefined);
    this.reachable();
    const shown = this.current;
    const saved = docFromDisk(tab.doc as unknown as DiskDoc);
    this.passIdsOf(saved);
    const caught = this.missed && tab.rev > this.base.rev ? { before: this.madeOn() ?? this.base.doc, shown, after: saved, from: this.base.rev } : null;
    this.missed = false;
    const refused = (this.apart && this.rejoin(saved, tab.rev)) || this.rebase(saved);
    this.apart = false;
    const since = this.base.rev;
    for (const item of this.queued) {
      delete item.base;
      delete item.recovered;
    }
    this.base = { doc: saved, rev: tab.rev };
    this.taken = [];
    this.basedOn = null;
    const lost = [...this.dropped.splice(0), ...refused];
    const terminal = this.terminal;
    this.terminal = null;
    this.rev = tab.rev;
    this.events.suggestions?.(tab.suggestions);
    if (!dropped && !terminal && lost.some(item => item.undo && !item.landed)) return this.halt(shown, saved, tab.rev);
    this.events.shadow(this.current, lost.length || dropped ? 'refused' : 'remote');
    this.tellDropped(lost, terminal ?? undefined, since);
    if (caught) for (const listener of caughtUpListeners) listener(caught, this.tab);
    this.pump();
  }

  /**
   * Part of an undo or redo couldn't be saved: laying the tab as saved under the editor would take back text the
   * person just brought back, and a reload would lose it. The page keeps showing what it shows and writes no more, and
   * may restore the tab to it ({@link rescue}).
   */
  private halt(shown: DocState, saved: DocState, rev: number): void {
    this.current = shown;
    this.halted = { saved, rev };
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry.timer);
    this.retry = null;
    if (this.unsavedTimer) clearTimeout(this.unsavedTimer);
    this.unsavedTimer = null;
    this.setStatus('stopped', 'reseat_failed');
    if (this.events.undoLost) this.events.undoLost();
    else for (const listener of undoLostListeners) listener(this);
    const waiters = this.waiters.splice(0);
    for (const done of waiters) done();
  }

  /**
   * Says which words of dropped edits weren't saved (edits an earlier page may have landed say nothing). Dropped by a
   * refusal no retry gets past, it says so even without words.
   */
  private tellDropped(lost: readonly Pending[], reason?: string, since = this.base.rev): void {
    const all = [...this.dropped.splice(0), ...lost].filter(item => !item.landed);
    const words = textOfOps(all.flatMap(item => item.ops));
    if (!all.length && !reason) return;
    if (!this.events.unsaved) for (const listener of unsavedListeners) listener(words, this.tab, reason, since);
    else if (words || reason) this.events.unsaved(words, reason);
  }

  /**
   * Joins what waited with the tab as read; answers what found no place (and is dropped), or `null` when there is no
   * telling what others changed meanwhile.
   */
  private rejoin(doc: DocState, rev: number): Pending[] | null {
    const runs: Array<{ base: DocState | null; rev: number; items: Pending[] }> = [];
    for (const item of this.queued) {
      const last = runs.at(-1);
      if (item.base) runs.push({ base: item.base.doc, rev: item.base.rev, items: [item] });
      else if (last && last.items[0]!.recovered === item.recovered) last.items.push(item);
      else runs.push({ base: item.recovered ? null : this.madeOn(), rev: this.base.rev, items: [item] });
    }
    const found: Rejoin = { from: Math.min(rev, ...runs.map(run => run.rev)), to: rev, clashes: [], kept: [], aside: [], toCheck: [], undecided: [] };
    let next = doc;
    let repaired: Json[] = [];
    const lost: Pending[] = [];
    const left: Array<{ item: Pending; ops: Json[] }> = [];
    for (const { base, items } of runs) {
      if (!base) return null;
      const now = next;
      // One that went out and is no longer open may be this very choice: the server says so when it is sent again.
      const stale = items.filter(item => {
        const met = item.ops.flatMap(op => (op.op === 'decide' ? metElsewhere(String(op.suggestId), base, now) ?? [] : []));
        return met.includes('changed') || (met.includes('gone') && !asked(item));
      });
      found.undecided.push(...stale.flatMap(item => item.ops.flatMap(op => (op.op === 'decide' ? [String(op.suggestId)] : []))));
      this.wal?.done(seqsOf(stale));
      const steps = items.filter(item => !stale.includes(item));
      const joined = rejoin(base, now, steps.map(item => ({ ops: item.ops, landed: asked(item) && madeAlready(now, item.ops) })), this.session, erasedIn(this.tab), this.newSuggestion);
      if (!joined) return null;
      next = joined.doc;
      found.clashes.push(...joined.clashes);
      found.kept.push(...joined.kept);
      found.aside.push(...joined.aside);
      found.toCheck.push(...joined.toCheck);
      repaired = [...repaired, ...joined.repair];
      steps.forEach((item, index) => {
        if (joined.unplaced.size && idsOfOps(item.ops).some(id => joined.unplaced.has(id))) lost.push(item);
        left.push({ item, ops: joined.steps[index]! });
      });
    }
    const gone = left.filter(({ ops }) => !ops.length).map(({ item }) => item);
    const going = left.filter(({ ops }) => ops.length);
    this.wal?.done(seqsOf(gone));
    this.wal?.relaid(going.flatMap(({ item, ops }) => (item.seq === undefined ? [] : [{ seq: item.seq, ops: sameOps(item.ops, ops) ? item.ops : ops }])));
    const lostCopies = lost.map(item => ({ ...item }));
    this.queued = going.map(({ item, ops }) => {
      const { base: _base, recovered: _recovered, ...kept } = item;
      // Laid anew in one call with what mends it, so nobody sees one without the other.
      if (repaired.length && !(asked(item) && ops.some(({ op }) => op === 'decide'))) return { ops, at: kept.at, ...(kept.madeAt !== undefined ? { madeAt: kept.madeAt } : {}), ...(kept.seq !== undefined ? { seq: kept.seq } : {}), ...(kept.undo ? { undo: true } : {}) };
      return { ...kept, ops };
    });
    if (repaired.length) {
      this.enqueue(repaired);
      this.queued.at(-1)!.mends = true;
    }
    this.current = next;
    if ([found.clashes, found.kept, found.aside, found.toCheck, found.undecided].some(list => list.length)) this.tellRejoined(found);
    return lostCopies;
  }

  private tellRejoined(found: Rejoin): void {
    if (this.events.rejoined) this.events.rejoined(found);
    else for (const listener of rejoinedListeners) listener(found, this.tab);
  }

  /** Lays the queued ops on the tab as read; answers those refused (and dropped). */
  private rebase(doc: DocState): Pending[] {
    let next = doc;
    const refused: Pending[] = [];
    const kept: Pending[] = [];
    for (const item of this.queued) {
      // Left by an earlier page that sent it, and the tab has what it made: it landed then.
      if (asked(item) && madeAlready(next, item.ops)) {
        this.wal?.done(seqsOf([item]));
        continue;
      }
      try {
        next = applyOps(next, item.ops, this.session, { erased: erasedIn(this.tab) }).doc;
        kept.push(item);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        // Refused for it landed: what it takes away is gone.
        refused.push(item.unanswered && !idsOfOps(item.ops).length ? { ...item, landed: true } : item);
      }
    }
    this.wal?.done(seqsOf(refused));
    this.queued = kept;
    this.current = next;
    return refused;
  }
}

const sameOps = (a: readonly Json[], b: readonly Json[]): boolean => a.length === b.length && a.every((op, index) => op === b[index]);

/** What became, by the time of `now`, of a suggestion open in `was`; `null`: nothing. */
function metElsewhere(id: string, was: DocState, now: DocState): 'changed' | 'gone' | null {
  if (!proposalIds(was.blocks).includes(id)) return null;
  if (!proposalIds(now.blocks).includes(id)) return 'gone';
  return suggestionAsOf(was.blocks, id) === suggestionAsOf(now.blocks, id) ? null : 'changed';
}

/** When the person made it. */
const madeAt = (item: Pending): number => item.madeAt ?? item.at;

/** Whether a call carrying it went out before: it may have landed. */
const asked = (item: Pending): boolean => !!(item.landed || item.unanswered);

const seqsOf = (items: readonly Pending[]): number[] => items.flatMap(item => (item.seq === undefined ? [] : [item.seq]));

/** Eight hex digits, new for each sync, so a tab opened again does not take up its earlier sync's names. */
function nonce(): string {
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function safeWal(tab: string, sess: string): TabWal | null {
  try {
    return browserTabWal(tab, sess);
  } catch {
    return null;
  }
}

/** Calls `back` when the browser says it is online again; answers how to stop. */
function listenOnline(back: () => void): () => void {
  const target = typeof window !== 'undefined' ? window : null;
  if (!target?.addEventListener) return () => undefined;
  const listener = () => back();
  target.addEventListener('online', listener);
  return () => target.removeEventListener('online', listener);
}
