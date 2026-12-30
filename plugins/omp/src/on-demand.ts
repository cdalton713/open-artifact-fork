/**
 * Loading on demand in OMP (the rules every adapter keeps are in `@openartifactsai/protocol`'s `on-demand.ts`): the
 * artifact tools are registered but inactive, and a session starts with `open_artifacts` in their place.
 *
 * Which tools a session has is OMP's own active set. OMP does not restore it when a session is resumed or forked, and
 * keeps it when `/new` replaces the session in place, so each start and each switch reads the session's history: one
 * that had the tools gets them back, a new one waits for them.
 *
 * OMP takes the system prompt when a turn starts, so tools that come during one bring their instructions in
 * `open_artifacts`'s answer. While that answer is in the conversation, the prompt stays the short one.
 */
import { ENTRY_TOOL, ENTRY_TOOL_DEFINITION, entryToolAnswer, onDemandPrompt, sessionPrompt } from '@openartifactsai/protocol';
import type { OmpContext, OmpExtensionAPI } from './omp.ts';

/** The `customType` of the entry a session keeps once it has the tools (not sent to the model). */
export const GIVEN_ENTRY = 'open-artifacts.tools';

/** What {@link ENTRY_TOOL}'s result keeps in the session beside its text. */
interface EntryDetails {
  tools: string[];
  /** The text has the instructions. */
  instructions: boolean;
}

export interface OnDemand {
  /** The artifact tools were registered (again): their names now. */
  registered(names: readonly string[]): Promise<void>;
  /** The extension is in a session from here on: `session_start`, or `/new`, `/resume` and `/fork` in place. */
  begin(ctx: OmpContext): Promise<void>;
  /** Gives the session its tools, for good. Does nothing where it has them, or may not have them. */
  give(): Promise<void>;
  /** The short text, where the next turn's prompt is to have that; `undefined` where it is to have the instructions. */
  shortPrompt(ctx: OmpContext): string | undefined;
}

/** Whether the instructions are in the conversation, in an answer of {@link ENTRY_TOOL} that nothing took out. */
function instructionsGiven(ctx: OmpContext): boolean {
  const branch = ctx.sessionManager.getBranch?.() ?? [];
  for (let i = branch.length - 1; i >= 0; i--) {
    const { type, message } = branch[i]!;
    if (type === 'compaction' || type === 'reset_boundary') return false;
    if (message?.role === 'toolResult' && message.toolName === ENTRY_TOOL && !message.isError && (message.details as EntryDetails | undefined)?.instructions) return true;
  }
  return false;
}

export function onDemand(omp: OmpExtensionAPI, options: { prompt: () => string }): OnDemand {
  let names: readonly string[] = [];
  /** The model was told of {@link ENTRY_TOOL}: it stays when the others come. */
  let offered = false;
  /** This extension made the tools active, not the person's settings or `--tools`. */
  let gave = false;
  const active = (): string[] => omp.getActiveTools?.() ?? [];
  const had = (tools: readonly string[]): string[] => names.filter((name) => tools.includes(name));
  /** The artifact tools this session may have. */
  const allowed = (): string[] => had((omp.getAllTools?.() ?? []).map((tool) => tool.name));

  const give = async (): Promise<void> => {
    const now = active();
    // Without the entry tool, someone else chose the session's tools (its agent, `--tools`): they stay as chosen.
    if (!now.includes(ENTRY_TOOL) || had(now).length) return;
    const tools = allowed();
    if (!tools.length) return;
    gave = true;
    await omp.setActiveTools?.([...now.filter((name) => name !== ENTRY_TOOL || offered), ...tools]);
    omp.appendEntry?.(GIVEN_ENTRY, { tools });
  };

  omp.registerTool({
    name: ENTRY_TOOL,
    label: 'Open Artifacts',
    description: ENTRY_TOOL_DEFINITION.description,
    parameters: ENTRY_TOOL_DEFINITION.inputSchema,
    loadMode: 'essential',
    execute: async (_id, _params, _signal, _onUpdate, ctx) => {
      offered = true;
      await give();
      const tools = had(active());
      const given = instructionsGiven(ctx);
      const text = entryToolAnswer(tools, given ? 'given' : sessionPrompt(options.prompt(), (name) => tools.includes(name)));
      return { content: [{ type: 'text', text }], details: { tools, instructions: tools.length > 0 && !given } satisfies EntryDetails };
    },
  });

  return {
    async registered(now) {
      const first = !names.length;
      const keep = gave ? now : first ? [] : had(active());
      names = now;
      // A daemon of another version describes them differently. OMP turns an inactive tool off again when it is registered
      // again: a session that has them keeps them, with one the daemon has more.
      if (keep.length) await omp.setActiveTools?.([...new Set([...active(), ...keep])]);
    },
    async begin(ctx) {
      const used = (ctx.sessionManager.getBranch?.() ?? []).flatMap((entry) => {
        if (entry.type === 'custom' && entry.customType === GIVEN_ENTRY) return ['given'];
        return entry.message?.role === 'toolResult' && entry.message.toolName ? [entry.message.toolName] : [];
      });
      offered = used.includes(ENTRY_TOOL);
      const now = active();
      // A session that may not have the tools has no use for the one that adds them.
      if (now.includes(ENTRY_TOOL) && !allowed().length) return void (await omp.setActiveTools?.(now.filter((name) => name !== ENTRY_TOOL)));
      const has = had(now);
      const before = used.includes('given') || had(used).length > 0;
      if (before) await give();
      else if (has.length && gave) {
        gave = false;
        await omp.setActiveTools?.([...now.filter((name) => !has.includes(name) && name !== ENTRY_TOOL), ENTRY_TOOL]);
      }
    },
    give,
    shortPrompt(ctx) {
      const now = active();
      offered ||= now.includes(ENTRY_TOOL);
      if (!now.includes(ENTRY_TOOL)) return undefined;
      const waits = !had(now).length && allowed().length > 0;
      return waits || (had(now).length && instructionsGiven(ctx)) ? onDemandPrompt(options.prompt(), ENTRY_TOOL) : undefined;
    },
  };
}
