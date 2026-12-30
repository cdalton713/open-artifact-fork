/**
 * Loading on demand in Pi (the rules every adapter keeps are in `@openartifactsai/protocol`'s `on-demand.ts`): the
 * artifact tools are registered but not active, and a session starts with `open_artifacts` in their place.
 *
 * Which tools a session has is Pi's own record, the active set, and nothing is kept beside it: Pi writes the set down in
 * the session and restores it when the session is resumed, forked or moved to another branch, and `--tools` and
 * `--exclude-tools` act on it. Tools added during a turn are in its next request.
 *
 * Pi puts the prompt's sections together when a turn starts, so tools that come during one bring their instructions in
 * `open_artifacts`'s answer. While that answer is in the conversation, the section stays the short one.
 */
import { ENTRY_TOOL, ENTRY_TOOL_DEFINITION, entryToolAnswer, onDemandPrompt, sessionPrompt } from '@openartifactsai/protocol';
import type { PiContext, PiExtensionAPI } from './pi.ts';

/** What {@link ENTRY_TOOL}'s result keeps in the session beside its text. */
interface EntryDetails {
  tools: string[];
  /** The text has the instructions. */
  instructions: boolean;
}

export interface OnDemand {
  /** The artifact tools were registered (again): their names now. */
  registered(names: readonly string[]): void;
  /** `session_start`: Pi restored the session's tools, if it had any. */
  started(): void;
  /** Gives the session its tools, for good. Does nothing where it has them, or may not have them. */
  give(): void;
  /** The short text, where the next turn's prompt is to have that; `undefined` where it is to have the instructions. */
  shortPrompt(selected: readonly string[], ctx: PiContext): string | undefined;
}

/** Whether the instructions are in the conversation, in an answer of {@link ENTRY_TOOL} that no compaction took out. */
function instructionsGiven(ctx: PiContext): boolean {
  const branch = ctx.sessionManager.getBranch?.() ?? [];
  for (let i = branch.length - 1; i >= 0; i--) {
    const { type, message } = branch[i]!;
    if (type === 'compaction') return false;
    if (message?.role === 'toolResult' && message.toolName === ENTRY_TOOL && !message.isError && (message.details as EntryDetails | undefined)?.instructions) return true;
  }
  return false;
}

export function onDemand(pi: PiExtensionAPI, options: { prompt: () => string }): OnDemand {
  let names: readonly string[] = [];
  /** The model was told of {@link ENTRY_TOOL}: it stays when the others come, so that the request's start does too. */
  let offered = false;
  const active = (): string[] => pi.getActiveTools();
  const had = (tools: readonly string[]): string[] => names.filter((name) => tools.includes(name));
  /** The artifact tools this session may have. */
  const allowed = (): string[] => had(pi.getAllTools().map((tool) => tool.name));

  const give = (): void => {
    const now = active();
    // Without the entry tool, someone else chose the session's tools (`--tools`, another extension): they stay as chosen.
    if (!now.includes(ENTRY_TOOL) || had(now).length) return;
    pi.setActiveTools([...now.filter((name) => name !== ENTRY_TOOL || offered), ...allowed()]);
  };

  pi.registerTool({
    name: ENTRY_TOOL,
    label: 'Open Artifacts',
    description: ENTRY_TOOL_DEFINITION.description,
    parameters: ENTRY_TOOL_DEFINITION.inputSchema,
    defaultActive: false,
    execute: async (_id, _params, _signal, _onUpdate, ctx) => {
      give();
      const tools = had(active());
      const given = instructionsGiven(ctx);
      const text = entryToolAnswer(tools, given ? 'given' : sessionPrompt(options.prompt(), (name) => tools.includes(name)));
      return { content: [{ type: 'text', text }], details: { tools, instructions: tools.length > 0 && !given } satisfies EntryDetails };
    },
  });

  return {
    registered(now) {
      const added = now.filter((name) => !names.includes(name));
      const has = names.length > 0 && had(active()).length > 0;
      names = now;
      // A daemon of another version has one more tool: a session that has the others gets it too.
      if (has && added.length) pi.setActiveTools([...active(), ...added]);
    },
    started() {
      const now = active();
      offered = now.includes(ENTRY_TOOL);
      if (offered || had(now).length) return;
      const tools = allowed();
      if (!tools.length) return;
      // Where the entry tool is left out (`--exclude-tools open_artifacts`), the session has the others from its start.
      const entry = pi.getAllTools().some((tool) => tool.name === ENTRY_TOOL);
      pi.setActiveTools([...now, ...(entry ? [ENTRY_TOOL] : tools)]);
    },
    give,
    shortPrompt(selected, ctx) {
      offered ||= selected.includes(ENTRY_TOOL);
      const tools = had(selected);
      const waits = !tools.length && selected.includes(ENTRY_TOOL) && allowed().length > 0;
      return waits || (tools.length && selected.includes(ENTRY_TOOL) && instructionsGiven(ctx)) ? onDemandPrompt(options.prompt(), ENTRY_TOOL) : undefined;
    },
  };
}
