/**
 * Waiting for a long job a tool started (a video, say): the mapping's `wait` names the tool asked how the job is going
 * (`MediaToolWait` in `@openartifactsai/protocol`'s media-tools.ts). It is data only: the first answer gives the job's
 * id, then that one tool is asked, `every` seconds (never less than 5), until an answer no longer says the job still
 * runs. The asking stops at the kind's time limit, when the call is cancelled, and when the daemon stops (its signal).
 */

import { MEDIA_TOOL_WAIT_MIN_SECONDS, mediaToolArgs, mediaToolPending, mediaToolTaskOf, mediaToolTexts, type MediaToolResultLike, type MediaToolWait } from '@openartifactsai/protocol';
import { MediaFailure } from './command.ts';

/** How often a job is asked after when the mapping does not say, seconds. */
const EVERY_DEFAULT_SECONDS = 10;

/** What {@link waitForJob} needs. */
export interface ToolWaitParams {
  wait: MediaToolWait;
  /** The bound tool's answer: it gives the job's id. */
  first: MediaToolResultLike;
  /** The values the call's arguments were made of (`{task}` is added). */
  values: Record<string, unknown>;
  /** Calls the mapping's wait tool (and only it) with these arguments, within `timeoutMs`. */
  ask(args: Record<string, unknown>, timeoutMs: number): Promise<MediaToolResultLike>;
  /** The longest one question may take, ms. */
  callMaxMs: number;
  /** When the whole call must have ended (the kind's time limit), ms since the epoch. */
  deadline: number;
  signal: AbortSignal;
  label: string;
  /** The run's limit in words, as the call's failure says it (`30 minutes, the time this video may take`). */
  limit?: string;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const cancelled = (): MediaFailure => new MediaFailure('cancelled', 'The call was cancelled.');

/** Waits `ms`, or less when `signal` aborts (it then throws). The timer never keeps the process alive. */
export function sleepFor(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const done = (): void => {
      signal.removeEventListener('abort', stop);
      resolve();
    };
    const timer = setTimeout(done, Math.max(0, ms));
    (timer as { unref?: () => void }).unref?.();
    const stop = (): void => {
      clearTimeout(timer);
      reject(cancelled());
    };
    signal.addEventListener('abort', stop, { once: true });
  });
}

/** A tool's text in a few words. */
const said = (result: MediaToolResultLike): string => mediaToolTexts(result).join(' ').replace(/\s+/g, ' ').trim().slice(0, 300);

/**
 * The answer that ends a long job: the first that does not say the job still runs (it has the files, or says why
 * not). Throws a {@link MediaFailure}: no job's id, an error answer, the time limit, a cancelled call.
 */
export async function waitForJob(p: ToolWaitParams): Promise<MediaToolResultLike> {
  const now = p.now ?? Date.now;
  const sleep = p.sleep ?? sleepFor;
  const task = mediaToolTaskOf(p.first, p.wait);
  if (!task) throw new MediaFailure('upstream_error', `${p.label} answered no job to wait for${said(p.first) ? `: ${said(p.first)}` : '.'}`);
  const every = Math.max(MEDIA_TOOL_WAIT_MIN_SECONDS, p.wait.every ?? EVERY_DEFAULT_SECONDS) * 1000;
  const args = mediaToolArgs(p.wait.args, { ...p.values, task });
  const late = (): MediaFailure =>
    new MediaFailure('upstream_error', `${p.label} did not finish within ${p.limit ?? 'the time allowed for it'}; it is no longer asked after. The service may still make it, and charge for it.`);
  for (;;) {
    const left = p.deadline - now();
    if (left <= 0) throw late();
    await sleep(Math.min(every, left), p.signal);
    if (p.signal.aborted) throw cancelled();
    const rest = p.deadline - now();
    if (rest <= 0) throw late();
    const answer = await p.ask(args, Math.min(p.callMaxMs, rest));
    if (answer.isError === true) throw new MediaFailure('upstream_error', `${p.label}: ${said(answer) || 'the job failed.'}`);
    if (!mediaToolPending(answer, p.wait)) return answer;
  }
}
