/**
 * The `agents` engine's contract (`open-artifacts agents … --json`), from the command line's own source: its codes and
 * their English sentences, and the shapes it prints. One file, imported by path, with no imports of its own: the main
 * process and the window's page take only what they use from it. Beside it, what both sides of this app share about
 * it and that needs no Node: the folders a project's copy of the skill may go under, and reading an error's arguments
 * back from its English.
 */
export {
  AGENT_CODES,
  agentText,
  type AgentAction,
  type AgentCode,
  type AgentMessage,
  type AgentMethod,
  type AgentPluginSource,
  type AgentPluginState,
  type AgentsActionResult,
  type AgentsReport,
} from '../../../packages/daemon/src/agent-apps/contract.ts';

/** The folders a project's copy of the skill may go under (`--subdir`), the first the default. */
export const PROJECT_SUBDIRS = ['.agents/skills', '.claude/skills'] as const;
export type ProjectSubdir = (typeof PROJECT_SUBDIRS)[number];

/**
 * The arguments of a sentence the engine said in English, read back from its template (`{name}` each), or null when
 * the sentence is not that template's. An action's error carries only its code and its English (with a fix after it).
 */
export function errorArgs(template: string, message: string): Record<string, string> | null {
  const names: string[] = [];
  const source = template
    .split(/(\{\w+\})/)
    .map((part) => {
      const name = /^\{(\w+)\}$/.exec(part)?.[1];
      if (!name) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      names.push(name);
      return '([\\s\\S]*?)';
    })
    .join('');
  const match = new RegExp(`^${source}`).exec(message);
  if (!match) return null;
  return Object.fromEntries(names.map((name, i) => [name, match[i + 1] ?? '']));
}
