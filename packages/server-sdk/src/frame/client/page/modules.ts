/** The modules of a page that load the first time the shell asks for them (review, translation, print). */

import { post, type Fields } from './frame.ts';

/** How long a module's script has to hand over its handler. */
const MODULE_LOAD_MS = 15_000;
/** How often a module that fails as it starts is tried again, before its commands are left unanswered. */
const MOST_STARTS = 20;
/** What a module gets when it starts. */
export interface ModuleStart {
  send: (message: Fields) => void;
  /** Script errors the page had before the module came (the first ten), for the module that takes them. */
  errors: string[];
}
export type Command = (message: Fields) => void;

const earlyErrors: string[] = [];
const noteEarlyError = (error: unknown): void => {
  if (earlyErrors.length < 10) earlyErrors.push(error instanceof Error ? error.message : String(error));
};
const onEarlyError = (ev: ErrorEvent): void => noteEarlyError(ev.message);
const onEarlyRejection = (ev: PromiseRejectionEvent): void => noteEarlyError(ev.reason);

/**
 * A module of the page's origin, loaded the first time the shell sends it a command. Its script hands its handler to
 * a one-time global; commands that come meanwhile wait for it (at most 32). One that never loads, or throws as it
 * starts, drops them, and the next command tries again. `given`: what else the module gets when it starts.
 */
export function onDemand(slot: string, src: string, takesErrors = false, given: object = {}): Command {
  let handle: Command | null = null;
  let waiting: Fields[] | null = null;
  let failedStarts = 0;
  return (command) => {
    if (handle) return handle(command);
    if (failedStarts >= MOST_STARTS) return;
    if (waiting) {
      if (waiting.length < 32) waiting.push(command);
      return;
    }
    waiting = [command];
    let over = false;
    const done = (): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      Reflect.deleteProperty(window, slot);
      if (!handle) waiting = null;
    };
    const timer = setTimeout(done, MODULE_LOAD_MS);
    Object.defineProperty(window, slot, {
      configurable: true,
      value: (start: (env: ModuleStart) => Command) => {
        if (handle || over) return;
        let started: Command;
        try {
          started = start({ send: post, errors: takesErrors ? [...earlyErrors] : [], ...given });
        } catch (error) {
          failedStarts++;
          done();
          throw error;
        }
        // From here on the module hears the page's errors itself.
        if (takesErrors) {
          removeEventListener('error', onEarlyError);
          removeEventListener('unhandledrejection', onEarlyRejection);
          earlyErrors.length = 0;
        }
        handle = started;
        const queued = waiting ?? [];
        waiting = null;
        done();
        for (const m of queued) started(m);
      },
    });
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    const gone = (): void => {
      script.remove();
      done();
    };
    script.addEventListener('load', gone);
    script.addEventListener('error', gone);
    (document.head || document.documentElement).append(script);
  };
}

/** Keeps the script errors of the page until the module that takes them has loaded. */
export function keepEarlyErrors(): void {
  addEventListener('error', onEarlyError);
  addEventListener('unhandledrejection', onEarlyRejection);
}
