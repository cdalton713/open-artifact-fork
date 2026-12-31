/**
 * The Design editor: canvas or focused view, floating bars, the composer
 * and the properties panel.
 */

import { uiFormat, uiText } from './i18n/locale.ts';
import { Loader2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useBoardPaste, finishBoardPaste } from './services/clipboard.ts';
import { Button, Dialog, EmptyState, cn } from '@openartifactsai/ui';
import { useDocument } from './state/document.ts';
import { useView } from './state/view.ts';
import { session, startSession } from './services/session.ts';
import { loadProject } from './services/sync.ts';
import { askAgentToFixIndex, startPresence } from './services/agent.ts';
import { startFollow } from './services/follow.ts';
import { startShowing } from './services/show.ts';
import { startShellBridge } from './services/shell.ts';
import { startLinkedArtifacts, usePastedLinkOffer } from './services/linked-artifacts.ts';
import { installKeyboard } from './keyboard.ts';
import { placeImages } from './services/images.ts';
import { fillSlot, selectedSlot } from './services/picture-slots.ts';
import { placeVideos } from './services/videos.ts';
import { Canvas } from './components/Canvas.tsx';
import { FocusedView } from './components/FocusedView.tsx';
import { PartView } from './components/PartView.tsx';
import { EmbedZoom } from './components/EmbedZoom.tsx';
import { startEmbedSurface, useEmbed } from './services/embed-surface.ts';
import { gotoPart, isPartView, startPartView, usePart } from './services/part-view.ts';
import { placeThere } from './lib/part-view.ts';
import { startPartReport } from '@openartifactsai/editor-kit/part-report';
import { Thumbnail, useThumbnail } from './components/Thumbnail.tsx';
import { ScreenFill } from './components/ScreenFill.tsx';
import { screenFills, startPrototype } from './services/prototype.ts';
import { startExpandReturn } from './services/expand-return.ts';
import { EndCard, FootToolbar, StartCard } from './components/Toolbar.tsx';
import { AnnotateToolbar, TipGroup } from '@openartifactsai/editor-kit/react';
import { Composer } from './components/Composer.tsx';
import { PropertiesPanel, useSheetLayout } from './components/PropertiesPanel.tsx';
import { CrashBoundary } from './components/CrashBoundary.tsx';
import { ZoomReadout } from './components/ZoomReadout.tsx';
import { FollowChip, PeerFollowChip } from './components/FollowChip.tsx';
import { FullScreenBar } from './components/FullScreen.tsx';
import { CollabAside, CollabCard, useCollabAside } from './components/Collab.tsx';
import { CommentList } from './components/comments/CommentList.tsx';
import { HistoryPreview } from './components/HistoryPreview.tsx';
import { VideoShrinkNotice } from '@openartifactsai/editor-kit/video-shrink/notice';
import { startCollab } from './services/collab.ts';
import { canComment, designComments } from './services/comments.ts';
import { viewportCenter } from './services/commands.ts';
import { installClipboard } from './services/clipboard.ts';
import { startDesignSystems } from './services/design-systems.ts';
import { announce, startAnnouncer } from './services/announce.ts';
import { startArtboardSteps } from './services/artboard-steps.ts';
import { startWorkingBoard } from './services/working-board.ts';
import { startFullScreen } from './services/full-screen.ts';
import { editorIsHidden, useEditorHidden } from './state/full-screen.ts';
import { usePlayBars } from './services/play-bars.ts';
import { openPlace, openPlaceInAddress, pageInAddress, startPageHistory, watchAddress } from './services/page-link.ts';
import { openingPage } from './lib/opening-page.ts';
import { startRecovery } from './services/recovery.ts';
import { guardFileDrops, keepPageScale, lastSeen } from '@openartifactsai/editor-kit';
import { Announcer, ExportDeliveryDialog } from '@openartifactsai/editor-kit/react';
import { FindBar } from './components/FindBar.tsx';
import { RecoveryBanner } from './components/RecoveryBanner.tsx';
import { ExportProgress } from './components/ExportProgress.tsx';
import { ExportNotesDialog } from './components/ExportNotes.tsx';
import { sayDelivered } from './services/export.ts';
import { MissingFontDialog } from './components/MissingFont.tsx';
import { loadAddedFonts } from './services/added-fonts.ts';
import { FileChangedDialog } from './components/FileChanged.tsx';
import { ShortcutSheet } from './components/ShortcutSheet.tsx';
import { startFirstArtboard } from './services/first-artboard.ts';
import { startPictureCutouts } from './services/picture-edit.ts';
import { startTweakAnswers } from './services/tweaks.ts';
import { startPeerFollow } from './services/peer-follow.ts';

/**
 * Turns to the page (or artboard) the design opens on. Runs as soon as the
 * project is loaded, before the canvas first renders, so its first fit frames
 * that page and not every page at once.
 */
function openLaunchView(kept: string | null, prototype: string | null): void {
  const { canvas } = useDocument.getState();
  const view = useView.getState();
  const launch = canvas.launch;
  // A link to a place (`#artboard-<name>`, `#page-<id>`) or a page (`#page=<id>`) wins over the launch view.
  const linked = pageInAddress();
  if (!openPlaceInAddress(prototype)) {
    view.setPage(openingPage(canvas, linked, kept));
    if (!linked && launch?.view === 'focused' && canvas.boards[launch.file]) view.focus(launch.file);
  }
}

/** Connects, loads and applies the launch view. Runs once. */
async function boot(): Promise<void> {
  try {
    await startSession();
  } catch (error) {
    useDocument.getState().fail(error instanceof Error ? error.message : String(error));
    return;
  }
  // Framed at one artboard, or a preview: that artboard alone, read-only, and none of the canvas's own services.
  let part = false;
  const pages = lastSeen('page', session().shell?.artifactId);
  const prototype = lastSeen('design-screen', session().shell?.artifactId ?? location.pathname, () => globalThis.sessionStorage);
  await loadProject(() => {
    part = startPartView();
    if (part) return;
    startEmbedSurface(session().canEdit);
    openLaunchView(pages.read(), prototype.read());
  });
  if (useDocument.getState().status !== 'ready') return;
  startPartReport({
    shell: session().shell,
    present: (hash) => placeThere(hash, useDocument.getState().canvas),
    subscribe: (changed) => useDocument.subscribe(changed),
    arrive: (hash) => void (isPartView() ? gotoPart(hash) : openPlace(hash)),
  });
  if (part) {
    startShellBridge();
    document.title = useDocument.getState().title || uiText('Design');
    return;
  }
  startPrototype();
  startExpandReturn();
  startPageHistory();
  const remember = (view: ReturnType<typeof useView.getState>) => {
    const file = view.screen?.file;
    prototype.keep(JSON.stringify({ v: 1, file, plays: !!file && view.playing === file }));
  };
  remember(useView.getState());
  useView.subscribe((view, previous) => {
    if (view.screen?.file !== previous.screen?.file || view.playing !== previous.playing) remember(view);
  });
  watchAddress((page) => {
    if (page) pages.keep(page);
  });
  startDesignSystems();
  startAnnouncer();
  startArtboardSteps();
  startWorkingBoard();
  startFullScreen();
  startFirstArtboard();
  startRecovery();
  startPresence();
  startPeerFollow();
  startPictureCutouts();
  startTweakAnswers();
  startFollow();
  startShowing();
  startCollab();
  startShellBridge();
  startLinkedArtifacts();
  // Added fonts, and the installed ones when the page may list them: the missing-font question needs both.
  void loadAddedFonts();
  document.title = useDocument.getState().title || uiText('Design');
}

let booted = false;

/** A load still running after this long says so (screen readers hear it too). */
const SLOW_LOAD_MS = 20_000;

function Loading() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = root.current;
    // A page loading inside a link card must leave focus in the surrounding editor.
    if (!box || !document.hasFocus() || document.activeElement !== document.body) return;
    const first = box.querySelector<HTMLElement>('button:enabled, a[href], input:enabled, [tabindex="0"]');
    if (!first) box.tabIndex = -1;
    (first ?? box).focus({ preventScroll: true });
    if (!first) box.removeAttribute('tabindex');
  }, []);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div ref={root} data-editor-loading="" className="flex h-full flex-col items-center justify-center gap-3 bg-canvas">
      <Loader2 className="size-5 animate-spin text-fg-subtle" aria-label={uiText("Loading")} />
      <div role="status" aria-live="polite" className="sr-only">
        {slow ? uiText('Still loading.') : ''}
      </div>
    </div>
  );
}

/** What is said when the saved layout stops (or starts again) being readable: the design is read-only meanwhile. */
export const LAYOUT_WORDS = {
  damaged: uiText('This design is read-only for now. Its saved layout has a problem. Ask the agent to fix the layout.'),
  damagedForViewer: uiText('This design\u2019s saved layout has a problem. Someone who can edit it can ask the agent to fix the layout.'),
  fixed: uiText('Layout fixed. You can edit this design again.'),
  fixedReadOnly: uiText('Layout fixed'),
} as const;

/** Announces a damaged canvas index once it is seen, and that it is fixed once it reads again. */
function useLayoutProblemAnnouncement(ready: boolean, canvasError: string | null, readOnly: boolean): void {
  const announced = useRef(false);
  useEffect(() => {
    if (!ready) return;
    if (canvasError) {
      announced.current = true;
      const canRepair = !readOnly && Boolean(session().agent) && session().viewer.role === 'owner';
      announce(canRepair ? LAYOUT_WORDS.damaged : LAYOUT_WORDS.damagedForViewer);
      return;
    }
    if (!announced.current) return;
    announced.current = false;
    announce(readOnly ? LAYOUT_WORDS.fixedReadOnly : LAYOUT_WORDS.fixed);
  }, [ready, canvasError, readOnly]);
}

export function App() {
  usePastedLinkOffer();
  const status = useDocument((s) => s.status);
  const thumbnail = useThumbnail();
  const error = useDocument((s) => s.error);
  const readOnly = useDocument(s => s.readOnly);
  const pendingPaste = useBoardPaste(s => s.pending);
  const canvasError = useDocument((s) => s.canvasError);
  const title = useDocument((s) => s.title);
  const mode = useView((s) => s.mode);
  const focused = useView((s) => s.focused);
  const panelOpen = useView((s) => s.panelOpen);
  const toolbarTop = useView((s) => s.toolbarTop);
  const narrow = useSheetLayout();
  // In Prototype view a playing screen in Fill takes the canvas's place.
  const fills = useView(screenFills);
  const screen = useView((s) => s.screen?.file ?? null);
  const aside = useCollabAside();
  const part = usePart((s) => s.shown);
  // In comment mode the annotation tools take the foot toolbar's seat (or the free one when the toolbar is at the top).
  const marking = designComments.store((s) => s.on && s.available) && canComment();
  // Another page shows the canvas to read: the canvas and its zoom controls alone.
  const reading = useEmbed((s) => s.surface === 'view');
  // The canvas tools stay over the Properties sheet of a narrow window.
  const sheetOpen = !reading && narrow && !aside && panelOpen && mode === 'canvas';
  const floatingPanel = !reading && !narrow && !aside && panelOpen && mode === 'canvas';
  const editorHidden = useEditorHidden();
  const bars = usePlayBars();
  const barLook = cn('transition-opacity duration-200 motion-reduce:transition-none', bars.away && 'pointer-events-none opacity-0 [&_*]:pointer-events-none!');
  useLayoutProblemAnnouncement(status === 'ready', canvasError, readOnly);

  useEffect(() => {
    if (!booted) {
      booted = true;
      void boot();
    }
    // The part view edits nothing and has no zoom: no editing keys, pastes, drops or pinches.
    if (isPartView()) return guardFileDrops(window);
    const offKeys = installKeyboard();
    const offDrops = guardFileDrops(window);
    const offPinches = keepPageScale(editorIsHidden);
    return () => {
      offKeys();
      offDrops();
      offPinches();
    };
  }, []);

  useEffect(() => {
    if (title) document.title = title;
  }, [title]);

  // Copy, cut and paste; pasted images become image notes at the viewport center, or fill a selected picture slot.
  useEffect(
    () =>
      isPartView() ? undefined : installClipboard((files) => {
        const images = files.filter((file) => file.type.startsWith('image/'));
        const videos = files.filter((file) => !file.type.startsWith('image/'));
        // One picture with a picture slot selected goes into the slot.
        const slot = files.length === 1 && images.length === 1 ? selectedSlot() : null;
        if (slot) {
          void fillSlot(slot, images[0]!).then((filled) => {
            if (!filled) void placeImages(images, viewportCenter());
          });
          return;
        }
        if (images.length) void placeImages(images, viewportCenter());
        if (videos.length) void placeVideos(videos, viewportCenter(), 'pasted');
      }),
    [],
  );

  if (status === 'loading') return <Loading />;
  if (status === 'error') {
    return (
      <div className="h-full bg-canvas">
        <EmptyState icon={<TriangleAlert className="size-6" />} title={uiText("This design could not be opened")}>
          {error}
        </EmptyState>
      </div>
    );
  }

  if (thumbnail.path && thumbnail.requested) return <CrashBoundary><Thumbnail path={thumbnail.path} pixels={thumbnail.pixels} /></CrashBoundary>;

  if (part) {
    return (
      <CrashBoundary>
        <div className="h-full bg-canvas text-fg">
          <PartView path={part.path} play={part.play} />
          <Announcer />
        </div>
      </CrashBoundary>
    );
  }

  // A render error shows a reload card instead of a blank page.
  return (
    <CrashBoundary>
      <div data-design-cover={thumbnail.path ? 'available' : undefined} className="flex h-full bg-canvas text-fg">
        {/* Paint behind the floating inspector, keeping the tools and zoom-to-fit in the unobscured area. */}
        <main data-bars-resting={bars.away ? '' : undefined} className={cn('relative min-w-0 flex-1', floatingPanel && '[&>[data-canvas-surface]]:w-screen')}>
          {mode === 'focused' && focused ? <FocusedView path={focused} /> : fills && screen ? <ScreenFill path={screen} /> : <Canvas />}
          <div className={editorHidden ? 'hidden' : 'contents'}>
            {reading ? (
              <>
                <div data-canvas-tools="" className="pointer-events-none absolute inset-x-0 top-3 flex flex-col items-center gap-2 px-2">
                  <div data-focus-region="find" className="contents">
                    <FindBar />
                  </div>
                </div>
                {mode === 'canvas' ? <EmbedZoom /> : null}
              </>
            ) : mode === 'canvas' ? (
              <TipGroup>
                {/* Over an artboard whose pointer the page cannot hear, the corner still brings the bars back. */}
                {bars.away ? <div aria-hidden className="absolute right-0 top-0 z-10 size-3" onPointerEnter={bars.reach} /> : null}
                <div className={cn('pointer-events-none inset-x-3 top-3 flex items-start justify-between gap-2', floatingPanel ? 'fixed' : 'absolute')}>
                  <div data-focus-region="top" data-play-bar="top" className={cn('flex min-w-0 gap-2', barLook)}>
                    <StartCard compact={toolbarTop} />
                  </div>
                  <div data-focus-region="top" data-play-bar="top" className={cn('flex shrink-0 gap-2', barLook)}>
                    <CollabCard />
                    <EndCard />
                  </div>
                </div>
                {/* Below the corner cards: the toolbar when it sits at the top, find, the restore offer. */}
                <div data-canvas-tools="" className="pointer-events-none absolute inset-x-0 top-[56px] flex flex-col items-center gap-2 px-2">
                  <div data-focus-region="find" className="contents">
                    <FindBar />
                  </div>
                  <RecoveryBanner />
                </div>
                <div data-canvas-tools="" className={cn('pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 px-2 pb-3', sheetOpen && 'fixed z-50')}>
                  <ZoomReadout />
                  <PeerFollowChip />
                  <FollowChip />
                  <div data-focus-region="composer" className="contents">
                    <Composer />
                  </div>
                  {marking ? (
                    <AnnotateToolbar comments={designComments} className="pointer-events-none flex w-full justify-center" />
                  ) : toolbarTop || fills ? null : (
                    <div data-play-bar="foot" className={barLook}>
                      <FootToolbar />
                    </div>
                  )}
                </div>
              </TipGroup>
            ) : (
              <>
                <div data-canvas-tools="" className="pointer-events-none absolute inset-x-0 top-[56px] flex flex-col items-center gap-2 px-2">
                  <div data-focus-region="find" className="contents">
                    <FindBar />
                  </div>
                  <RecoveryBanner />
                </div>
                <div data-canvas-tools="" className="pointer-events-none absolute inset-x-0 bottom-3 flex flex-col items-center gap-2">
                  {marking && <AnnotateToolbar comments={designComments} className="pointer-events-none flex w-full justify-center" />}
                  <Composer />
                </div>
              </>
            )}
            {canvasError ? (
              <div className="absolute inset-x-0 top-16 mx-auto w-fit max-w-[90%] rounded-lg bg-danger px-3 py-2 text-[12px] text-white shadow">
                {uiFormat`Not saved. canvas.json could not be read (${canvasError}). The editor will not change it until it is fixed.`}
                {!readOnly && session().agent && session().viewer.role === 'owner' ? <button className="ml-2 underline" onClick={() => void askAgentToFixIndex(canvasError)}>{uiText("Ask agent to fix")}</button> : null}
              </div>
            ) : null}
          </div>
          {pendingPaste ? (
            <Dialog
              open
              title={uiText('Paste artboards from another canvas?')}
              description={uiText('Only include component code if you trust the source. Without code, the artboards keep their static content.')}
              onOpenChange={open => { if (!open) finishBoardPaste('cancel'); }}
              footer={
                <div className="flex flex-wrap justify-end gap-2">
                  <Button onClick={() => finishBoardPaste('cancel')}>{uiText('Cancel')}</Button>
                  <Button onClick={() => finishBoardPaste('static')}>{uiText('Paste without code')}</Button>
                  <Button onClick={() => finishBoardPaste('code')}>{uiText('Paste with code')}</Button>
                </div>
              }
            >
              <p className="max-h-36 overflow-y-auto break-words">
                {pendingPaste.payload.boards.map(board => board.entry.title || board.path).join(', ')}
              </p>
            </Dialog>
          ) : null}
          <HistoryPreview />
          <ExportProgress />
          <ExportNotesDialog />
          <ExportDeliveryDialog downloads={session().downloads} onSaved={sayDelivered} />
          <MissingFontDialog />
          <FileChangedDialog />
          <ShortcutSheet />
          <CommentList />
          <Announcer />
          <VideoShrinkNotice />
          <FullScreenBar />
        </main>
        <div data-focus-region="panel" className={editorHidden ? 'hidden' : 'contents'}>
          {reading ? null : aside ? <CollabAside /> : panelOpen && mode === 'canvas' ? <PropertiesPanel /> : null}
        </div>
      </div>
    </CrashBoundary>
  );
}
