/** When what failed is tried again. The change stream starting again ends any wait (see `retrySync`). */

import { isArtifactError } from '@openartifactsai/runtime';

/** The longest wait, ms: it repeats for as long as the server does not answer. */
export const LONGEST_WAIT_MS = 30_000;
const WAITS: readonly number[] = [200, 2000, 5000, 10_000, 20_000];

/** The wait after the n-th failure in a row (n from 1), ms. */
export function retryWait(failures: number): number {
  return WAITS[failures - 1] ?? LONGEST_WAIT_MS;
}

/** False for a save the server would refuse again: the batch is malformed, or what it is for is gone. */
export function mayPassLater(error: unknown): boolean {
  return !isArtifactError(error, 'invalid') && !isArtifactError(error, 'not_found');
}
