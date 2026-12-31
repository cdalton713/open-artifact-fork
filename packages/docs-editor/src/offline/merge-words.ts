/** The words of a page whose edits met others' in the same place. Pure. */
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { joinSentences } from '../suggest/summary.ts';
import { cutWords } from '../sync/tab-sync.ts';

export type MergeNotice = { tab: string; block: string; by?: string } & (
  | { kind: 'words' | 'line'; suggestion: string }
  | { kind: 'aside' }
  | { kind: 'kept' | 'moved' | 'twice'; text: string }
  | { kind: 'rejected' | 'suggested'; text: string; suggestion: string }
);

/** The most of the doc's words a sentence quotes. */
const QUOTED = 40;

export const moreWords = (count: number): string => uiFormat`${count} more to check.`;

/** Words as a sentence quotes them: one line, without the period that ends them. */
const quoted = (text: string): string => cutWords(text, QUOTED).replace(/([^.])\.$/, '$1');

function noticeWords(notice: MergeNotice): string {
  const { by } = notice;
  switch (notice.kind) {
    case 'words':
      return by ? uiFormat`You and ${by} edited the same text.` : uiText('Your offline edit overlaps another edit.');
    case 'line':
      return by
        ? uiFormat`Some text you edited offline is now a suggestion, because ${by} removed it.`
        : uiText('Some text you edited offline is now a suggestion, because it had been removed.');
    case 'aside':
      return by
        ? uiFormat`What you typed offline was kept in its own paragraph. ${by} replaced or deleted the text around it.`
        : uiText('Someone else deleted the part you edited offline. What you typed is now in its own paragraph.');
    case 'kept': {
      const text = quoted(notice.text);
      return by ? uiFormat`${by} edited “${text}”, so it wasn’t deleted.` : uiFormat`“${text}” had newer edits, so it wasn’t deleted.`;
    }
    case 'rejected': {
      const text = quoted(notice.text);
      return by
        ? uiFormat`${by} rejected “${text}” while you were offline. What you added to it is still suggested.`
        : uiFormat`“${text}” was rejected while you were offline. What you added to it is still suggested.`;
    }
    case 'suggested': {
      const text = quoted(notice.text);
      return by ? uiFormat`${by} suggested an addition to “${text}”, which you deleted.` : uiFormat`There’s a suggestion on “${text}”, which you deleted.`;
    }
    case 'moved':
      return uiText('A sentence you moved still has text that was deleted while you were offline. Check that it reads right.');
    case 'twice':
      return uiText('Text you added offline is now in this doc twice.');
  }
}

/** The words a notice is about, under a sentence that doesn't quote them. */
export function quotedWords(notices: readonly MergeNotice[]): string {
  const [first] = notices;
  return notices.length === 1 && (first?.kind === 'moved' || first?.kind === 'twice') ? `“${cutWords(first.text, QUOTED)}”` : '';
}

/** One line for all of them. */
export function mergeWords(notices: readonly MergeNotice[]): string {
  const [first] = notices;
  if (!first) return '';
  const count = notices.length;
  if (count === 1) return noticeWords(first);
  if (notices.some(notice => notice.kind !== 'words')) return joinSentences(noticeWords(first), moreWords(count - 1));
  return first.by && notices.every(notice => notice.by === first.by)
    ? uiFormat`You and ${first.by} edited the same text in ${count} places.`
    : uiFormat`Your offline edits overlap other edits in ${count} places.`;
}
