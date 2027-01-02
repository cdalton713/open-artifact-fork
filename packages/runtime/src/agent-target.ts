/**
 * The page's side of `agent_target` (protocol `shell.ts`): the offer the Shell made, the questions asked of it and their
 * answers. `connectShell` has one; a page that is itself inside a page of a type server makes its own.
 */

import type { AgentTarget, AgentTargetOffer, AgentTargetResult, AgentWaiting, EmbedRect } from '@openartifactsai/protocol';

/**
 * Which agent session gets the person's comments, chosen in a menu the Shell draws over the page. The page only gets
 * words to show ({@link AgentTarget}); nothing changes hands before {@link ShellAgentTarget.apply}.
 */
export interface ShellAgentTarget {
  /** What the page's buttons say; `null` where the person cannot choose, and until the Shell says hello. */
  readonly offer: AgentTargetOffer | null;
  /** What comments wait for and how the person goes on, also where they cannot choose; `null` when they do not wait. */
  readonly waiting: AgentWaiting | null;
  /** Opens the menu beside `rect` (viewport pixels), on the person's press. `pick`: what is chosen now. */
  menu(rect: EmbedRect, pick?: string | null): Promise<AgentTargetResult>;
  /** Opens the menu of models of a chosen new session. */
  models(rect: EmbedRect, pick: string): Promise<AgentTargetResult>;
  /** Hands the artifact to the choice. A new session takes a moment to start. */
  apply(pick: string): Promise<AgentTargetResult>;
  /** Opens the session that has the artifact, or the app it waits for again. */
  again(): Promise<AgentTargetResult>;
  /** Opens an app with a new session for the artifact. */
  fresh(): Promise<AgentTargetResult>;
  /** Called when `offer` or `waiting` changed, and with a choice whose words changed. */
  onChange(handler: (target: AgentTarget | null) => void): () => void;
}

/** What {@link createAgentTarget} returns: the choice, and where the Shell's messages about it go in. */
export interface AgentTargetLink {
  target: ShellAgentTarget;
  /** A `chrome_hello`, `agent_target_r` or `agent_target_ev` of the Shell. */
  hear(message: object): void;
  /** Dismisses every open question and stops calling back. */
  dispose(): void;
}

/** How long a question that needs no person waits for the Shell: longer than an app may take to start a session. */
const TIMEOUT_MS = 60_000;

/** `post` sends a message to the Shell. */
export function createAgentTarget(post: (message: Record<string, unknown> & { openArtifacts: 'agent_target' }) => void): AgentTargetLink {
  let offer: AgentTargetOffer | null = null;
  let away: AgentWaiting | null = null;
  let seq = 0;
  const waiting = new Map<string, (result: AgentTargetResult) => void>();
  const handlers = new Set<(target: AgentTarget | null) => void>();
  const ask = (message: Record<string, unknown>, timeoutMs = 0): Promise<AgentTargetResult> => {
    if (!offer && !away) return Promise.resolve({ is: 'dismissed' });
    const id = `t${++seq}`;
    return new Promise((resolve) => {
      // The menu waits for the person; what the Shell does by itself always ends, unless the Shell went away.
      const timer = timeoutMs ? setTimeout(() => waiting.delete(id) && resolve({ is: 'failed', error: 'The Open Artifacts page did not answer. Reload it, then look in the app before you send again.' }), timeoutMs) : undefined;
      waiting.set(id, (result) => (clearTimeout(timer), resolve(result)));
      post({ ...message, openArtifacts: 'agent_target', id });
    });
  };
  return {
    target: {
      get offer() {
        return offer;
      },
      get waiting() {
        return offer?.waiting ?? away;
      },
      menu: (rect, pick) => ask({ op: 'menu', rect, ...(pick ? { pick } : {}) }),
      models: (rect, pick) => ask({ op: 'models', rect, pick }),
      apply: (pick) => ask({ op: 'apply', pick }, TIMEOUT_MS),
      again: () => ask({ op: 'again' }, TIMEOUT_MS),
      fresh: () => ask({ op: 'fresh' }, TIMEOUT_MS),
      onChange(handler) {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
    },
    hear(message) {
      const { openArtifacts, agentTarget, agentWaiting, id, result, target } = message as { openArtifacts?: unknown; agentTarget?: AgentTargetOffer; agentWaiting?: AgentWaiting; id?: unknown; result?: AgentTargetResult; target?: AgentTarget };
      if (openArtifacts === 'chrome_hello') {
        const said = agentTarget && typeof agentTarget === 'object' && typeof agentTarget.choose === 'string' ? agentTarget : null;
        const waits = !said && agentWaiting && typeof agentWaiting === 'object' && typeof agentWaiting.text === 'string' ? agentWaiting : null;
        const changed = JSON.stringify([said, waits]) !== JSON.stringify([offer, away]);
        offer = said;
        away = waits;
        if (changed) for (const handler of handlers) handler(null);
      } else if (openArtifacts === 'agent_target_r') {
        const answer = typeof id === 'string' ? waiting.get(id) : undefined;
        if (!answer || !result || typeof result.is !== 'string') return;
        waiting.delete(id as string);
        answer(result);
      } else if (openArtifacts === 'agent_target_ev' && target && typeof target.pick === 'string') {
        for (const handler of handlers) handler(target);
      }
    },
    dispose() {
      for (const answer of waiting.values()) answer({ is: 'dismissed' });
      waiting.clear();
      handlers.clear();
    },
  };
}
