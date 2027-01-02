/**
 * In-process CLI helper for daemon tests: invokes `runCli` without spawning a Node.js child process per command while
 * preserving the test home, disabled browser launch, and isolated env/cwd/stdin behavior.
 */

import { TEST_HOME } from './helpers.ts';
import { runCli, type CliRunOptions, type CliRunResult } from '../src/bin/cli-main.ts';

export type { CliRunOptions, CliRunResult };

/** Runs the `open-artifacts` CLI in-process with `TEST_HOME` and `OPEN_ARTIFACTS_BROWSER=none` as defaults. */
export function runTestCli(args: readonly string[], options: CliRunOptions = {}): Promise<CliRunResult> {
  return runCli(args, {
    ...options,
    env: {
      OPEN_ARTIFACTS_HOME: TEST_HOME,
      OPEN_ARTIFACTS_BROWSER: 'none',
      ...options.env,
    },
  });
}
