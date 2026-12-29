import { SYSTEM_TIMERS, type SyncTimers } from './transport.ts';

export interface BoardConnection {
  offline(): boolean;
  listen(changed: () => void): () => void;
}

/** Allow a brief room reconnect. A browser going offline takes effect immediately. */
export function roomLink(browser: BoardConnection, watch?: (signal: (open: boolean) => void) => () => void, timers: SyncTimers = SYSTEM_TIMERS): BoardConnection {
  let unavailable = false;
  return {
    offline: () => unavailable || browser.offline(),
    listen(changed) {
      const stopBrowser = browser.listen(changed);
      let opened = false;
      let alarm: unknown;
      const stopRoom = watch?.(online => {
        timers.clearTimeout(alarm);
        if (online) {
          opened = true;
          if (!unavailable) return;
          unavailable = false;
          changed();
        } else if (opened) {
          alarm = timers.setTimeout(() => {
            unavailable = true;
            changed();
          }, 2000);
        }
      });
      return () => {
        timers.clearTimeout(alarm);
        stopRoom?.();
        stopBrowser();
      };
    },
  };
}

/** A missing stream or a cached listing needs a clean snapshot. A brief outage can expire on its own. */
export class RecoveryWindow {
  private waiting = false;
  private down: boolean;
  private pending = 0;
  private until: number | undefined;
  private readonly stop: () => void;

  constructor(link: BoardConnection | undefined, clock: () => number, reset: () => void) {
    this.now = clock;
    this.reset = reset;
    this.down = link?.offline() ?? false;
    this.stop = link?.listen(() => {
      if (link.offline()) {
        this.down = true;
        this.until = undefined;
      } else if (this.down && !this.waiting) this.until = this.now() + 45000;
    }) ?? (() => {});
  }
  private readonly now: () => number;
  private readonly reset: () => void;

  dispose(): void { this.stop(); }

  needsSnapshot(): boolean { return this.waiting; }

  cached(): void {
    this.waiting = true;
    this.down = true;
    this.until = undefined;
  }

  snapshot(pending: boolean): void {
    if (pending) return;
    this.down = false;
    this.waiting = false;
    this.until = undefined;
    this.reset();
  }

  offline(): boolean {
    if (this.pending === 0 && this.until !== undefined && this.now() >= this.until) this.snapshot(false);
    return this.down;
  }

  track<T>(write: Promise<T>): Promise<T> {
    this.pending++;
    const settled = (): void => {
      this.pending--;
      if (this.until !== undefined) this.until = this.now() + 45000;
    };
    void write.then(settled, settled);
    return write;
  }
}
