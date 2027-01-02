/**
 * What the person did to a thread while the server couldn't be reached (an edit, a delete, a resolve, a reaction): how
 * the thread looks with it, and once the server answers again whether it still stands. Others may have written since,
 * so what would undo or hide words the person never saw is not done.
 */
import type { CommentAuthor, CommentMessage, CommentThread } from '@openartifactsai/runtime';
import { isOwn, reactedByMe } from './threads.ts';

export type ThreadAct =
  /** `was`: the text the person changed. */
  | { does: 'edit'; message: string; was: string; to?: string[] }
  /** One message, or the whole thread; `seen`: the text of every message that goes with it. */
  | { does: 'delete'; message?: string; seen: Record<string, string> }
  | { does: 'resolve'; resolved: boolean; seen: string[] }
  | { does: 'react'; message: string; emoji: string; on: boolean };

/** `done`: the thread is that way already; `overtaken`: what others wrote since comes first. */
export type Standing = 'stands' | 'done' | 'overtaken';

const textsOf = (messages: readonly CommentMessage[]): Record<string, string> => Object.fromEntries(messages.map(message => [message.id, message.text]));

/** What deleting a message (or the thread) takes with it, as the person sees it. */
export const seenWith = (thread: CommentThread, message?: string): Record<string, string> => textsOf(message ? thread.messages.filter(each => each.id === message) : thread.messages);

const reacted = (message: CommentMessage, emoji: string, me: string): boolean => !!message.reactions?.some(reaction => reaction.emoji === emoji && reactedByMe(reaction, me));

/** `thread`: as the server has it now; `undefined` when it is gone. `me`: the viewer's name. */
export function standing(act: ThreadAct, text: string, thread: CommentThread | undefined, me: string): Standing {
  const message = 'message' in act && act.message ? thread?.messages.find(each => each.id === act.message) : undefined;
  switch (act.does) {
    case 'edit':
      if (!message) return 'overtaken';
      return message.text === text ? 'done' : message.text === act.was ? 'stands' : 'overtaken';
    case 'delete': {
      if (!thread || (act.message && !message)) return 'done';
      const goes = message ? [message] : thread.messages;
      return goes.every(each => act.seen[each.id] === each.text || (!(each.id in act.seen) && isOwn(each.author, me))) ? 'stands' : 'overtaken';
    }
    case 'resolve':
      if (!thread || (thread.status === 'resolved') === act.resolved) return 'done';
      return !act.resolved || thread.messages.every(each => act.seen.includes(each.id) || isOwn(each.author, me)) ? 'stands' : 'overtaken';
    case 'react':
      return !message || reacted(message, act.emoji, me) === act.on ? 'done' : 'stands';
  }
}

/** The thread as it looks with it done; `null` once it is deleted. */
export function withAct(thread: CommentThread, act: ThreadAct, text: string, me: CommentAuthor, at: string): CommentThread | null {
  const changed = (id: string, change: (message: CommentMessage) => CommentMessage): CommentThread => ({ ...thread, messages: thread.messages.map(message => (message.id === id ? change(message) : message)) });
  switch (act.does) {
    case 'edit':
      return changed(act.message, message => ({ ...message, text, editedAt: at }));
    case 'delete':
      return act.message ? { ...thread, messages: thread.messages.filter(message => message.id !== act.message) } : null;
    case 'resolve':
      return { ...thread, status: act.resolved ? 'resolved' : 'open' };
    case 'react':
      return changed(act.message, message => {
        const others = (message.reactions ?? []).flatMap(reaction => {
          if (reaction.emoji !== act.emoji) return [reaction];
          const authors = reaction.authors.filter(author => !isOwn(author, me.name));
          return authors.length || act.on ? [{ ...reaction, authors: act.on ? [...authors, me] : authors }] : [];
        });
        const had = others.some(reaction => reaction.emoji === act.emoji);
        return { ...message, reactions: act.on && !had ? [...others, { emoji: act.emoji, authors: [me] }] : others };
      });
  }
}
