/**
 * Banners above the stage: why the deck is read-only, unsaved changes found
 * from an earlier visit, a slide changed elsewhere at the same time (mine /
 * theirs / keep both; independent edits merge automatically),
 * versions set aside by such a choice, a save made at the same moment that
 * replaced this tab's (compare / bring back), a slide held read-only by
 * errors in its file, parts of a slide that cannot be shown, and a shared
 * stylesheet that never came.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { focusStage } from '../lib/focus-landing.ts';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { create } from 'zustand';
import { AlertTriangle, Bot, Columns2, History, Info, Lock, RotateCcw, Undo2, X } from 'lucide-react';
import { newSlideId, serializeDeckIndex, slideNotShownParts } from '@openartifactsai/slides-core';
import { Button, Dialog, FieldTextArea, IconButton, cn, isComposingKey } from '@openartifactsai/ui';
import { currentSourceDeck, deckOrder, isDirty, useDeck, type SlideEntry } from '../state/deck.ts';
import { useOrder } from '../state/outline.ts';
import { useView } from '../state/view.ts';
import { askAgentForStylesheet, askAgentToFix, askAgentToRebuild, useAgent } from '../services/agent.ts';
import { useRecoveryState, changedSinceOffer, discardRecovery, outlineMoved, restoreRecovery, type RecoveryOffer } from '../services/recovery.ts';
import { retryNow, retryReads, schedule } from '../services/sync.ts';
import { useFeedback } from '../services/save-feedback.ts';
import { problemSummary, recoveryHint } from '../services/save-state.ts';
import { SlideThumb } from './SlideThumb.tsx';
import { landAfterDismissPress } from '../lib/focus-landing.ts';
import { offerWords } from '../lib/recovery-offer.ts';
import { fixPromptOwner } from '../lib/fix-prompt.ts';
import { hasUnclosedPart, useClosedNotices } from '../lib/closed-notices.ts';
import { ImportPanel, ImportSummaryDialog } from '../import/ImportPanel.tsx';
import { importNotice, useImportStage } from '../import/import-progress.ts';

/** "Compare": this tab's overwritten version beside the slide as it is now. */
function CompareDialog({ position, onClose }: { position: number; onClose: () => void }): ReactNode {
  const item = useDeck((s) => s.kept[position]);
  const now = useDeck((s) => (item ? s.slides[item.id]?.slide : undefined));
  if (!item) return null;
  const bringBack = (): void => {
    useDeck.getState().bringBack(position);
    useView.getState().showSlide(item.id);
    schedule(0);
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={uiText('Compare versions')}
      description={uiText('Your version was replaced by a save made at the same moment.')}
      className="w-[min(52rem,calc(100vw-2rem))]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {uiText('Keep current')}
          </Button>
          <Button variant="primary" icon={<RotateCcw className="size-3.5" />} onClick={bringBack} disabled={!now}>
            {uiText('Bring back yours')}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-4">
        <figure className="flex flex-col gap-1.5">
          <figcaption className="text-xs text-fg-muted">{uiText('Yours')}</figcaption>
          <div className="overflow-hidden rounded-[4px] shadow-[0_0_0_1px_var(--chrome-line)]">
            <SlideThumb slide={item.slide} />
          </div>
        </figure>
        <figure className="flex flex-col gap-1.5">
          <figcaption className="text-xs text-fg-muted">{uiText('Current')}</figcaption>
          <div className="overflow-hidden rounded-[4px] shadow-[0_0_0_1px_var(--chrome-line)]">{now ? <SlideThumb slide={now} /> : <div className="aspect-video bg-surface-2" />}</div>
        </figure>
      </div>
    </Dialog>
  );
}

/** Unsaved changes found at boot, waiting for the person's choice; `changed`: listed slides that changed since it appeared. */
export const useRecoveryOffer = create<{ offer: RecoveryOffer | null; changed: readonly string[]; set(offer: RecoveryOffer | null): void; noteChanged(ids: readonly string[]): void }>()(
  (set, get) => ({
    offer: null,
    changed: [],
    set(offer) {
      set({ offer, changed: [] });
    },
    noteChanged(ids) {
      const known = get().changed;
      const added = ids.filter((id) => !known.includes(id));
      if (added.length) set({ changed: [...known, ...added] });
    },
  }),
);

interface BannerProps {
  tone: 'info' | 'warning' | 'danger';
  icon: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
}

/** One banner row. */
function Banner({ tone, icon, children, actions, onKeyDown }: BannerProps): ReactNode {
  return (
    <div
      onKeyDown={onKeyDown}
      role="status"
      className={cn(
        'flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5 text-xs',
        tone === 'info' && 'border-line bg-surface-2 text-fg',
        tone === 'warning' && 'border-warning/30 bg-warning/10 text-fg',
        tone === 'danger' && 'border-danger/30 bg-danger/10 text-fg',
      )}
    >
      <span className={cn('shrink-0', tone === 'warning' && 'text-warning', tone === 'danger' && 'text-danger', tone === 'info' && 'text-fg-muted')}>{icon}</span>
      <span className="min-w-0 flex-1">{children}</span>
      {actions ? (
        // Most actions close the banner: the focus then goes to the page below, not back to the top.
        <span className="flex shrink-0 items-center gap-1" onClickCapture={(event) => landAfterDismissPress(event.nativeEvent, event.currentTarget)}>
          {actions}
        </span>
      ) : null}
    </div>
  );
}

/** "about 5 minutes ago" for a timestamp. */
function minutesAgo(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) return uiText('moments ago');
  if (minutes < 60) return minutes === 1 ? uiText('about 1 minute ago') : uiFormat`about ${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return hours === 1 ? uiText('about 1 hour ago') : uiFormat`about ${hours} hours ago`;
  return uiFormat`${Math.round(hours / 24)} days ago`;
}

/**
 * The offer to restore unsaved changes from an earlier visit. Dismissing it
 * (× or Escape) only hides it: the copy stays for the next visit. When a
 * listed slide changes while it waits, it warns that Restore replaces the
 * newer version.
 */
function RecoveryBanner({ offer, order }: { offer: RecoveryOffer; order: readonly string[] }): ReactNode {
  const slides = useDeck((s) => s.slides);
  const noted = useRecoveryOffer((s) => s.changed);
  const changedNow = changedSinceOffer(offer, { slides });
  const changedKey = changedNow.join('\n');
  useEffect(() => {
    if (changedKey) useRecoveryOffer.getState().noteChanged(changedKey.split('\n'));
  }, [changedKey]);
  const changed = new Set([...noted, ...changedNow]);
  const changedOutline = useDeck(s => !!offer.index && outlineMoved(offer, serializeDeckIndex(s.index)));
  const words = changedOutline ? {
    sentence: uiText('The slide order, sections or title changed. Restoring your unsaved changes will replace the newer outline.'),
    discard: uiText('Keep newer version'),
  } : offerWords(
    Object.keys(offer.slides).map((id) => ({ number: order.indexOf(id) + 1, changed: changed.has(id) })),
    offer.index !== undefined,
    minutesAgo(offer.at),
  );
  const answer = (choice?: () => void): void => {
    choice?.();
    useRecoveryOffer.getState().set(null);
    focusStage();
  };
  const restore = (): void => {
    if (restoreRecovery(offer)) answer(() => schedule(0));
    else focusStage();
  };
  return (
    <Banner
      tone="warning"
      icon={<History className="size-3.5" />}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || isComposingKey(event.nativeEvent)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) answer();
      }}
      actions={
        <>
          <Button size="sm" variant="primary" onClick={restore}>
            {uiText('Restore')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => answer(() => discardRecovery(offer))}>
            {words.discard}
          </Button>
          <IconButton size="sm" label={uiText('Dismiss')} noTooltip icon={<X className="size-3.5" />} onClick={() => answer()} />
        </>
      }
    >
      {words.sentence}
    </Banner>
  );
}

/** Hands the focus to the stage when `box` goes away with the focus still in it (what it told about is over). */
function useStageAfter(box: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = box.current;
    return () => {
      if (element?.contains(document.activeElement)) queueMicrotask(focusStage);
    };
  }, [box]);
}

/** A request the agent did not get, for the person to copy. */
function CopyRequest({ text, tone }: { text: string; tone: 'info' | 'warning' }): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  useStageAfter(box);
  // A click into the field selects everything; its mouseup would put the caret down instead.
  const selectedByFocus = useRef(false);
  return (
    <div ref={box} className={cn('shrink-0 border-b px-3 py-2', tone === 'warning' ? 'border-warning/30 bg-warning/5' : 'border-line bg-surface-2')}>
      <FieldTextArea
        label={uiText('Copy this and paste it to the agent:')}
        readOnly
        autosize
        size="xs"
        value={text}
        className="max-h-32 font-mono"
        onFocus={(event) => {
          event.currentTarget.select();
          selectedByFocus.current = true;
        }}
        onMouseUp={(event) => {
          if (selectedByFocus.current) event.preventDefault();
          selectedByFocus.current = false;
        }}
      />
    </div>
  );
}

interface TroubleBannerProps {
  tone: 'info' | 'warning';
  icon: ReactNode;
  children: ReactNode;
  /** Who is asked (null: this viewer cannot ask). */
  agentName: string | null;
  /** Sends the request; resolves to its text when it did not reach the agent. */
  ask: () => Promise<string | null>;
  /** What the request is about: one shown for copying goes when this changes. */
  about: string;
  onDismiss?: () => void;
}

/**
 * Something wrong with a slide, with "Ask the agent to fix". When the request
 * cannot be sent, it is shown for the person to copy.
 */
function TroubleBanner({ tone, icon, children, agentName, ask, about, onDismiss }: TroubleBannerProps): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  useStageAfter(box);
  const [unsent, setUnsent] = useState<{ about: string; text: string } | null>(null);
  const request = async (): Promise<void> => {
    const text = await ask();
    setUnsent(text === null ? null : { about, text });
  };
  return (
    <div ref={box} className="flex shrink-0 flex-col">
      <Banner
        tone={tone}
        icon={icon}
        actions={
          <>
            {agentName !== null ? (
              <Button size="sm" variant="ghost" icon={<Bot className="size-3.5" />} onClick={() => void request()}>
                {uiFormat`Ask ${agentName} to fix`}
              </Button>
            ) : null}
            {onDismiss ? <IconButton size="sm" label={uiText('Dismiss')} noTooltip icon={<X className="size-3.5" />} onClick={onDismiss} /> : null}
          </>
        }
      >
        {children}
      </Banner>
      {unsent?.about === about && agentName !== null ? <CopyRequest text={unsent.text} tone={tone} /> : null}
    </div>
  );
}

/** A slide held read-only: errors in its file, or a file the editor failed on. */
function HeldBanner({ slideId, entry, agentName }: { slideId: string; entry: SlideEntry; agentName: string | null }): ReactNode {
  return (
    <TroubleBanner tone="warning" icon={<AlertTriangle className="size-3.5" />} agentName={agentName} ask={() => askAgentToFix([slideId])} about={fixPromptOwner(slideId, entry)}>
      {entry.unreadable ? entry.held : <>{uiText('This slide\'s file has errors, so it\'s read-only here:')} {entry.held}</>}
    </TroubleBanner>
  );
}

/** Parts of a slide that cannot be shown. Closed, it comes back only with a part it has not told about. */
function NotShownBanner({ slideId, parts, agentName }: { slideId: string; parts: readonly string[]; agentName: string | null }): ReactNode {
  const dismiss = (): void => {
    useClosedNotices.getState().close(parts);
    focusStage();
  };
  return (
    <TroubleBanner tone="info" icon={<Info className="size-3.5" />} agentName={agentName} ask={() => askAgentToRebuild(slideId)} about={JSON.stringify([slideId, parts])} onDismiss={dismiss}>
      {uiText('Part of this slide can\u2019t be shown, but it\u2019s still saved.')}
    </TroubleBanner>
  );
}

/** How long a deck may be without its shared stylesheet before the page says so: whoever writes the deck may be about to add it. */
const STYLESHEET_WAIT_MS = 20_000;

/** `project/deck.css` is missing, so the slides written for it are drawn without its rules. */
function StylesheetBanner({ agentName }: { agentName: string | null }): ReactNode {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), STYLESHEET_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!waited) return null;
  return (
    <TroubleBanner tone="warning" icon={<AlertTriangle className="size-3.5" />} agentName={agentName} ask={askAgentForStylesheet} about="">
      {uiText('This presentation\u2019s styles haven\u2019t loaded, so its slides may not look right. What was saved is still there.')}
    </TroubleBanner>
  );
}

/** The banners. */
export function Banners(): ReactNode {
  const readOnly = useDeck((s) => s.readOnly);
  const status = useDeck((s) => s.status);
  const dirty = useDeck(isDirty);
  const save = useDeck((s) => s.save);
  const { problem, read, waiting } = useFeedback();
  const persisted = useRecoveryState(s => s.persisted);
  const indexError = useDeck((s) => s.indexError);
  const kept = useDeck((s) => s.kept);
  const current = useView((s) => s.current);
  const entry = useDeck((s) => (current ? s.slides[current] : undefined));
  const conflicts = useDeck((s) => s.slides);
  const index = useDeck((s) => s.index);
  const importStage = useImportStage((s) => s.stage);
  const offer = useRecoveryOffer((s) => s.offer);
  const agent = useAgent((s) => s.status);
  const order = useOrder();
  const closedParts = useClosedNotices((s) => s.parts);
  const [comparing, setComparing] = useState<number | null>(null);
  if (status !== 'ready') return null;

  const conflicted = Object.keys(conflicts).filter((id) => conflicts[id]!.conflict);
  const out: ReactNode[] = [];

  if (readOnly) {
    out.push(
      <Banner key="ro" tone={indexError || dirty ? 'warning' : 'info'} icon={<Lock className="size-3.5" />}>
        {indexError
          ? /newer/i.test(indexError)
            ? uiText('This presentation was saved by a newer version of Slides and opens read-only here. Reload with an updated editor.')
            : uiFormat`Saving is paused. Fix the outline to resume editing. ${indexError}`
          : uiText("View only. You don't have permission to edit this presentation.")}
        {dirty && ` ${recoveryHint(persisted)}`}
      </Banner>,
    );
  } else if (dirty && save === 'offline' && problem) {
    out.push(
      <Banner key="save" tone="warning" icon={<AlertTriangle className="size-3.5" />}
        actions={<Button size="sm" variant="ghost" onClick={retryNow}>{uiText('Retry save')}</Button>}>
        {problemSummary(problem)} {recoveryHint(persisted)}
      </Banner>,
    );
  } else if (waiting && dirty) {
    out.push(<Banner key="waiting" tone="info" icon={<History className="size-3.5" />}>{uiText('Your changes are waiting to save.')}</Banner>);
  }

  if (read) {
    out.push(
      <Banner key="loading" tone={read === 'busy' ? 'info' : 'warning'} icon={<History className="size-3.5" />}
        actions={read === 'failed' ? <Button size="sm" variant="ghost" onClick={retryReads}>{uiText('Retry loading')}</Button> : null}>
        {read === 'busy' ? uiText('Loading recent changes\u2026') : uiText('Could not load recent changes. Showing the last available version.')}
      </Banner>,
    );
  }

  const large = order.flatMap((id, i) => conflicts[id]?.savedTooLarge ? [i + 1] : []);
  if (large.length) {
    out.push(
      <Banner key="large" tone="warning" icon={<AlertTriangle className="size-3.5" />}>
        {large.length === 1 ? uiFormat`Slide ${large[0]} was saved but exceeds 1 MB.` : uiFormat`Slides ${large.join(', ')} were saved but exceed 1 MB each.`}
        {' '}{uiText('The editor cannot display files this large after reload. Reduce image sizes or split the content across slides.')}
      </Banner>,
    );
  }

  if (offer && !readOnly) out.push(<RecoveryBanner key="recovery" offer={offer} order={order} />);

  for (const id of conflicted) {
    const conflict = conflicts[id]!.conflict!;
    const n = order.indexOf(id) + 1;
    const resolve = (choice: 'mine' | 'theirs' | 'copy'): void => {
      const state = useDeck.getState();
      const copyId = choice === 'copy' ? newSlideId(new Set([...Object.keys(state.slides), ...Object.keys(state.trash)])) : undefined;
      state.resolveConflict(id, choice, copyId);
      if (copyId) useView.getState().showSlide(copyId);
      schedule(0);
    };
    out.push(
      <Banner
        key={`conflict-${id}`}
        tone="danger"
        icon={<AlertTriangle className="size-3.5" />}
        actions={
          conflict.reason === 'deleted' ? (
            <>
              <Button size="sm" variant="primary" onClick={() => resolve('mine')}>
                {uiText('Keep my version')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => resolve('theirs')}>
                {uiText('Delete it')}
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="primary" onClick={() => resolve('mine')}>
                {uiText('Use mine')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => resolve('theirs')}>
                {uiText('Use theirs')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => resolve('copy')}>
                {uiText('Save mine as a copy')}
              </Button>
            </>
          )
        }
      >
        {conflict.reason === 'deleted'
          ? uiFormat`Slide ${n} was deleted elsewhere while you were editing it.`
          : uiFormat`Slide ${n} was changed elsewhere at the same time as you. Choose which version to keep.`}
        {id !== current ? (
          <button type="button" className="ml-1 text-accent hover:underline" onClick={() => useView.getState().showSlide(id)}>
            {uiText('Show it')}
          </button>
        ) : null}
      </Banner>,
    );
  }

  kept.slice(0, 3).forEach((item, position) => {
    const n = Math.max(1, deckOrder(useDeck.getState()).indexOf(item.id) + 1);
    if (item.reason === 'overwritten') {
      out.push(
        <Banner
          key={`kept-${item.at}-${item.id}`}
          tone="warning"
          icon={<Undo2 className="size-3.5" />}
          actions={
            <>
              <Button size="sm" variant="ghost" icon={<Columns2 className="size-3.5" />} onClick={() => setComparing(position)}>
                {uiText('Compare')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCcw className="size-3.5" />}
                disabled={readOnly}
                onClick={() => {
                  useDeck.getState().bringBack(position);
                  useView.getState().showSlide(item.id);
                  schedule(0);
                }}
              >
                {uiText('Bring back')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => useDeck.getState().dismissKept(position)}>
                {uiText('Dismiss')}
              </Button>
            </>
          }
        >
          {uiText('A save made at the same moment replaced your changes to slide')} {n}.
        </Banner>,
      );
      return;
    }
    out.push(
      <Banner
        key={`kept-${item.at}-${item.id}`}
        tone="info"
        icon={<Undo2 className="size-3.5" />}
        actions={
          <>
            <Button
              size="sm"
              variant="ghost"
              icon={<RotateCcw className="size-3.5" />}
              onClick={() => {
                const state = useDeck.getState();
                const newId = newSlideId(new Set([...Object.keys(state.slides), ...Object.keys(state.trash)]));
                state.restoreKept(position, newId);
                useView.getState().showSlide(newId);
                schedule(0);
              }}
            >
              {uiText('Restore as new slide')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => useDeck.getState().dismissKept(position)}>
              {uiText('Dismiss')}
            </Button>
          </>
        }
      >
        {item.reason === 'mine-chosen'
          ? uiFormat`The other version of slide ${n} was set aside.`
          : uiFormat`Your version of slide ${n} was set aside.`}
      </Banner>,
    );
  });

  const agentName = readOnly ? null : agent.name;
  if (entry?.place !== undefined && currentSourceDeck()?.missing) out.push(<StylesheetBanner key="stylesheet" agentName={agentName} />);
  if (entry?.held && current) out.push(<HeldBanner key={`held-${current}`} slideId={current} entry={entry} agentName={agentName} />);

  const notShown = entry && !entry.held ? slideNotShownParts(entry.slide) : [];
  if (current && hasUnclosedPart(notShown, closedParts)) out.push(<NotShownBanner key={`not-shown-${current}`} slideId={current} parts={notShown} agentName={agentName} />);

  const importing = readOnly ? null : importNotice({ index, slides: conflicts, stage: importStage }, agent.busy);
  if (importing) {
    out.push(
      <Banner
        key="importing"
        tone="info"
        icon={<Info className="size-3.5" />}
        actions={importing.button ? <ImportPanel resume /> : undefined}
      >
        {importing.words}
      </Banner>,
    );
  }

  if (!out.length) return <ImportSummaryDialog />;
  return (
    <div data-open-artifacts-banners="" className="flex shrink-0 flex-col">
      {out}
      {comparing !== null ? <CompareDialog position={comparing} onClose={() => setComparing(null)} /> : null}
      <ImportSummaryDialog />
    </div>
  );
}
