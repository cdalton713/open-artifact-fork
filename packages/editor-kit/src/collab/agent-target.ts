/**
 * Whom a comment goes to, where the person can choose in the comment itself: the session that has the artifact,
 * another one, or a new one (`ShellConnection.agentTarget`). The Shell draws the menu and knows the sessions; this
 * keeps what the page shows of each choice, by the draft it was made in, and hands the artifact on when that draft is
 * sent. Without an offer from the Shell (a site, a guest, an older Shell) there is nothing to choose and comments go
 * where they always did. What a comment waits for when no session takes it up by itself (`waiting`) can come without the
 * choice: on a site, its owner still goes on on their own computer.
 *
 * A draft is named by the write it becomes: `new`, `reply:<thread>`, `edit:<message>`, `all` (every open comment).
 */

import type { AgentTarget, AgentTargetOffer, AgentTargetResult, AgentWaiting, ShellAgentTarget, ShellConnection } from '@openartifactsai/runtime';
import { create } from 'zustand';

export interface AgentTargetState {
  /** What the buttons say; `null`: the person cannot choose here. */
  offer: AgentTargetOffer | null;
  /** What comments wait for now, and how the person goes on; `null` when they do not wait, or it is not theirs to do. */
  waiting: AgentWaiting | null;
  chosen: Readonly<Record<string, AgentTarget>>;
  /** Why a draft's choice did not take the artifact, in the person's language. The draft is still there. */
  failed: Readonly<Record<string, string>>;
  /** The draft whose menu is open: its box stays as it is meanwhile, though the page has no focus. */
  open: string | null;
}

const EMPTY: AgentTargetState = { offer: null, waiting: null, chosen: {}, failed: {}, open: null };

export const useAgentTargets = create<AgentTargetState>(() => EMPTY);

let shell: ShellAgentTarget | null = null;

const without = <T>(all: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> => {
  if (!(key in all)) return all;
  const { [key]: _, ...rest } = all;
  return rest;
};

/** Follows what the Shell offers; returns a function that stops. */
export function followAgentTarget(connection: Pick<ShellConnection, 'agentTarget'> | null | undefined): () => void {
  const from = connection?.agentTarget ?? null;
  shell = from;
  useAgentTargets.setState({ ...EMPTY, offer: from?.offer ?? null, waiting: from?.waiting ?? null }, true);
  if (!from) return () => {};
  const stop = from.onChange((target) => {
    if (!target) return useAgentTargets.setState(from.offer ? { offer: from.offer, waiting: from.waiting } : { ...EMPTY, waiting: from.waiting });
    // The choice reads differently now: its app has said which models it has.
    useAgentTargets.setState(({ chosen }) => ({
      chosen: Object.fromEntries(Object.entries(chosen).map(([draft, had]) => [draft, had.pick === target.pick ? target : had])),
    }));
  });
  return () => {
    stop();
    if (shell !== from) return;
    shell = null;
    useAgentTargets.setState(EMPTY, true);
  };
}

/** Whom the person chose for a draft; `null` when it goes to the session that has the artifact. */
export const agentTargetOf = (draft: string): AgentTarget | null => useAgentTargets.getState().chosen[draft] ?? null;

/** Forgets the choice of a draft that was sent or dropped. */
export function dropAgentTarget(draft: string): void {
  useAgentTargets.setState(({ chosen, failed }) => ({ chosen: without(chosen, draft), failed: without(failed, draft) }));
}

/** A button's place, as the Shell needs it to put the menu beside it. */
type Button = Pick<Element, 'getBoundingClientRect'>;

async function ask(draft: string, open: (from: ShellAgentTarget) => Promise<AgentTargetResult>): Promise<AgentTargetResult> {
  if (!shell || !useAgentTargets.getState().offer) return { is: 'dismissed' };
  useAgentTargets.setState({ open: draft });
  const result = await open(shell);
  useAgentTargets.setState((state) => ({
    ...(state.open === draft ? { open: null } : {}),
    ...(result.is === 'picked' ? { chosen: { ...state.chosen, [draft]: result.target } } : result.is === 'stay' ? { chosen: without(state.chosen, draft) } : {}),
    ...(result.is === 'dismissed' ? {} : { failed: without(state.failed, draft) }),
  }));
  return result;
}

const rectOf = (button: Button) => {
  const { x, y, width, height } = button.getBoundingClientRect();
  return { x, y, width, height };
};

/** Opens the menu beside `button` for the person to choose who gets `draft`. */
export const chooseAgentTarget = (draft: string, button: Button): Promise<AgentTargetResult> => ask(draft, (from) => from.menu(rectOf(button), agentTargetOf(draft)?.pick));

/** Opens the menu of models for the new session chosen for `draft`. */
export function chooseAgentModel(draft: string, button: Button): Promise<AgentTargetResult> {
  const target = agentTargetOf(draft);
  return target?.model ? ask(draft, (from) => from.models(rectOf(button), target.pick)) : Promise.resolve({ is: 'dismissed' });
}

/** The artifact went to the person's choice. */
export interface AppliedTarget {
  target: AgentTarget;
  /** What the page says until it is taken up there (the app waits for the person's Return, or its session is starting). */
  waiting?: string;
}

/**
 * Hands the artifact to whom the person chose for `draft`, as they send it: before the comment is written, so a
 * failure leaves the draft with them and the artifact where it was. `null`: nothing was chosen, send as always;
 * `false`: it did not work, and why is in {@link AgentTargetState.failed}.
 */
export async function applyAgentTarget(draft: string): Promise<AppliedTarget | null | false> {
  const target = agentTargetOf(draft);
  if (!target || !shell) return null;
  useAgentTargets.setState(({ failed }) => ({ failed: without(failed, draft) }));
  const result = await shell.apply(target.pick);
  if (result.is !== 'applied') {
    if (result.is === 'failed') useAgentTargets.setState(({ failed }) => ({ failed: { ...failed, [draft]: result.error } }));
    return false;
  }
  dropAgentTarget(draft);
  const waiting = useAgentTargets.getState().waiting?.text;
  return { target, ...(waiting ? { waiting } : {}) };
}

const whyNot = (result: AgentTargetResult | null): string | null => (result?.is === 'failed' ? result.error : null);

/** Opens the session that has the artifact, or the app it waits for once more; why not, when it did not work. */
export const openAgentAgain = async (): Promise<string | null> => whyNot(shell ? await shell.again() : null);

/** Opens an app with a new session for the artifact; why not, when it did not work. */
export const openFreshAgent = async (): Promise<string | null> => whyNot(shell ? await shell.fresh() : null);

const NO_SPACES = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;

/** The words with the agent's `@name` as `to`, once the comment goes to another agent. */
export function renameMention(text: string, from: string, to: string): string {
  if (!from || !to || from === to) return text;
  const last = [...from].at(-1)!;
  const end = /[\p{L}\p{N}_]/u.test(last) && !NO_SPACES.test(last) ? '(?![\\p{L}\\p{N}_])' : '';
  return text.replace(new RegExp(`@${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${end}`, 'gu'), () => `@${to}`);
}
