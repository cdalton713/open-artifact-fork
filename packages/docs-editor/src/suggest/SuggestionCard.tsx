/**
 * One suggestion's card: who made it and when, what it does, Accept and Reject (Withdraw for your own), Reply, and,
 * while it is the looked-at one, the way to the previous and next suggestion and Accept all / Reject all.
 */
import { getToolbarKeyTarget } from '@openartifactsai/editor-kit';
import { copyText } from '../selbar/links.ts';
import { docLinkUrl } from '../selbar/navigate.ts';
import { ChromeMenu, ChromeMenuItem, TipButton, TipGroup, timeAgo } from '@openartifactsai/editor-kit/react';
import { Button, ConfirmDialog, cn } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { Bot, Check, ChevronDown, ChevronUp, Link2, MessageSquareReply, MoreHorizontal, Trash2, Undo2, User, X } from 'lucide-react';
import { type CSSProperties, forwardRef, type KeyboardEvent, type MouseEvent, type ReactNode, useState } from 'react';
import { useDocs } from '../app/store.ts';
import { dateLocale } from '../i18n/dates.ts';
import { currentView } from '../editor/format.ts';
import { decide, decideAll, revealSuggestion, stepSuggestion } from './decide.ts';
import { FOCUSED_CARD_WORDS, useChangedCard } from './focused-card.ts';
import { useSuggestionReply } from './reply.ts';
import { setSuggest, useSuggest, type Verdict } from './store.ts';
import { decisionLabel, gapBetween, joinSentences, sentenceText, type Sentence } from './summary.ts';
import { ForWhom } from '../app/ForWhom.tsx';
import { askerName, nameOfPerson, usePeopleNames } from '../app/people.ts';
import { type ClashCard, clashCard, clashSaid, useClashes } from '../offline/clashes.ts';
import { useHeldReason } from '../offline/held.ts';
import { suggestedAt, useLateEdits } from '../offline/late-edits.ts';
import { type SuggestionCard as CardModel, useOpenSuggestions } from './model.ts';

const ICON = { className: 'size-4', strokeWidth: 1.75 } as const;

/** The card element of a suggestion, for moving the keyboard between cards. */
export const cardSelector = (id: string) => `[data-suggest-card="${id}"]`;

/** Gives the keyboard to a suggestion's card once it has been drawn. */
export function focusCard(id: string): void {
  requestAnimationFrame(() => document.querySelector<HTMLElement>(cardSelector(id))?.focus({ preventScroll: false }));
}

export function SentenceView({ sentence }: { sentence: Sentence }): ReactNode {
  return (
    <p className="text-[13px] leading-5 [overflow-wrap:anywhere]">
      {sentence.map((part, index) => {
        const gap = index > 0 && !part.text.startsWith(',') ? gapBetween(sentence[index - 1]!, part) : '';
        return part.quote ? (
          <span key={index}>
            {gap}
            <span className="font-semibold italic text-chrome-fg">“{part.text}”</span>
          </span>
        ) : (
          <span key={index} className="text-chrome-muted">
            {gap}
            {part.text}
          </span>
        );
      })}
    </p>
  );
}

function author(card: CardModel, me: { id: string; name: string } | null): string {
  if (card.agent) return uiText('Agent');
  if (me && card.by === me.id) return me.name || uiText('You');
  return nameOfPerson(card.by) ?? uiText('Suggestion');
}

/** Who made a suggestion, with their avatar, and when. */
export function CardByline({ card }: { card: CardModel }): ReactNode {
  const me = useDocs(state => state.me);
  const name = usePeopleNames(state => state.names[card.by]);
  const asker = card.agent && !card.mine ? askerName(card.by, name, me) : null;
  const at = useLateEdits(state => (card.at ? suggestedAt(card.by, card.at, state.by) : ''));
  return (
    <span className="flex min-w-0 flex-1 flex-col leading-4">
      <span className="truncate text-[13px] font-medium">{author(card, me)}</span>
      <span className="truncate text-[12px] text-chrome-muted" title={at ? new Date(at).toLocaleString(dateLocale()) : undefined}>
        {asker ? <ForWhom name={asker} /> : card.agent && card.mine ? uiText('for you') : null}
        {at ? `${asker || (card.agent && card.mine) ? ' · ' : ''}${timeAgo(at)}` : null}
      </span>
    </span>
  );
}

export function CardAvatar({ card }: { card: CardModel }): ReactNode {
  const Avatar = card.agent ? Bot : User;
  return (
    <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-full bg-chrome-hover text-chrome-muted">
      <Avatar className="size-3.5" strokeWidth={1.75} />
    </span>
  );
}

function moveInActions(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const bar = event.currentTarget;
  const buttons = [...bar.querySelectorAll<HTMLButtonElement>('button:enabled:not([aria-disabled=true])')];
  const index = buttons.findIndex(button => button === event.target);
  const rtl = getComputedStyle(bar).direction === 'rtl';
  const key = !rtl ? event.key : event.key === 'ArrowLeft' ? 'ArrowRight' : event.key === 'ArrowRight' ? 'ArrowLeft' : event.key;
  const target = getToolbarKeyTarget(key, index, buttons.length);
  if (target === null) return;
  event.preventDefault();
  event.stopPropagation();
  buttons[target]!.focus();
}

/** The two versions of a place both wrote in, or why a line is offered again. */
function ClashView({ clash: { why, versions } }: { clash: ClashCard }): ReactNode {
  if (!versions) return why ? <p className="text-[13px] leading-5 text-chrome-muted">{why}</p> : null;
  return (
    <div className="flex flex-col gap-1.5 text-[13px] leading-5 [overflow-wrap:anywhere]">
      {versions.around ? <p dir="auto" className="text-chrome-muted">{versions.around}</p> : null}
      {versions.list.map(({ label, text }) => (
        <div key={label} data-testid="clash-version">
          <div className="text-[12px] leading-4 text-chrome-muted">{label}</div>
          <div dir="auto">{text}</div>
        </div>
      ))}
    </div>
  );
}

export interface SuggestionCardProps {
  card: CardModel;
  tab: string;
  index: number;
  total: number;
  selected: boolean;
  /** Drawn on its own over the page (no room beside the text): it has a close button and no hover reveal. */
  floating?: boolean;
  onClose?(): void;
  className?: string;
  style?: CSSProperties;
}

export const SuggestionCardView = forwardRef<HTMLDivElement, SuggestionCardProps>(function SuggestionCardView(
  { card, tab, index, total, selected, floating, onClose, className, style },
  ref,
) {
  const writable = useDocs(state => state.writable);
  const commentable = useDocs(state => state.commentable);
  const busy = useSuggest(state => state.busy);
  const reply = useSuggestionReply(state => state.handler);
  const withdraws = card.mine && !card.agent;
  const record = useClashes(state => state.known[card.id]);
  const shadow = useOpenSuggestions(state => state.shadow);
  const clash = withdraws && shadow ? clashCard(shadow, card.id, record) : null;
  const text = clash?.versions ? clashSaid(clash) : clash?.why ? joinSentences(clash.why, sentenceText(card.sentence)) : sentenceText(card.sentence);
  const shown = selected || floating;
  const changed = useChangedCard(state => state.id === card.id);

  const run = (verdict: Verdict) => (event: MouseEvent) => {
    event.stopPropagation();
    void decide(tab, [card.id], verdict);
  };

  const step = (by: 1 | -1) => (event: MouseEvent) => {
    event.stopPropagation();
    const next = stepSuggestion(by);
    if (next && !floating) focusCard(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (floating && onClose) onClose();
      currentView()?.focus();
      return;
    }
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      revealSuggestion(card.id, true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = stepSuggestion(event.key === 'ArrowDown' ? 1 : -1);
      if (next) focusCard(next);
    }
  };

  const onClick = (event: MouseEvent) => {
    if ((event.target as Element).closest('button, [role="menu"]')) return;
    revealSuggestion(card.id);
  };

  return (
    <div
      ref={ref}
      data-suggest-card={card.id}
      tabIndex={0}
      role="group"
      aria-label={uiFormat`Suggestion ${index + 1} of ${total}: ${text}`}
      aria-current={selected ? 'true' : undefined}
      onKeyDown={onKeyDown}
      onClick={onClick}
      onMouseEnter={() => setSuggest({ hoveredCard: card.id })}
      onMouseLeave={() => setSuggest(state => (state.hoveredCard === card.id ? { hoveredCard: null } : state))}
      style={style}
      className={cn(
        'doc-suggest-card group pointer-events-auto flex flex-col gap-1.5 rounded-[12px] bg-chrome p-2.5 pl-3 text-chrome-fg shadow-chrome outline-none transition-[box-shadow,transform] duration-150',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-chrome-focus',
        selected && 'doc-suggest-card-selected',
        className,
      )}
    >
      <div className="flex min-h-7 items-center gap-2">
        <CardAvatar card={card} />
        <CardByline card={card} />
        {writable ? (
          <TipGroup>
            <div
              role="toolbar"
              aria-label={uiText('Suggestion actions')}
              onKeyDown={moveInActions}
              className={cn('flex items-center gap-0.5 transition-opacity', !shown && 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100')}
            >
              {clash ? null : (
                <TipButton square tip={uiText('Accept suggestion')} aria-label={decisionLabel('Accept', card.sentence)} disabled={busy} onClick={run('accept')}>
                  <Check {...ICON} />
                </TipButton>
              )}
              {clash ? null : withdraws ? (
                <TipButton square tip={uiText('Withdraw suggestion')} aria-label={uiText('Withdraw suggestion')} disabled={busy} onClick={run('withdraw')}>
                  <Undo2 {...ICON} />
                </TipButton>
              ) : (
                <TipButton square tip={uiText('Reject suggestion')} aria-label={decisionLabel('Reject', card.sentence)} disabled={busy} onClick={run('reject')}>
                  <X {...ICON} />
                </TipButton>
              )}
              <AllMenu total={total} tab={tab} id={card.id} own={withdraws} />
            </div>
          </TipGroup>
        ) : null}
        {floating && onClose ? (
          <TipButton square tip={uiText('Close suggestion')} aria-label={uiText('Close suggestion')} onClick={onClose}>
            <X {...ICON} />
          </TipButton>
        ) : null}
      </div>
      {clash?.why || clash?.versions ? <ClashView clash={clash} /> : null}
      {clash?.versions ? null : <SentenceView sentence={card.sentence} />}
      {clash && writable ? (
        <div className="-ml-0.5 flex flex-wrap gap-1.5" data-clash-choice={clash.versions ? '' : undefined}>
          <Button size="sm" data-testid="clash-accept" disabled={busy} onClick={run('accept')}>
            {clash.accept}
          </Button>
          <Button size="sm" data-testid="clash-leave" disabled={busy} onClick={run('withdraw')}>
            {clash.leave}
          </Button>
        </div>
      ) : null}
      {changed ? (
        <div className="text-[13px] text-chrome-muted" data-testid="suggestion-changed-line">
          {FOCUSED_CARD_WORDS.changed}
        </div>
      ) : null}
      {shown && (total > 1 || (reply && commentable)) ? (
        <div className="-mb-1 -ml-1 flex items-center gap-0.5">
          {total > 1 ? (
            <>
              <TipButton square tip={uiText('Previous suggestion')} aria-label={uiText('Previous suggestion')} onClick={step(-1)}>
                <ChevronUp {...ICON} />
              </TipButton>
              <TipButton square tip={uiText('Next suggestion')} aria-label={uiText('Next suggestion')} onClick={step(1)}>
                <ChevronDown {...ICON} />
              </TipButton>
              <span className="px-1 text-[12px] tabular-nums text-chrome-muted">
                {uiFormat`${index + 1} of ${total}`}
              </span>
            </>
          ) : null}
          {reply && commentable ? (
            <TipButton
              tip={writable ? uiText('Reply') : uiText('Comment without editing')}
              className="ml-auto text-[13px]"
              onClick={event => {
                event.stopPropagation();
                reply({ tab, suggestId: card.id, summary: text });
              }}
            >
              <MessageSquareReply {...ICON} />
              {uiText('Reply')}
            </TipButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

function AllMenu({ total, tab, id, own }: { total: number; tab: string; id: string; own: boolean }): ReactNode {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const held = useHeldReason();
  return (
    <>
      <ChromeMenu
        align="end"
        tip={{ label: uiText('More') }}
        trigger={
          <button
            type="button"
            aria-label={uiText('More suggestion actions')}
            className="inline-flex size-7 items-center justify-center rounded-[8px] text-chrome-fg outline-none hover:bg-chrome-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-chrome-focus"
            onClick={event => event.stopPropagation()}
          >
            <MoreHorizontal {...ICON} />
          </button>
        }
      >
        <ChromeMenuItem icon={<Link2 {...ICON} />} onSelect={() => void copyText(docLinkUrl(`#${tab}.suggestion~${id}`))}>
          {uiText('Copy link')}
        </ChromeMenuItem>
        {own ? (
          <ChromeMenuItem danger icon={<Trash2 {...ICON} />} onSelect={() => setConfirmDelete(true)}>
            {uiText('Delete suggestion')}
          </ChromeMenuItem>
        ) : null}
        {total > 1 ? (
          <>
            <ChromeMenuItem icon={<Check {...ICON} />} disabled={!!held} reason={held} onSelect={() => void decideAll('accept')}>
              {uiFormat`Accept all ${total}`}
            </ChromeMenuItem>
            <ChromeMenuItem icon={<X {...ICON} />} disabled={!!held} reason={held} onSelect={() => void decideAll('reject')}>
              {uiFormat`Reject all ${total}`}
            </ChromeMenuItem>
          </>
        ) : null}
      </ChromeMenu>
      {confirmDelete ? (
        <ConfirmDialog
          open
          onOpenChange={setConfirmDelete}
          title={uiText('Delete this suggestion?')}
          description={uiText('Your proposed change will be withdrawn from this document.')}
          confirmLabel={uiText('Delete suggestion')}
          danger
          onConfirm={() => void decide(tab, [id], 'withdraw')}
        />
      ) : null}
    </>
  );
}
