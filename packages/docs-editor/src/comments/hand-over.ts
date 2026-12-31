/** Whether a message that was just saved goes to the agent, and how. */
import type { AppliedTarget } from '@openartifactsai/editor-kit';
import type { CommentThread } from '@openartifactsai/runtime';
import { maybeSession } from '../app/session.ts';
import { judgeComment } from './judge.ts';
import type { sendParts } from './send-parts.ts';
import { canAskAgent, docComments, putThread } from './store.ts';

export type SendParts = ReturnType<typeof sendParts>;

/**
 * Hands a thread to the agent when its newest message is addressed to it, or (judge.ts) when it is a reply going on
 * a talk with the agent, unasked. `edited`: the message was changed, not written. `quiet`: the person unchecked
 * "Send to agent", so only an @mention hands it over. `target`: whom the artifact was just handed to for it.
 */
export async function handOver(thread: CommentThread, to: readonly string[], edited = false, quiet = false, parts?: SendParts, target: AppliedTarget | null = null): Promise<void> {
  if (!canAskAgent()) return;
  const { choice } = judgeComment({ thread, to, edited });
  // "Send to agent" unchecked on a reply: it stays with people, unless it @mentions the agent.
  if (quiet && choice !== 'asked') return;
  if (choice === 'asked') await docComments.sendToAgent(thread.id, parts, target);
  // A reply going on a talk with the agent reaches it unasked: no "Sent" notice, and a host that refuses it is no error.
  else if (choice === 'wake') await maybeSession()?.comments?.sendToAgent(thread.id, { unasked: true }).then(putThread, () => undefined);
}
