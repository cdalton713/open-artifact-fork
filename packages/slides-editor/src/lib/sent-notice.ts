/**
 * How long the outcome of a request to the agent is shown. People go to the
 * agent's window right after sending, and a toast's own clock stops while
 * this window is not in front: a request that got through is timed here
 * instead, so its notice is gone when they come back. One that failed keeps
 * the toasts' own time.
 */

import type { AgentResultMessage } from '@openartifactsai/editor-kit';

/** How long the notice of a request that got through stays. */
export const SENT_NOTICE_MS = 6000;

/** What is needed of the toasts. */
export interface Toasts {
  add(message: AgentResultMessage & { timeout?: number }): string;
  close(id: string): void;
}

export function showSendOutcome(toasts: Toasts, message: AgentResultMessage, failed: boolean): void {
  if (failed) {
    toasts.add(message);
    return;
  }
  const id = toasts.add({ ...message, timeout: 0 });
  setTimeout(() => toasts.close(id), SENT_NOTICE_MS);
}
