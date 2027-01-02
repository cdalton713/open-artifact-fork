/** Reply on a suggestion's card: the comments feature answers it (it opens a thread on the suggestion's words). */
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { create } from 'zustand';
import type { TalkGone } from '../comments/anchor.ts';

export interface SuggestionReplyTarget {
  tab: string;
  suggestId: string;
  /** The card's sentence, e.g. `Replace “a” with “b”`. */
  summary: string;
}

export type SuggestionReplyHandler = (target: SuggestionReplyTarget) => void;

export const useSuggestionReply = create<{ handler: SuggestionReplyHandler | null }>(() => ({ handler: null }));

/** Shows Reply on suggestion cards until the returned function is called. */
export function provideSuggestionReply(handler: SuggestionReplyHandler): () => void {
  useSuggestionReply.setState({ handler });
  return () => {
    if (useSuggestionReply.getState().handler === handler) useSuggestionReply.setState({ handler: null });
  };
}

/** The words of replies on suggestions that the server refused after their box was closed, by `tab|suggestion`. */
const kept = new Map<string, string>();

const keyOf = (tab: string, suggestId: string) => `${tab}|${suggestId}`;

/** Keeps a refused reply's words for its suggestion while the page is open. */
export function keepReplyDraft(tab: string, suggestId: string, text: string): void {
  if (text.trim()) kept.set(keyOf(tab, suggestId), text);
}

/** The words kept for a suggestion, handed back once (Reply on it again puts them in the box). */
export function takeReplyDraft(tab: string, suggestId: string): string | null {
  const key = keyOf(tab, suggestId);
  const text = kept.get(key) ?? null;
  kept.delete(key);
  return text;
}

/** How a suggestion a reply was for ended: `decided` is one way or the other, `other` is withdrawn, removed or not known. */
export type ReplyOutcome = 'accepted' | 'rejected' | 'decided' | 'other';

const TOO_LATE: Record<ReplyOutcome, string> = {
  accepted: uiText('This suggestion was accepted; a reply can no longer be sent from here.'),
  rejected: uiText('This suggestion was rejected; a reply can no longer be sent from here.'),
  decided: uiText('This suggestion was accepted or rejected; a reply can no longer be sent from here.'),
  other: uiText('A reply can no longer be sent from here.'),
};

/** Why a reply can't be sent on a suggestion that is no longer open. */
export const replyTooLate = (outcome: ReplyOutcome): string => TOO_LATE[outcome];

/** The same, read out to someone in the middle of writing the reply. */
export const replyTooLateSaid = (outcome: ReplyOutcome): string => uiFormat`This suggestion is no longer pending. ${TOO_LATE[outcome]}`;

/** How suggestions ended, by id, as this page was told. */
export const useOutcomes = create<{ of: Readonly<Record<string, ReplyOutcome>> }>(() => ({ of: {} }));

/** Remembers how suggestions ended; `null` for ones open again. */
export function noteOutcome(ids: readonly string[], outcome: ReplyOutcome | null): void {
  useOutcomes.setState(state => {
    const rest = Object.entries(state.of).filter(([id]) => !ids.includes(id));
    return { of: Object.fromEntries(outcome ? [...rest, ...ids.map((id): [string, ReplyOutcome] => [id, outcome])] : rest) };
  });
}

/** How a suggestion ended. `talks`: what the threads on it say, written by the page of whoever decided it. */
export function outcomeOf(id: string, talks: readonly TalkGone[] = []): ReplyOutcome {
  const known = useOutcomes.getState().of[id];
  if (known === 'accepted' || known === 'rejected') return known;
  const said = talks.find(gone => gone === 'accepted' || gone === 'rejected');
  return said === 'accepted' || said === 'rejected' ? said : (known ?? 'other');
}
