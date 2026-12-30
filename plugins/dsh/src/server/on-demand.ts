/**
 * Loading on demand: a session starts with a short text and one small tool, and gets the artifact tools with their
 * instructions when it first needs them, so a session that makes no artifact does not carry them.
 *
 * DSH takes an agent's messages out of its inbox (`agent/inbox/claimed`) right before it reads the agent's tools and
 * system prompt for the step. Both decisions are made there, so what a message needs is in the same request (the rules
 * every adapter keeps are in `@openartifactsai/protocol`'s `on-demand.ts`):
 *
 * - An agent's first message: the tools are held back (`tools.restrict` on the agent's own scope) unless the message
 *   needs them or the session had them before. By then the app's own tool filter is on: an agent that has no `Artifact`
 *   tool is left as it is, with nothing to offer it.
 * - Any later message that needs them gives them back: a comment or a request from a page, `/open-artifacts`, or the
 *   address of an artifact or a type. So does the agent itself, with {@link ENTRY_TOOL}.
 *
 * Where the model calls tools from programs (the `ptc` preset), nothing is held back: DSH writes every tool of the app
 * into one text there, and sends all of it again when one comes. That is about 50,000 characters of the app's own tools,
 * so such an agent has our tools from its start, in their lean form and with the instructions that go with it
 * ({@link OnDemand.brief}). Registered on the agent's own scope, they stand before the app-wide ones of the same name.
 *
 * Given back, they stay: taking them away again would change the request's start, which the model has cached, and leave
 * it with a history of tools it does not have. A session that is resumed or forked keeps them for the same reason.
 */
import { ENTRY_TOOL, ENTRY_TOOL_DEFINITION, entryToolAnswer, needsArtifactTools, WAKE_SOURCE_KIND } from '@openartifactsai/protocol';
import type { DshAgent, DshInboxMessage, DshSession, DshToolDefinition, DshTools } from './dsh.ts';

/** What the plugin tells {@link OnDemand}. */
export interface OnDemandHost {
  /** The names of the tools registered now. */
  tools(): readonly string[];
  /** Whether the agent can use the tool now (true where this DSH does not say). */
  has(agent: object, tool: string): boolean;
  /** Whether the agent's model calls the tools from programs, not one by one. */
  programs(agent: object): boolean;
  /** The tools in their lean form (`lean-tools.ts` in `@openartifactsai/protocol`), for an agent that has them from its start. */
  lean(): DshToolDefinition[];
  warn(message: string): void;
}

/** Whether a message cannot be answered without the tools. */
export function needsTools(message: DshInboxMessage | undefined): boolean {
  if (message?.source?.kind === WAKE_SOURCE_KIND) return true;
  return (message?.content ?? []).some((part) => typeof part?.text === 'string' && needsArtifactTools(part.text));
}

/** What the session's last request carried: its tools by name, and whether its system prompt had the instructions. */
function carried(session: DshSession | undefined): { tools: readonly string[]; instructions: boolean } {
  const tools = (session?.requestHeader?.()?.tools ?? []).map((tool) => tool.name);
  // Where the model calls tools from programs, its requests name the program tool alone: the instructions tell.
  const instructions = (session?.deriveMessages?.() ?? []).some(
    (message) => message.role === 'system' && (message.content ?? []).some((part) => typeof part?.text === 'string' && part.text.includes('<making_artifacts>')),
  );
  return { tools, instructions };
}

export class OnDemand {
  private readonly host: OnDemandHost;
  /** Agents made while the plugin was on that have not had their first message. */
  private readonly fresh = new WeakSet<object>();
  /** The agents whose tools are held back, with what gives them back. */
  private readonly held = new Map<object, { tools: DshTools; restrictions: Array<() => void> }>();
  /** The agents that have the lean tools from their start, with the short instructions, and what removes them. */
  private readonly briefed = new Map<object, Array<() => void>>();
  /** What removes the entry tool from the agents that got it. */
  private readonly entries = new Map<object, () => void>();

  constructor(host: OnDemandHost) {
    this.host = host;
  }

  /** `agent/created`. An agent from before the plugin was on never comes here, and keeps its tools. */
  created(agent: object | undefined): void {
    if (agent) this.fresh.add(agent);
  }

  /** `agent/inbox/claimed`: the agent reads `message` in the step DSH is about to put together. */
  claimed(agent: DshAgent | undefined, message: DshInboxMessage | undefined): void {
    if (!agent) return;
    const needs = needsTools(message);
    if (!this.fresh.delete(agent)) {
      if (needs) this.release(agent);
      return;
    }
    try {
      if (!this.host.has(agent, 'Artifact')) return;
      const before = carried(agent.session);
      const had = before.instructions || this.host.tools().some((name) => before.tools.includes(name));
      if (this.host.programs(agent)) {
        // One that had the whole instructions keeps them: another text would be sent on top of them.
        if (!before.instructions) this.trim(agent);
        return;
      }
      const holds = !had && !needs;
      if (holds) this.hold(agent);
      // Also where its last request had it: the request's start, which the model has cached, stays as it was.
      if (holds || before.tools.includes(ENTRY_TOOL)) this.offer(agent);
    } catch (error) {
      // Without a way to hold them back, the session has them from the start.
      this.release(agent);
      this.host.warn(`the artifact tools are there from the start: ${(error as Error).message}`);
    }
  }

  /** `agent/disposed`: DSH takes down what was on the agent's scope. */
  disposed(agent: object | undefined): void {
    if (!agent) return;
    this.held.delete(agent);
    this.entries.delete(agent);
    this.briefed.delete(agent);
  }

  /** Whether the agent's tools are held back now. */
  holds(agent: object | undefined): boolean {
    return agent !== undefined && this.held.has(agent);
  }

  /** Whether the agent has the lean tools from its start, with the short instructions. */
  brief(agent: object | undefined): boolean {
    return agent !== undefined && this.briefed.has(agent);
  }

  /** Gives the agent its tools, for good. */
  release(agent: object): void {
    const held = this.held.get(agent);
    this.held.delete(agent);
    for (const lift of held?.restrictions ?? []) lift();
  }

  /** A tool the daemon added after sessions began: held back from the same ones. */
  added(name: string): void {
    for (const { tools, restrictions } of this.held.values()) restrictions.push(tools.restrict!({ deny: [name] }));
  }

  /** The plugin goes off: every agent as it was. */
  close(): void {
    for (const agent of [...this.held.keys()]) this.release(agent);
    for (const remove of [...this.entries.values(), ...[...this.briefed.values()].flat()]) remove();
    this.entries.clear();
    this.briefed.clear();
  }

  private hold(agent: DshAgent): void {
    const tools = agent.ctx!.tools!;
    if (typeof tools.restrict !== 'function') throw new Error('this DSH cannot hold a tool back from one agent');
    this.held.set(agent, { tools, restrictions: [tools.restrict({ deny: [...this.host.tools()] })] });
  }

  /** The lean tools for this agent alone, of those it may use. */
  private trim(agent: DshAgent): void {
    const tools = agent.ctx?.tools;
    if (!tools) throw new Error('this DSH gives an agent no tools of its own');
    const removed = this.host
      .lean()
      .filter((tool) => this.host.has(agent, tool.name))
      .map((tool) => tools.register(tool))
      .filter((remove): remove is () => void => typeof remove === 'function');
    this.briefed.set(agent, removed);
  }

  /** Registers the entry tool for this agent alone. */
  private offer(agent: DshAgent): void {
    if (this.entries.has(agent)) return;
    const remove = agent.ctx?.tools?.register(this.entryTool());
    this.entries.set(agent, typeof remove === 'function' ? (remove as () => void) : () => undefined);
  }

  private entryTool(): DshToolDefinition {
    return {
      name: ENTRY_TOOL,
      description: ENTRY_TOOL_DEFINITION.description,
      parameters: { type: 'object', properties: {} },
      output: { schema: {}, render: (_args, value) => [{ type: 'text', text: String(value) }] },
      execute: async (_args, exec) => {
        const agent = exec?.agent;
        if (agent) this.release(agent);
        return entryToolAnswer(this.host.tools().filter((name) => !agent || this.host.has(agent, name)));
      },
    };
  }
}
