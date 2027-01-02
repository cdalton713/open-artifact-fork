/**
 * Loading on demand in OpenCode (the rules every adapter keeps are in `@openartifactsai/protocol`'s `on-demand.ts`):
 * every tool is registered, `open_artifacts` too, and each request takes one side out (`session.hook('context')`).
 *
 * OpenCode asks before every request, with the session's id, its conversation and the tools its agent may use. A
 * conversation that has asked for the tools, or used them, has them: that also holds for a session resumed in another
 * process, or forked. {@link OnDemand} adds what the conversation does not show: a comment about to be delivered, and a
 * session whose compaction took the proof away.
 */
import { ENTRY_TOOL, ENTRY_TOOL_DEFINITION, entryToolAnswer, needsArtifactTools, onDemandPrompt, sessionPrompt } from '@openartifactsai/protocol';
import type { OpenCodeMessage, OpenCodeSessionContext, OpenCodeTool } from './opencode.ts';

/** How OpenCode gives the model this plugin's skill, whoever took it up: `/open-artifacts`, or the model itself. */
const SKILL_CONTENT = '<skill_content name="open-artifacts">';

/** What the conversation says: whether it needs the tools, and whether the model called {@link ENTRY_TOOL}. */
function conversation(messages: readonly OpenCodeMessage[], names: readonly string[]): { needs: boolean; entered: boolean } {
  let needs = false;
  let entered = false;
  for (const { role, content } of messages) {
    for (const part of typeof content === 'string' ? [{ type: 'text', text: content }] : (content ?? [])) {
      if (part.type === 'text' && typeof part.text === 'string') {
        // Only what was said to the model: its own answers may name the command to the person.
        needs ||= role === 'user' && (needsArtifactTools(part.text) || part.text.includes(SKILL_CONTENT));
      } else if (part.type === 'tool-call' && part.name) {
        entered ||= part.name === ENTRY_TOOL;
        needs ||= part.name === ENTRY_TOOL || names.includes(part.name) || (part.name === 'skill' && JSON.stringify(part.input ?? null).includes('"open-artifacts"'));
      }
    }
  }
  return { needs, entered };
}

export class OnDemand {
  /** The sessions that have the tools, for good. */
  private readonly given = new Set<string>();
  /** The artifact tools each session's agent may use, as its last request had them. */
  private readonly allowed = new Map<string, string[]>();

  /** The session has the tools from its next request on. */
  give(sessionID: string): void {
    this.given.add(sessionID);
  }

  /** The session is gone. */
  forget(sessionID: string): void {
    this.given.delete(sessionID);
    this.allowed.delete(sessionID);
  }

  /**
   * Takes out of the request the tools it is not to have, and answers the prompt that goes with the rest. `names`: the
   * artifact tools; `prompt`: the always-on prompt.
   */
  context(event: OpenCodeSessionContext, names: readonly string[], prompt: string): string {
    const { sessionID, tools } = event;
    // An OpenCode that does not say what the request has: from the start, as nothing can be taken out.
    if (!tools) return prompt;
    const allowed = names.filter((name) => Object.hasOwn(tools, name));
    this.allowed.set(sessionID, allowed);
    const { needs, entered } = conversation(event.messages ?? [], names);
    if (needs) this.give(sessionID);
    // An agent that may not use the entry tool could not ask for the others: it has them from the start.
    if (allowed.length && Object.hasOwn(tools, ENTRY_TOOL) && !this.given.has(sessionID)) {
      for (const name of allowed) delete tools[name];
      return onDemandPrompt(prompt, ENTRY_TOOL);
    }
    // A conversation with a call of it keeps it.
    if (!allowed.length || !entered) delete tools[ENTRY_TOOL];
    return sessionPrompt(prompt, (name) => allowed.includes(name));
  }

  /** The entry tool. `names`: the artifact tools now. */
  tool(names: () => readonly string[]): OpenCodeTool {
    return {
      name: ENTRY_TOOL,
      description: ENTRY_TOOL_DEFINITION.description,
      input: ENTRY_TOOL_DEFINITION.inputSchema,
      options: { codemode: false },
      execute: async (_input, { sessionID }) => {
        this.give(sessionID);
        return { content: entryToolAnswer(this.allowed.get(sessionID) ?? names()), metadata: { openArtifacts: true } };
      },
    };
  }
}
