/**
 * The Slides editor: the slide rail on the left (headed by the View menu;
 * hidden in a narrow window, where short lines at the stage's left edge stand
 * in for it and open into a card of thumbnails), the stage in the middle (or the grid / canvas view) with
 * the speaker notes under the slide and the floating cards and toolbar over
 * it, and the properties panel or the comment list on the right; dialogs
 * and the show on top of everything.
 */

import { uiText } from './i18n/locale.ts';
import { useEffect, useRef, type ReactNode } from 'react';
import { Presentation } from 'lucide-react';
import { LIMITS } from '@openartifactsai/slides-core';
import { CrashBoundary } from '@openartifactsai/ui';
import { inSafari, watchTextareaArrows } from '@openartifactsai/ui/textarea-arrows';
import { useDeck } from './state/deck.ts';
import { useOrder } from './state/outline.ts';
import { useUi } from './state/ui.ts';
import { propertiesWanted, railWanted, slideOnly, useView, watchRailFit, watchTightTyping } from './state/view.ts';
import { watchSlidePicks } from './components/useSlideDrag.ts';
import { watchKeyboardRoom } from './lib/keyboard-room.ts';
import { deckTitle } from './lib/deck-title.ts';
import { installKeyboard } from './keyboard.ts';
import { startPresence, useAgent, usePresence } from './services/agent.ts';
import { installClipboard } from './services/clipboard.ts';
import { installLockedSelection } from './services/lock-selection.ts';
import { canChange } from './services/commands.ts';
import { emptyDeckMessage, emptyDeckToolbar } from './lib/empty-deck.ts';
import { startComments, useComments } from './services/comments.ts';
import { startCreation, useCreation, useImportPending } from './services/creation.ts';
import { startCursors } from './services/cursors.ts';
import { startDesignSystems } from './services/design-systems.ts';
import { stillsHeld } from './services/embed-stills.ts';
import { startFrameFocus } from './services/frame-focus.ts';
import { HistoryDialog } from './components/HistoryDialog.tsx';
import { startHistory } from './services/history.ts';
import { initialSlide, startLocationSync } from './services/location.ts';
import { watchRecovery } from './services/recovery.ts';
import { maybeSession, resolveSrc, startSession } from './services/session.ts';
import { startShellBridge, waitingSaved } from './services/shell.ts';
import { awaitPhoneShow, startPhoneShow, usePhoneShow } from './services/phone-show.ts';
import { watchPrinting } from './services/print.ts';
import { focusStage } from './lib/focus-landing.ts';
import { openWithRetry } from './services/open-retry.ts';
import { followCards } from './services/linked-artifacts.ts';
import { loadDeck } from './services/sync.ts';
import { holdStills } from './render/embed-still.ts';
import { syncDeckFonts } from './render/fonts.ts';
import { Banners, useRecoveryOffer } from './components/Banners.tsx';
import { OpenFailed } from './components/OpenFailed.tsx';
import { OpeningView } from './components/OpeningView.tsx';
import { CrashCard } from './components/CrashCard.tsx';
import { CreationAnnouncer, CreationStatus, CreationView } from './components/Creation.tsx';
import { Dialogs } from './components/Dialogs.tsx';
import { MissingFontDialog } from './components/MissingFontDialog.tsx';
import { StartDeck } from './components/StartDeck.tsx';
import { FindBar } from './components/FindBar.tsx';
import { Rail } from './components/Rail.tsx';
import { SlideEdgeLines } from './components/SlideEdgeLines.tsx';
import { useEdgeLinesShown } from './components/useEdgeLinesShown.ts';
import { Stage } from './components/Stage.tsx';
import { StageChrome } from './components/StageChrome.tsx';
import { Announcer, ExportDeliveryDialog, TipGroup } from '@openartifactsai/editor-kit/react';
import { announce, closeMenusForFiles, guardFileDrops, keepPageScale } from '@openartifactsai/editor-kit';
import { COMMENTS_ROOM, CommentList } from './components/comments/CommentList.tsx';
import { PropertiesPanel } from './components/properties/PropertiesPanel.tsx';
import { Presenter } from './components/present/Presenter.tsx';
import { CanvasView } from './components/views/CanvasView.tsx';
import { GridView } from './components/views/GridView.tsx';
import { VideoShrinkNotice } from '@openartifactsai/editor-kit/video-shrink/notice';

/** Said when the slide on stage was removed elsewhere. */
const SLIDE_REMOVED = uiText('The slide you were on was removed.');

/** Connects, loads the deck and picks the first slide. Runs once. */
async function boot(): Promise<void> {
  await startSession();
  await loadDeck();
  const deck = useDeck.getState();
  if (deck.status !== 'ready') return;
  // Start at the linked slide when opening a shared address.
  const first = initialSlide();
  useView.getState().showSlide(first);
  startLocationSync();
  startPresence();
  startCreation();
  startPhoneShow(first, () => useRecoveryOffer.getState().offer !== null);
  const room = maybeSession()?.room;
  if (room) {
    startCursors(room, {
      ids: () => usePresence.getState().peers.map((p) => p.id),
      subscribe: (listener) =>
        usePresence.subscribe((state, previous) => {
          if (state.peers !== previous.peers) listener();
        }),
    });
  }
  startShellBridge();
  followCards();
  void startComments();
  void startHistory();
  startDesignSystems();
  // Unsaved changes from an earlier visit wait for the person's choice.
  const offerRecovery = () => watchRecovery(offer => useRecoveryOffer.getState().set(offer));
  if (!deck.readOnly) offerRecovery();
  else if (!deck.viewOnly) {
    const off = useDeck.subscribe(state => {
      if (state.readOnly) return;
      off();
      offerRecovery();
    });
  }
  document.title = deckTitle(deck) || uiText('Slides');
}

const openDeck = openWithRetry(boot);

/** The stage is blank until the first slide is picked, right after the deck opens. */
const landOnStage = (): void => {
  requestAnimationFrame(() => {
    if (document.activeElement === document.body) focusStage();
  });
};
awaitPhoneShow();

/**
 * The deck has no slides yet: a faint deck icon, one line, and Add slide
 * (which opens the layout picker), centred on the whole stage.
 */
function EmptyDeck(): ReactNode {
  const importing = useImportPending();
  // The notice above says how the import goes and takes the file again.
  const editable = useDeck((s) => !s.readOnly) && canChange() && !importing;
  const agent = useAgent((s) => s.status);
  const writing = useCreation((s) => s.writing);
  // The agent is writing this deck: its outline as skeleton cells.
  if (writing && !importing) return <CreationView />;
  if (editable) return <StartDeck agent={agent.available ? agent.name : null} />;
  return (
    <div data-open-artifacts-empty-deck="" className="flex min-w-0 flex-1 flex-col overflow-y-auto text-center">
      <div className="m-auto flex flex-col items-center gap-3 p-6">
        <Presentation className="size-14 text-chrome-fg opacity-25" strokeWidth={1.5} aria-hidden />
        <p className="max-w-md text-sm text-chrome-muted">{emptyDeckMessage({ editable, agent: agent.available ? agent.name : null })}</p>
        {editable ? (
          <button
            type="button"
            className="h-7 rounded-[6px] bg-chrome-hover px-2.5 text-[13px] font-control text-chrome-fg outline-none hover:bg-chrome-selected focus-visible:ring-2 focus-visible:ring-chrome-focus"
            onClick={() => useUi.getState().open('newSlide')}
          >
            {uiText('Add slide')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function App(): ReactNode {
  const status = useDeck((s) => s.status);
  const title = useDeck(deckTitle);
  const faces = useDeck((s) => s.index.faces);
  const order = useOrder();
  const mode = useView((s) => s.mode);
  const canvasEdit = useView((s) => s.canvasEdit);
  const current = useView((s) => s.current);
  const showRail = useView(railWanted);
  const bottomRail = useView((s) => s.compact || s.bottomRail);
  const compact = useView((s) => s.compact);
  const showProperties = useView(propertiesWanted);
  const readOnly = useDeck((s) => s.readOnly);
  const writing = useCreation((s) => s.writing);
  const importing = useImportPending();
  const commentsOpen = useComments((s) => s.listOpen && s.available);
  const edgeLines = useEdgeLinesShown();
  const showAwaited = usePhoneShow((s) => s.waiting);
  const alone = useView(slideOnly);
  const smallCard = useView((s) => s.smallCard);

  useEffect(() => {
    openDeck();
    const keyboard = installKeyboard();
    const clipboard = installClipboard();
    const locks = installLockedSelection();
    const drops = guardFileDrops(window, closeMenusForFiles);
    const railFit = watchRailFit();
    const tightTyping = watchTightTyping();
    const keyboardRoom = watchKeyboardRoom();
    const picks = watchSlidePicks();
    const prints = watchPrinting();
    const frameFocus = startFrameFocus();
    holdStills(stillsHeld);
    return () => {
      railFit();
      tightTyping();
      keyboardRoom();
      picks();
      prints();
      frameFocus();
      keyboard();
      clipboard();
      locks();
      drops();
    };
  }, []);

  useEffect(() => (inSafari(window) ? watchTextareaArrows(document) : undefined), []);
  // A show keeps the browser's pinch, to look closer at a slide.
  useEffect(() => keepPageScale(() => useView.getState().presenting !== null), []);

  useEffect(() => {
    if (title) document.title = title;
  }, [title]);

  // The deck's typefaces load into the page (and follow index changes).
  useEffect(() => {
    if (status === 'ready') syncDeckFonts(faces, resolveSrc);
  }, [status, faces]);

  // The slide on stage left the deck (deleted here or elsewhere): show its neighbour. A delete here
  // moves off the slide first, so one still on stage was removed elsewhere, and that is said.
  const lastIndex = useRef(0);
  const settledOn = useRef<string | null>(null);
  useEffect(() => {
    if (status !== 'ready') return;
    const at = current ? order.indexOf(current) : -1;
    if (at >= 0) {
      lastIndex.current = at;
      settledOn.current = current;
      return;
    }
    const next = order[Math.min(lastIndex.current, order.length - 1)] ?? null;
    if (next !== current) useView.getState().showSlide(next);
    if (current !== null && current === settledOn.current && next !== null) announce(SLIDE_REMOVED);
  }, [status, order, current]);

  if (status === 'error') return <OpenFailed retry={openDeck} land={landOnStage} />;
  if (status === 'loading' || showAwaited) return <OpeningView show={showAwaited} />;

  // The one-slide stage is up: the edit view, or a slide edited on the canvas.
  const onStage = mode === 'edit' || canvasEdit;
  const empty = order.length === 0;
  const railShown = mode === 'edit' && showRail && !empty;
  // An empty deck's own Add slide stands in for the top-left card, as nothing else there applies yet.
  const emptyToolbar = mode === 'edit' && emptyDeckToolbar({ editable: !readOnly && canChange(), writing, importing, slides: order.length, maxSlides: LIMITS.slides });

  return (
    <CrashBoundary fallback={<CrashCard />}>
      <TipGroup>
        <div data-slide-workspace="" data-compact={compact || undefined} className="relative flex h-full bg-stage text-fg">
          {railShown && !bottomRail && !alone ? <Rail /> : null}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <Banners />
            <main className="relative flex min-h-0 min-w-0 flex-1">
              {mode === 'edit' ? empty ? <EmptyDeck /> : <Stage /> : mode === 'grid' ? <GridView /> : <CanvasView />}
              <StageChrome onStage={onStage && !empty} startCard={(!railShown || bottomRail) && !(mode === 'edit' && empty)} emptyDeck={emptyToolbar} />
              {edgeLines ? <SlideEdgeLines /> : null}
              <FindBar />
              <CreationStatus />
              <CreationAnnouncer />
              <Announcer />
            </main>
            {railShown && bottomRail && !alone ? <Rail bottom /> : null}
          </div>
          {onStage && showProperties && !empty && !commentsOpen && !smallCard ? <PropertiesPanel /> : null}
          {/* The All comments panel floats at the right; this keeps its room, so the stage narrows beside it. */}
          {commentsOpen && !compact ? <div data-open-artifacts-comments-room="" aria-hidden className="shrink-0" style={{ width: COMMENTS_ROOM }} /> : null}
          <CommentList />
          <Dialogs />
          <MissingFontDialog />
          <ExportDeliveryDialog downloads={maybeSession()?.downloads ?? null} onSaved={waitingSaved} home={focusStage} />
          <VideoShrinkNotice />
          <HistoryDialog />
          <Presenter />
        </div>
      </TipGroup>
    </CrashBoundary>
  );
}
