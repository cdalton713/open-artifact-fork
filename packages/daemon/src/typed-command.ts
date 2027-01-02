/**
 * What a hook adds to a message that begins with `/open-artifacts`. An app may send the command as it was typed (Copilot
 * CLI with `-p`, Codex), and a small model then answers a small request (`/open-artifacts translate <a sentence>`) in
 * its reply: the skill it would have to load says so, but it never loads it.
 *
 * Only at the message's start, where it is the command and not a word about it.
 */

import type { HookInput } from './hook-dialects.ts';

const COMMAND = /^\s*[/$]open-artifacts(?::open-artifacts)?[ \t]+([\p{L}\p{N}][^\s]*)/u;

/** These ask for a template or a type, and quickstart is not their first step (`skill.ts`). */
const NOT_ARTIFACTS = new Set(['new-template', 'new-type']);

export const TYPED_COMMAND =
  '(The person typed the /open-artifacts command: it ends in an artifact, however small the request, never in an answer in your reply instead. For a new one, first call Artifact {action: "quickstart", type, intent}; type is the word after the command, as it is, when it names a type or a template.)';

/** The line for a hook's input, or null when its message is not the command. */
export function typedCommandNote(input: HookInput): string | null {
  const word = typeof input.prompt === 'string' ? COMMAND.exec(input.prompt)?.[1] : undefined;
  return word && !NOT_ARTIFACTS.has(word) ? TYPED_COMMAND : null;
}
