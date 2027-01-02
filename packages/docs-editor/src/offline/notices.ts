/**
 * What the page says once its own edits met others' in the same place: one note that stays until it is closed, with
 * Show for the first place and Next for the ones after it. When every place already has its card in sight, the cards
 * say it, and the note is only read out.
 */
import { announce } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { dateLocale } from '../i18n/dates.ts';
import { followDocLink } from '../selbar/navigate.ts';
import { useOpenSuggestions } from '../suggest/model.ts';
import { cardSelector } from '../suggest/SuggestionCard.tsx';
import { type MergeNotice, mergeWords, moreWords, quotedWords } from './merge-words.ts';

const NOTE_ID = 'offline-merge';
/** The cards of the places are laid out this long after the edits are joined. */
const CARDS_DRAWN_MS = 300;

let waiting: MergeNotice[] = [];
/** The notice whose place was shown last. */
let shown: MergeNotice | null = null;
/** Counts the notes drawn, so a note replaced by the next isn't taken for one the person closed. */
let drawn = 0;
/** Whether the note is up. */
let stands = false;

function show(notice: MergeNotice): void {
  followDocLink('suggestion' in notice ? `#${notice.tab}.suggestion~${notice.suggestion}` : `#${notice.tab}.${notice.block}`);
}

/** Whether a notice's two versions and their buttons are on the screen, with nothing over them. */
function cardInSight(notice: MergeNotice): boolean {
  const card = 'suggestion' in notice ? document.querySelector(cardSelector(notice.suggestion)) : null;
  return ['clash-version', 'clash-accept'].every(part => {
    const box = card?.querySelector(`[data-testid="${part}"]`)?.getBoundingClientRect();
    return !!box && card!.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
}

function draw(): void {
  const serial = ++drawn;
  const first = waiting[0];
  if (!first || (first === shown && waiting.length === 1)) {
    waiting = [];
    shown = null;
    stands = false;
    return void toast.close(NOTE_ID);
  }
  const next = first === shown;
  stands = true;
  toast.add({
    id: NOTE_ID,
    type: 'info',
    title: next ? moreWords(waiting.length - 1) : mergeWords(waiting),
    description: next ? undefined : quotedWords(waiting) || undefined,
    timeout: 0,
    onClose: () => {
      if (serial !== drawn) return;
      waiting = [];
      shown = null;
      stands = false;
    },
    actionProps: {
      children: next ? uiText('Next') : uiText('Show'),
      onClick: () => {
        if (next) waiting = waiting.slice(1);
        shown = waiting[0] ?? null;
        drawn++;
        if (shown) show(shown);
        // Pressing a note's button closes it: the next one is drawn after that.
        queueMicrotask(draw);
      },
    },
  });
}

/** Tells of places where the page's edits met others'. */
export function sayMerged(notices: readonly MergeNotice[]): void {
  if (!notices.length) return;
  waiting = [...waiting, ...notices];
  const serial = ++drawn;
  setTimeout(() => {
    if (serial !== drawn || !waiting.length) return;
    if (!stands && waiting.every(cardInSight)) {
      announce(mergeWords(waiting));
      waiting = [];
      return;
    }
    draw();
    if (!shown && document.hasFocus() && !matchMedia('(pointer: coarse)').matches) announce(uiText('Press F6 to reach the Show button'));
  }, CARDS_DRAWN_MS);
}

/** Tells of edits kept here so long that they are let go; `at`: when the last of them was made. */
export function sayLost(at: number): void {
  const day = new Date(at).toLocaleDateString(dateLocale(), { month: 'short', day: 'numeric' });
  toast.add({ id: 'offline-lost', type: 'error', title: uiFormat`Your offline edits from ${day} were lost.`, timeout: 0 });
}

export const CHOICE_NOT_APPLIED = uiText('A suggestion was changed, accepted, rejected, or removed while you were offline, so your choice wasn’t applied.');

// A place decided on its card needs no more telling.
useOpenSuggestions.subscribe(({ tab, cards }) => {
  if (!waiting.length) return;
  const open = new Set(cards.map(card => card.id));
  const left = waiting.filter(notice => notice.tab !== tab || !('suggestion' in notice) || open.has(notice.suggestion));
  if (left.length === waiting.length) return;
  waiting = left;
  if (stands) draw();
});
