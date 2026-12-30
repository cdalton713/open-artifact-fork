/**
 * Loading on demand, for adapters that give the model the tools themselves (DSH, Pi, OMP, OpenCode): a session starts
 * with a short text ({@link onDemandPrompt}) and one small tool, and gets the artifact tools with their instructions
 * when it first needs them. A session that makes no artifact then does not carry them.
 *
 * Every adapter keeps the same rules, each with its app's own means:
 *
 * - What needs the tools brings them at once, in the same request: `/open-artifacts`, the address of an artifact or a
 *   type ({@link needsArtifactTools}), and a comment or a request from a page. The agent itself asks with
 *   {@link ENTRY_TOOL}.
 * - Once there, they stay, also when the session is resumed or forked: taking them away would change the request's
 *   start, which the model has cached, and leave it with a history of tools it does not have.
 * - A session that may not use the tools gets neither the text nor the small tool.
 */
import type { ToolInputSchema } from './tools.ts';

/** When a session gets the artifact tools and their instructions: from its start, or when it first needs them. */
export type ToolLoading = 'always' | 'on-demand';

/** The tool a session has instead of the others until it needs them. */
export const ENTRY_TOOL = 'open_artifacts';

/** {@link ENTRY_TOOL} as the model reads it. */
export const ENTRY_TOOL_DEFINITION: { name: string; description: string; inputSchema: ToolInputSchema } = {
  name: ENTRY_TOOL,
  description: 'Adds the Open Artifacts tools and their instructions to this session. Call it once, before anything else you do with an artifact.',
  inputSchema: { type: 'object', properties: {} },
};

/** `/open-artifacts` as a word (Pi writes it `/skill:open-artifacts`), or an address of ours (`open-artifacts://…`). */
const ASKS = /(?:^|\s)\/(?:skill:)?open-artifacts(?![\w-])|\bopen-artifacts:\/\//;

/** Whether what the person wrote cannot be answered without the artifact tools. */
export function needsArtifactTools(text: string): boolean {
  return ASKS.test(text);
}

/**
 * What {@link ENTRY_TOOL} answers. `names`: the artifact tools the session has now. `instructions`: their prompt, where
 * the app cannot change the system prompt before its next turn; `'given'`: they are in the conversation already.
 */
export function entryToolAnswer(names: readonly string[], instructions?: string): string {
  if (!names.length) return 'This session may not use the Open Artifacts tools.';
  const has = `This session has the Open Artifacts tools now (${names.join(', ')}), and their instructions`;
  if (instructions === 'given') return `${has}, given earlier in this conversation. Go on with the request.`;
  return instructions ? `${has}, which follow. Read them, then go on with the request.\n\n${instructions}` : `${has}. Go on with the request.`;
}
