/**
 * Idle waits: how a session whose app can start a turn from a background hook hears that messages wait for it.
 *
 * Claude Code runs a plugin's monitor only in its terminal. In its desktop app nothing told an idle session of a comment:
 * it stayed in the inbox until the person wrote in the session. There the plugin's `Stop` hook leaves
 * `open-artifacts watch --rewake` running in the background, which holds one wait here (`session.idle`) and ends with exit
 * code 2 once messages wait; Claude Code then starts a turn, whose `UserPromptSubmit` hook hands them over.
 *
 * A wait takes nothing from the inbox: when the turn does not start, the messages are still there for the next one. A
 * session has one wait at a time: each `Stop` starts a new one, and the one before it ends (`replaced`).
 *
 * The artifact's page says whether a session listens ({@link IdleWaits.listening}). Between two waits of one hook, and
 * while the turn a wait started begins, no wait is open for a moment; the session still listens then.
 */

/** How long after the last message came a wait answers, ms: several comments sent at once start one turn. */
export const IDLE_SETTLE_MS = 1500;

/** How long a session whose wait's time was up, or whose turn ended, still listens with no wait open, ms: its hook asks again. */
export const IDLE_AGAIN_MS = 10_000;

/** How long a session a wait just woke still listens, ms: Claude Code starts the turn, whose first hook takes the messages. */
export const IDLE_TURN_START_MS = 20_000;

/** How an idle wait ended: messages wait, a newer wait of the session took its place, or its time was up. */
export type IdleWaitEnd = 'messages' | 'replaced' | 'timeout';

interface OpenWait {
  end: (how: IdleWaitEnd) => void;
  /** Looks at the inbox once it has been quiet for the settle time. */
  settle: () => void;
}

/** The open idle waits, one per session key. */
export class IdleWaits {
  private readonly open = new Map<string, OpenWait>();
  /** Sessions with no wait open that listen all the same, until their time is up. */
  private readonly between = new Map<string, ReturnType<typeof setTimeout>>();
  /** Sessions whose hook has waited here, and whose process was not seen to go away: one comes back after each turn. */
  private readonly returning = new Set<string>();
  private readonly waits: (key: string) => boolean;
  private readonly settleMs: number;
  private readonly againMs: number;
  private readonly turnStartMs: number;
  private readonly changed: (key: string) => void;

  /** `waits`: whether messages wait in the inbox of a session key now. `changed`: {@link listening} says something else of a key. */
  constructor(options: { waits: (key: string) => boolean; settleMs?: number; againMs?: number; turnStartMs?: number; changed?: (key: string) => void }) {
    this.waits = options.waits;
    this.settleMs = options.settleMs ?? IDLE_SETTLE_MS;
    this.againMs = options.againMs ?? IDLE_AGAIN_MS;
    this.turnStartMs = options.turnStartMs ?? IDLE_TURN_START_MS;
    this.changed = options.changed ?? (() => undefined);
  }

  /** Resolves once messages have waited for `key` for the settle time, those already there included. */
  wait(key: string, timeoutMs: number, signal?: AbortSignal): Promise<IdleWaitEnd> {
    const listened = this.listening(key);
    // The new wait takes the place of the old one before that ends: the session listens throughout.
    const before = this.open.get(key);
    return new Promise((resolve) => {
      let settling: ReturnType<typeof setTimeout> | undefined;
      let gone = false;
      const wait: OpenWait = {
        end: (how) => {
          clearTimeout(settling);
          clearTimeout(timer);
          signal?.removeEventListener('abort', aborted);
          if (this.open.get(key) === wait) {
            this.open.delete(key);
            if (gone) {
              this.returning.delete(key);
              this.changed(key);
            } else this.stay(key, how === 'messages' ? this.turnStartMs : this.againMs);
          }
          resolve(how);
        },
        settle: () => {
          clearTimeout(settling);
          // The hook that runs at the end of the same turn, or a call of the agent's, may have taken them meanwhile.
          settling = setTimeout(() => {
            if (this.waits(key)) wait.end('messages');
          }, this.settleMs);
          settling.unref?.();
        },
      };
      const aborted = (): void => {
        gone = true;
        wait.end('timeout');
      };
      const timer = setTimeout(() => wait.end('timeout'), timeoutMs);
      timer.unref?.();
      signal?.addEventListener('abort', aborted, { once: true });
      this.open.set(key, wait);
      before?.end('replaced');
      this.returning.add(key);
      this.leave(key);
      if (!listened) this.changed(key);
      if (signal?.aborted) aborted();
      else if (this.waits(key)) wait.settle();
    });
  }

  /** The session listens for `ms` more with no wait open. */
  private stay(key: string, ms: number): void {
    this.leave(key);
    const timer = setTimeout(() => {
      this.between.delete(key);
      if (!this.open.has(key)) this.changed(key);
    }, ms);
    timer.unref?.();
    this.between.set(key, timer);
  }

  private leave(key: string): void {
    clearTimeout(this.between.get(key));
    this.between.delete(key);
  }

  /** A turn of `key` ended: its hook, when it has waited here before, waits again in a moment. */
  turnEnded(key: string): void {
    if (this.returning.has(key) && !this.open.has(key)) this.stay(key, this.againMs);
  }

  /** Messages came to wait for `key`. */
  queued(key: string): void {
    this.open.get(key)?.settle();
  }

  /** Whether a message that comes for `key` now starts a turn in its session. */
  has(key: string | null | undefined): boolean {
    return !!key && this.open.has(key);
  }

  /** Whether the session of `key` hears of its messages by a wait: one is open, or was a moment ago and comes back. */
  listening(key: string | null | undefined): boolean {
    return !!key && (this.open.has(key) || this.between.has(key));
  }

  /** Ends every wait (the daemon closes). */
  close(): void {
    for (const wait of [...this.open.values()]) wait.end('timeout');
    for (const key of [...this.between.keys()]) this.leave(key);
  }
}
