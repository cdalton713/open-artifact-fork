/** A draft's choice of who gets it, for the button and the line under it (`agent-target.ts`). */

import type { AgentTarget, AgentTargetOffer, AgentTargetResult, AgentWaiting } from '@openartifactsai/runtime';
import { useRef, type RefObject } from 'react';
import { chooseAgentModel, chooseAgentTarget, renameMention, useAgentTargets } from './agent-target.ts';

export interface AgentTargetControl {
  /** `null`: nothing to choose here, and no button. */
  offer: AgentTargetOffer | null;
  /** What a comment waits for now and how the person goes on, with or without a choice here. */
  waiting: AgentWaiting | null;
  target: AgentTarget | null;
  /** Its menu is open. */
  open: boolean;
  /** Why the last send did not reach it. */
  failed: string | null;
  choose(button: Element): Promise<AgentTargetResult>;
  chooseModel(button: Element): Promise<AgentTargetResult>;
}

const NONE: Pick<AgentTargetControl, 'choose' | 'chooseModel'> = {
  choose: () => Promise.resolve({ is: 'dismissed' }),
  chooseModel: () => Promise.resolve({ is: 'dismissed' }),
};

/** `draft`: which one ({@link useAgentTargets}); without it there is nothing to choose. */
export function useAgentTarget(draft: string | undefined): AgentTargetControl {
  const offer = useAgentTargets((state) => (draft === undefined ? null : state.offer));
  const waiting = useAgentTargets((state) => (draft === undefined ? null : state.waiting));
  const target = useAgentTargets((state) => (draft === undefined ? undefined : state.chosen[draft])) ?? null;
  const failed = useAgentTargets((state) => (draft === undefined ? undefined : state.failed[draft])) ?? null;
  const open = useAgentTargets((state) => draft !== undefined && state.open === draft);
  if (draft === undefined || !offer) return { offer: null, waiting, target: null, open: false, failed: null, ...NONE };
  return { offer, waiting, target, open, failed, choose: (button) => chooseAgentTarget(draft, button), chooseModel: (button) => chooseAgentModel(draft, button) };
}

/** A comment's box with the choice of who gets it. */
export interface SendTarget {
  control: AgentTargetControl;
  /** The agent the comment goes to. */
  name: string;
  choose(button: Element): void;
  chooseModel(button: Element): void;
}

/** The box itself: its words, and what a choice does to them. */
export interface TargetedBox {
  value: string;
  onChange(value: string): void;
  /** Someone was chosen: the box is ticked to send. */
  onPick(): void;
  field: RefObject<HTMLTextAreaElement | null>;
}

/**
 * The choice of who gets the comment in a box; `agentName`: the agent it goes to without one. The old agent's `@name`
 * in the words becomes the new one's, and however the menu closed, the words have the focus again.
 */
export function useSendTarget(draft: string | undefined, agentName: string, box: TargetedBox): SendTarget {
  const control = useAgentTarget(draft);
  const name = control.target?.agentName ?? agentName;
  const now = useRef({ ...box, agentName });
  now.current = { ...box, agentName };
  const focus = (): void => box.field.current?.focus({ preventScroll: true });
  return {
    control,
    name,
    choose: (button) =>
      void control.choose(button).then((result) => {
        const { value, onChange, onPick } = now.current;
        const to = result.is === 'picked' ? result.target.agentName : result.is === 'stay' ? now.current.agentName : name;
        const renamed = renameMention(value, name, to);
        if (renamed !== value) onChange(renamed);
        if (result.is === 'picked') onPick();
        focus();
      }),
    chooseModel: (button) => void control.chooseModel(button).then(focus),
  };
}

/** `Send to {name}` around the name, which is a button of its own; the name can come first, last or in between. */
export function aroundName(sentence: (name: string) => string): { before: string; after: string } {
  const [before = '', after = ''] = sentence('\u0000').split('\u0000');
  return { before: before.trim(), after: after.trim() };
}
