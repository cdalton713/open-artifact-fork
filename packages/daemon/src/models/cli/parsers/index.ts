/** The output reader of each `generate.output`. */

import type { HarnessGenerateOutput } from '@openartifactsai/protocol';
import { claudeStreamJsonParser } from './claude-stream-json.ts';
import { codexJsonlParser } from './codex-jsonl.ts';
import type { CliEvent, CliOutputParser } from './common.ts';
import { copilotJsonlParser } from './copilot-jsonl.ts';
import { cursorStreamJsonParser } from './cursor-stream-json.ts';
import { textParser } from './text.ts';

export type { CliErrorCode, CliEvent, CliOutputParser } from './common.ts';
export { cliError } from './common.ts';

const PARSERS: Record<HarnessGenerateOutput, () => CliOutputParser> = {
  text: textParser,
  'claude-stream-json': claudeStreamJsonParser,
  'cursor-stream-json': cursorStreamJsonParser,
  'copilot-jsonl': copilotJsonlParser,
  'codex-jsonl': codexJsonlParser,
};

/** A new reader for `output`. */
export function outputParser(output: HarnessGenerateOutput): CliOutputParser {
  return PARSERS[output]();
}

/** The formats whose text arrives as it is written. */
export function streams(output: HarnessGenerateOutput): boolean {
  return output === 'claude-stream-json' || output === 'cursor-stream-json' || output === 'copilot-jsonl';
}

/** Every event of a whole output, read in `chunks` (for tests and one-shot reads). */
export function parseOutput(output: HarnessGenerateOutput, chunks: Iterable<Uint8Array>): CliEvent[] {
  const parser = outputParser(output);
  const events: CliEvent[] = [];
  for (const chunk of chunks) events.push(...parser.push(chunk));
  events.push(...parser.end());
  return events;
}
