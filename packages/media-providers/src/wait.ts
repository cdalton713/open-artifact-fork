/**
 * Long runs (a video, a long piece of music): a progress line at least every 20 seconds while a request is open (a
 * page's call ends after 15 minutes without one), and a vendor's task asked after until it ends, is stopped, or runs
 * out of time. A stopped run, or one out of time, cancels the vendor's task on its way out (best effort).
 */

import { cancelledFailure, MediaFailure } from './failure.ts';
import { stopped } from './http.ts';
import type { Env, RunContext } from './providers/types.ts';

/** How often a vendor's task is asked after, ms. */
export const POLL_MS = 5000;
/** How often a progress line is sent while nothing else says the run is alive, ms. */
export const HEARTBEAT_MS = 20_000;
/** How long a vendor's task is waited for at most, seconds (`options.waitSeconds` asks for less). */
export const MAX_WAIT_SECONDS = 25 * 60;
/** How long a cancel of a vendor's task may take, ms: the daemon ends the process 2 s after asking it to stop. */
export const CANCEL_MS = 1500;

/**
 * Shorter intervals for the package's own tests, from the environment. The daemon hands a command only the variables
 * a command line needs, never these.
 */
const POLL_ENV = 'OPEN_ARTIFACTS_MEDIA_POLL_MS';
const HEARTBEAT_ENV = 'OPEN_ARTIFACTS_MEDIA_HEARTBEAT_MS';

/** A number of ms from the environment, from 10 up to `most`; else `most`. */
function msFrom(env: Env, name: string, most: number): number {
  const n = Number(env[name]);
  return Number.isFinite(n) && n >= 10 && n <= most ? Math.floor(n) : most;
}

export const pollMsOf = (env: Env): number => msFrom(env, POLL_ENV, POLL_MS);
export const heartbeatMsOf = (env: Env): number => msFrom(env, HEARTBEAT_ENV, HEARTBEAT_MS);

/** How long to wait for a vendor's task, seconds: `options.waitSeconds` (at most 25 minutes), else 25 minutes. */
export function waitSecondsOf(options: Record<string, unknown>): number {
  const n = options.waitSeconds;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.min(n, MAX_WAIT_SECONDS) : MAX_WAIT_SECONDS;
}

/** The request's options for the vendor: without the ones this package reads itself (`waitSeconds`). */
export function vendorOptions(options: Record<string, unknown>): Record<string, unknown> {
  const { waitSeconds: _wait, ...rest } = options;
  return rest;
}

/** Whole seconds since `start` (ms). */
export const secondsSince = (start: number): number => Math.round((Date.now() - start) / 1000);

/** A wait in words: `25 minutes`, `90 seconds`. */
function waitWords(ms: number): string {
  if (ms >= 120_000) return `${Math.round(ms / 60_000)} minutes`;
  const seconds = Math.round(ms / 100) / 10;
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
}

type ProgressLine = Parameters<RunContext['progress']>[0];

/** Runs `work`, sending `line()` as a progress line every heartbeat for as long as it lasts. */
export async function withHeartbeat<T>(ctx: RunContext, line: () => ProgressLine, work: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => ctx.progress(line()), heartbeatMsOf(ctx.env));
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}

/** Waits `ms`; rejects with `cancelled` as soon as the run is stopped. */
export function pause(ms: number, signal: AbortSignal, label: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(cancelledFailure(label));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(cancelledFailure(label));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** A vendor's task, as {@link waitForTask} asks after it. */
export interface VendorTask<T> {
  /** One look: the result once it is finished, else what it is doing (`queued`, `running`); rejects when it failed. */
  check(signal: AbortSignal): Promise<{ done: T } | { note: string }>;
  /** Asks the vendor to stop it; never rejects, takes at most {@link CANCEL_MS}. */
  cancel(): Promise<void>;
}

/**
 * Asks after a vendor's task until it ends, once every poll interval, with a progress line each time (`done`: the
 * seconds since `start`). Past the deadline (`options.waitSeconds`, else 25 minutes from `start`) the task is cancelled
 * and the run fails with `upstream_error`, saying how long it waited; a stopped run cancels it and fails with
 * `cancelled`.
 */
export async function waitForTask<T>(ctx: RunContext, task: VendorTask<T>, start: number, what: string): Promise<T> {
  const waitMs = waitSecondsOf(ctx.options) * 1000;
  const deadline = start + waitMs;
  const every = pollMsOf(ctx.env);
  try {
    for (;;) {
      const look = await task.check(ctx.signal);
      if ('done' in look) return look.done;
      ctx.progress({ done: secondsSince(start), note: look.note });
      const left = deadline - Date.now();
      if (left <= 0) {
        await task.cancel();
        throw new MediaFailure('upstream_error', `${ctx.label}: ${what} was not ready after ${waitWords(waitMs)} of waiting; the task was cancelled.`);
      }
      await pause(Math.min(every, left), ctx.signal, ctx.label);
    }
  } catch (error) {
    if (stopped(ctx.signal)) {
      await task.cancel();
      throw cancelledFailure(ctx.label);
    }
    throw error;
  }
}
