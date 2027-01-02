#!/usr/bin/env node
/**
 * The media providers as a command source:
 *
 *   bin.ts describe    standard input: {"v": 1, "config": {...}} (or nothing) → one MediaSourceDescription line
 *   bin.ts run         standard input: one MediaCommandRequest → {"progress": …} lines, then {"result": …} or {"error": …}
 *   bin.ts providers   the catalog: a JSON array of MediaProviderInfo (no network)
 *
 * The key is read from OPEN_ARTIFACTS_MEDIA_KEY only. Exit code: 0 answered, 1 an error line, 2 a wrong command.
 *
 * SIGTERM or SIGINT stops a run (the daemon's cancel or time limit; it sends SIGKILL 2 s later): a vendor's task it
 * waits for is cancelled, and it answers `cancelled` within 1.5 s whatever is still going.
 */

import { describeSource, providerCatalog, runRequest } from './index.ts';
import { keyOf } from './run.ts';
import { MediaFailure, scrubDeep, scrubKey, toMediaFailure } from './failure.ts';
import type { MediaCommandLine } from '@openartifactsai/protocol';

const USAGE = `usage: open-artifacts-media <describe | run | providers>
  describe    reads {"v": 1, "config": {...}} on standard input (or nothing); prints what the source can do
  run         reads one media command request on standard input; prints progress lines, then a result or an error
  providers   prints the vendors this package knows
The key is read from the environment variable OPEN_ARTIFACTS_MEDIA_KEY.
`;

const key = keyOf(process.env);
const write = (value: unknown): void => void process.stdout.write(`${JSON.stringify(scrubDeep(value, key))}\n`);
const log = (text: string): void => void process.stderr.write(`${scrubKey(text, key)}\n`);

/** Standard input, whole ('' when it is a terminal, empty or closed). */
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of process.stdin) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  } catch {
    return '';
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Standard input as JSON; undefined when it is empty. */
async function readJson(): Promise<unknown> {
  const text = (await readStdin()).trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new MediaFailure('invalid_request', 'Standard input is not JSON.');
  }
}

async function main(command: string | undefined): Promise<number> {
  if (command === 'providers') {
    write(providerCatalog());
    return 0;
  }
  if (command === 'describe') {
    try {
      const given = await readJson();
      const config = given && typeof given === 'object' && !Array.isArray(given) ? (given as { config?: unknown }).config : undefined;
      write(await describeSource(config, process.env));
      return 0;
    } catch (error) {
      const failure = toMediaFailure(error, 'The media source');
      write({ error: { code: failure.code, message: failure.message } });
      return 1;
    }
  }
  if (command === 'run') {
    const stop = new AbortController();
    let answered = false;
    const answer = (line: MediaCommandLine): void => {
      if (answered) return;
      if (!('progress' in line)) answered = true;
      write(line);
    };
    const onStop = (name: string): void => {
      if (stop.signal.aborted) return;
      stop.abort(new Error(`stopped by ${name}`));
      // The daemon ends the process 2 s after asking: answer before then, whatever is still going.
      setTimeout(() => {
        answer({ error: { code: 'cancelled', message: 'The media source was stopped.' } });
        process.exit(1);
      }, 1500).unref();
    };
    process.on('SIGTERM', () => onStop('SIGTERM'));
    process.on('SIGINT', () => onStop('SIGINT'));
    let request: unknown;
    try {
      request = await readJson();
    } catch (error) {
      const failure = toMediaFailure(error, 'The media source');
      answer({ error: { code: failure.code, message: failure.message } });
      return 1;
    }
    const last = await runRequest(request, process.env, answer, log, stop.signal);
    return 'result' in last ? 0 : 1;
  }
  process.stderr.write(USAGE);
  return 2;
}

main(process.argv[2]).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    log(`open-artifacts-media: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    write({ error: { code: 'upstream_error', message: 'The media source failed unexpectedly.' } });
    process.exitCode = 1;
  },
);
