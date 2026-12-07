/**
 * A round's conversation as the one prompt text a command line takes. A single user turn is passed as it is; a longer
 * conversation is written out turn by turn, oldest first, each under a role marker, ending with a line that asks for
 * the next assistant reply. The platform's instructions go first, marked, when the command has no `${system}` argument.
 */

import type { Turn } from '@openartifactsai/model-gateway';

const MARKER: Record<Turn['role'], string> = { user: 'User', assistant: 'Assistant', tool: 'Tool results' };

function turnText(turn: Turn): string {
  if (turn.role === 'tool') return turn.results.map((result) => `${result.isError ? '[error] ' : ''}${result.id}: ${result.content}`).join('\n\n');
  return turn.content;
}

/** The prompt of a round; `system` is left out when it goes through its own argument. */
export function renderPrompt(turns: readonly Turn[], system?: string): string {
  const parts: string[] = [];
  if (system?.trim()) parts.push(`<instructions>\n${system.trim()}\n</instructions>`);
  const only = turns.length === 1 && turns[0]!.role === 'user' ? turns[0]! : null;
  if (only) parts.push(turnText(only));
  else {
    parts.push('<conversation>');
    for (const turn of turns) parts.push(`[${MARKER[turn.role]}]\n${turnText(turn)}`);
    parts.push('</conversation>');
    parts.push('Write the next reply of the Assistant in this conversation, and only that reply, without a role marker.');
  }
  const prompt = parts.join('\n\n');
  // An argument parser would take a prompt that starts with "-" for an option.
  return prompt.startsWith('-') ? `\n${prompt}` : prompt;
}
