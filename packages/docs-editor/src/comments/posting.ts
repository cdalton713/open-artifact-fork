/**
 * A comment goes out once over a connection that breaks: what an earlier try left on the server though no answer came,
 * what takes that back, and opening a resolved thread again as a step apart from the reply that does.
 */
import type { CommentMessage, CommentThread } from '@openartifactsai/runtime';
import { EARLIER_VERSION } from './earlier-version.ts';
import { type KeptComment, type KeptReply, type OutboxItem, isNetworkError, outboxText } from './outbox.ts';
import { isOwn } from './threads.ts';

export interface Posted {
  thread: CommentThread;
  /** The message that was written. */
  message: CommentMessage;
}

const sayings = (threads: readonly CommentThread[], text: string, me: string | null): CommentMessage[] =>
  threads.flatMap(thread => thread.messages).filter(message => isOwn(message.author, me) && (message.text === text || message.text === EARLIER_VERSION + text));

/** The viewer's messages that say `text` already as they write it once more: those are not the new one. */
export const alreadySaying = (threads: readonly CommentThread[], text: string, me: string | null): string[] => sayings(threads, text, me).map(message => message.id);

/** A host keeps this much of what a comment is on. */
const LABEL_KEPT = 200;

/**
 * The comment or reply among what the server has, or `null`: no try of it has landed. `others`: messages that are known
 * to be others of the person's that say the same.
 */
export function landed(
  entry: Pick<KeptComment, 'kind' | 'input' | 'known'> | Pick<KeptReply, 'kind' | 'threadId' | 'text' | 'known'>,
  threads: readonly CommentThread[],
  me: string | null,
  others: ReadonlySet<string> = new Set(),
): Posted | null {
  for (const thread of threads) {
    if (entry.kind === 'reply' ? thread.id !== entry.threadId : !thread.label.startsWith(entry.input.label.slice(0, LABEL_KEPT))) continue;
    const [root, ...replies] = thread.messages;
    const among = entry.kind === 'create' ? { ...thread, messages: root ? [root] : [] } : { ...thread, messages: replies };
    const message = sayings([among], outboxText(entry), me).findLast(each => !entry.known?.includes(each.id) && !others.has(each.id));
    if (message) return { thread, message };
  }
  return null;
}

/** What deletes a comment that was taken back after it landed: a new thread goes whole, unless others wrote in it. */
export const takingBack = (kind: 'create' | 'reply', { thread, message }: Posted): OutboxItem => ({
  kind: 'act',
  threadId: thread.id,
  text: '',
  act: { does: 'delete', ...(kind === 'reply' ? { message: message.id } : {}), seen: { [message.id]: message.text } },
});

/**
 * Opens a resolved thread again for a reply that landed in it: a step of its own, so when it fails the reply is not
 * sent once more. `null`: it waits for the connection, and so does what follows the reply.
 */
export async function openAgain(thread: CommentThread, steps: { open(): Promise<CommentThread>; keep(): Promise<boolean>; refused(error: unknown): void }): Promise<CommentThread | null> {
  if (thread.status !== 'resolved') return thread;
  try {
    return await steps.open();
  } catch (error) {
    if (isNetworkError(error) && (await steps.keep())) return null;
    steps.refused(error);
    return thread;
  }
}
