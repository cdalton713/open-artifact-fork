/** What choosing Auto-publish does, and the question it asks first; the publish control and version history share it. */

import { create } from 'zustand';

export interface AutoPublishState {
  auto: boolean;
  /** `shown`: a draft waits and the page shows it; `hidden`: one waits and the page shows something else. */
  draft: 'none' | 'shown' | 'hidden';
  /** Turning it on would put the waiting draft live at once. */
  publishesNow: boolean;
}

/** `ask` first when turning it on publishes at once; `see-draft` when the draft has to be looked at first. */
export function autoPublishChoice({ auto, draft, publishesNow }: AutoPublishState): 'flip' | 'ask' | 'see-draft' {
  if (auto || draft === 'none') return 'flip';
  if (draft === 'hidden') return 'see-draft';
  return publishesNow ? 'ask' : 'flip';
}

/** The open question, and where the focus goes when it closes. */
export const useAutoPublishQuestion = create<{ asking: { returnTo: () => HTMLElement | null } | null }>()(() => ({ asking: null }));

export function askAutoPublish(returnTo: () => HTMLElement | null): void {
  useAutoPublishQuestion.setState({ asking: { returnTo } });
}

export function dropAutoPublishQuestion(): void {
  useAutoPublishQuestion.setState({ asking: null });
}
