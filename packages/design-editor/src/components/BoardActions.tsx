/**
 * The controls at the right of an artboard's title (see lib/board-actions.ts):
 * the error mark, Tweaks, Open full window (Play full screen on a prototype),
 * Export, and on a prototype Reset and Play.
 *
 * As the title gets narrow, they hide one by one (still there for a screen
 * reader and the keyboard, and back while one has focus or an open menu);
 * Play keeps its icon longest.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { Download, Fullscreen, Maximize2, Play, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { BoardEntry } from '@openartifactsai/design-core';
import { cn, toast } from '@openartifactsai/ui';
import { mayExportHere } from '@openartifactsai/editor-kit';
import { useExportAllowed, ChromeMenu, ChromeMenuItem, ChromeMenuSeparator, Tip } from '@openartifactsai/editor-kit/react';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { openBoardAlone } from '../services/full-screen.ts';
import { stopPlaying } from '../services/prototype.ts';
import { session } from '../services/session.ts';
import { boardApi } from '../services/frames.ts';
import { exportAllPdf, exportAllPng, exportCanvasZip, exportHtmlZip, exportPagesPdf, exportPagesPng, exportPdf, exportPng, exportSelectedPdf, pageArtboards, pageOfBoard, pngOptions, type ExportOutcome } from '../services/export.ts';
import { otherPagesHaveArtboards } from '../lib/export-pages.ts';
import { boardExportItems, boardPlay, type BoardExportItem } from '../lib/board-actions.ts';
import { selectedBoardsOf } from '../lib/selection.ts';
import { flowPaper } from '../lib/pagination.ts';
import type { BoardProblem } from '../lib/board-errors.ts';
import { ErrorMark } from './BoardErrors.tsx';
import { VIEW_ONLY_REASON } from './PropertiesPanel.tsx';

// Visually hidden at a narrow title, unless the control (or something in it) has focus or an open menu.
const HIDE_PROBLEM = '@max-[13.75rem]/hdr:not-[:focus-visible,[aria-expanded=true],:has(:focus-visible,[aria-expanded=true])]:sr-only';
const HIDE_TWEAKS = '@max-[12.125rem]/hdr:not-[:focus-visible,[aria-expanded=true],:has(:focus-visible,[aria-expanded=true])]:sr-only';
const HIDE_DOWNLOAD = '@max-[10.5rem]/hdr:not-[:focus-visible,[aria-expanded=true],:has(:focus-visible,[aria-expanded=true])]:sr-only';
const HIDE_RESET = '@max-[8.75rem]/hdr:not-[:focus-visible,[aria-expanded=true],:has(:focus-visible,[aria-expanded=true])]:sr-only';
const HIDE_PLAY = '@max-[3.75rem]/hdr:not-[:focus-visible,[aria-expanded=true],:has(:focus-visible,[aria-expanded=true])]:sr-only';
// Without Play, each control hides at its own width, by how many come before it.
const NARROW = [
  '@max-[5.625rem]/hdr:not-[:focus-visible,[aria-expanded=true],:has(:focus-visible,[aria-expanded=true])]:sr-only',
  '@max-[7.25rem]/hdr:not-[:focus-visible,[aria-expanded=true],:has(:focus-visible,[aria-expanded=true])]:sr-only',
  '@max-[8.875rem]/hdr:not-[:focus-visible,[aria-expanded=true],:has(:focus-visible,[aria-expanded=true])]:sr-only',
  '@max-[10.5rem]/hdr:not-[:focus-visible,[aria-expanded=true],:has(:focus-visible,[aria-expanded=true])]:sr-only',
];

const ICON_BUTTON = 'flex size-4 shrink-0 items-center justify-center rounded text-inherit hover:bg-hover hover:text-fg aria-pressed:bg-hover';
const PLAY_BUTTON = 'flex h-4 shrink items-center rounded-[3px] border border-current px-1 py-0 text-[9px] leading-none font-medium uppercase tracking-[0.05em] text-inherit';

const stop = (event: { stopPropagation(): void }): void => event.stopPropagation();

function reportExport(outcome: ExportOutcome): void {
  if (outcome.state === 'busy') toast.add({ title: uiText('Still exporting\u2026') });
  else if (outcome.state === 'failed') toast.add(outcome.title ? { title: outcome.title } : { title: uiText('Couldn\u2019t export'), description: outcome.reason });
}

export function BoardActions({ path, entry, title, problem, tweakable }: { path: string; entry: BoardEntry; title: string; problem: BoardProblem | null; tweakable: boolean }): ReactNode {
  const playing = useView((s) => s.playing);
  const readOnly = useDocument((s) => s.readOnly);
  const tweaksOpen = useView((s) => s.panel === 'tweaks' && s.panelOpen && s.selection.kind === 'objects' && s.selection.boards.length === 1 && s.selection.boards[0] === path && s.selection.notes.length === 0);
  const editable = !readOnly;
  const play = boardPlay(path, entry, playing, editable);
  const beforeTweaks = problem ? 1 : 0;
  const beforeExpand = beforeTweaks + (tweakable ? 1 : 0);
  const beforeDownload = beforeExpand + 1;

  // Play and Edit / Stop are different buttons: when one takes the other's place, keyboard focus moves to it.
  const box = useRef<HTMLDivElement>(null);
  const focusedPlay = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const was = focusedPlay.current;
    if (!was || was.isConnected) return;
    focusedPlay.current = null;
    if (document.activeElement === document.body) box.current?.querySelector<HTMLElement>('[data-board-action="play"]')?.focus({ preventScroll: true });
  }, [play]);

  const toggleTweaks = (): void => {
    const view = useView.getState();
    if (tweaksOpen) {
      view.setPanel('properties', true);
      return;
    }
    view.select({ kind: 'objects', boards: [path], notes: [] });
    view.workIn(path);
    view.setPanel('tweaks', true);
  };

  return (
    <div
      ref={box}
      data-board-actions=""
      className="ml-auto flex shrink-0 items-center gap-1.5"
      onPointerDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onFocusCapture={(event) => {
        focusedPlay.current = (event.target as Element).closest('[data-board-action="play"], [role="menu"]') ? event.target : null;
      }}
      onBlurCapture={() => {
        focusedPlay.current = null;
      }}
    >
      {problem ? (
        <span className={cn('flex', play !== null && HIDE_PROBLEM)}>
          <ErrorMark problem={problem} />
        </span>
      ) : null}
      {tweakable ? (
        <Tip label={readOnly ? VIEW_ONLY_REASON : tweaksOpen ? uiText('Hide this artboard\u2019s tweaks') : uiText('Show this artboard\u2019s tweaks')}>
          <span className={cn('flex', play !== null ? HIDE_TWEAKS : NARROW[beforeTweaks])}>
            <button type="button" data-board-action="tweaks" aria-label={uiFormat`Tweaks for artboard ${title}`} aria-pressed={tweaksOpen} disabled={readOnly} onClick={toggleTweaks} className={cn(ICON_BUTTON, 'disabled:opacity-40')}>
              <SlidersHorizontal className="size-3" />
            </button>
          </span>
        </Tip>
      ) : null}
      {play !== null ? (
        <Tip label={uiText("Play full screen")}>
          <button type="button" data-board-action="expand" aria-label={uiFormat`Play ${title} full screen`} onClick={(event) => openBoardAlone(path, event.detail === 0)} className={cn(ICON_BUTTON, HIDE_TWEAKS)}>
            <Fullscreen className="size-3" />
          </button>
        </Tip>
      ) : (
        <Tip label={uiText("Open full window")}>
          <button type="button" data-board-action="expand" aria-label={uiFormat`Open artboard ${title} full window`} onClick={(event) => openBoardAlone(path, event.detail === 0)} className={cn(ICON_BUTTON, NARROW[beforeExpand])}>
            <Maximize2 className="size-3" />
          </button>
        </Tip>
      )}
      <span className={cn('flex', play !== null ? HIDE_DOWNLOAD : NARROW[beforeDownload])}>
        <ExportMenu path={path} entry={entry} title={title} />
      </span>
      {play !== null ? (
        <Tip label={uiText("Reset prototype")}>
          <button type="button" data-board-action="reset" aria-label={uiFormat`Reset prototype ${title}`} onClick={() => boardApi(path)?.restart()} className={cn(ICON_BUTTON, HIDE_RESET)}>
            <RotateCcw className="size-3" />
          </button>
        </Tip>
      ) : null}
      {play === 'play' ? (
        <Tip label={uiText("Play on canvas")}>
          <button type="button" data-board-action="play" aria-label={uiFormat`Play ${title} on canvas`} onClick={() => useView.getState().play(path)} className={cn(ICON_BUTTON, HIDE_PLAY)}>
            <Play className="size-3" />
          </button>
        </Tip>
      ) : play !== null ? (
        <button
          type="button"
          data-board-action="play"
          aria-label={uiFormat`Stop playing ${title}`}
          onClick={() => stopPlaying(path)}
          className={cn(PLAY_BUTTON, 'bg-current')}
        >
          <span className="text-canvas">{uiText("Stop")}</span>
        </button>
      ) : null}
    </div>
  );
}

/** Export this artboard, its page's artboards, the selected artboards, or the project. Its rows are built while it is open. */
function ExportMenu({ path, entry, title }: { path: string; entry: BoardEntry; title: string }): ReactNode {
  const [open, setOpen] = useState(false);
  if (!useExportAllowed(session().downloads) || !mayExportHere(session().viewer.role, session().downloads)) {
    return (
      <Tip label={uiText("Downloads aren\u2019t available to you for this artifact.")}>
        <span className="flex">
          <button type="button" data-board-action="export" aria-label={uiFormat`Export artboard ${title}`} disabled className={cn(ICON_BUTTON, 'opacity-40')}>
            <Download className="size-3" />
          </button>
        </span>
      </Tip>
    );
  }
  return (
    <ChromeMenu
      align="end"
      className="min-w-[190px]"
      tip={{ label: uiText('Export this artboard') }}
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button type="button" data-board-action="export" aria-label={uiFormat`Export artboard ${title}`} className={ICON_BUTTON}>
          <Download className="size-3" />
        </button>
      }
    >
      {open ? <ExportRows path={path} entry={entry} /> : null}
    </ChromeMenu>
  );
}

function ExportRows({ path, entry }: { path: string; entry: BoardEntry }): ReactNode {
  // The rows follow the page's artboards and the selection while the menu is open.
  const boards = useDocument((s) => s.canvas.boards);
  const selection = useView((s) => s.selection);
  const pages = useDocument((s) => s.canvas.pages);
  const page = pageOfBoard(path);
  const selected = selectedBoardsOf(selection).filter((p) => boards[p] && !boards[p].frameless);
  const items = boardExportItems({ png: pngOptions(entry.w, entry.h), paper: flowPaper(entry)?.paper ?? null, pageArtboards: pageArtboards(page).length, selectedArtboards: selected.length, multiPage: pages.length > 1, otherPages: otherPagesHaveArtboards(useDocument.getState().canvas, page) });
  const run = (item: BoardExportItem): void => {
    // The open menu's button, to give the focus back to after a dialog.
    const opener = (): HTMLElement | null => document.querySelector('[data-board-action="export"][aria-expanded="true"]');
    const job: Record<BoardExportItem['id'], () => Promise<ExportOutcome>> = {
      png1: () => exportPng(path, 1),
      png2: () => exportPng(path, 2),
      pdf: () => exportPdf(path),
      html: () => exportHtmlZip(path),
      allPdf: () => exportAllPdf(page),
      allPng: () => exportAllPng(page),
      pagesPdf: () => exportPagesPdf(opener()),
      pagesPng: () => exportPagesPng(opener()),
      selectedPdf: () => exportSelectedPdf(selected),
      project: () => exportCanvasZip(),
    };
    void job[item.id]().then(reportExport);
  };
  return items.map((item) => (
    <Fragment key={item.id}>
      {item.separatorBefore ? <ChromeMenuSeparator /> : null}
      <ChromeMenuItem description={item.description} title={item.reason} disabled={item.disabled} onSelect={() => run(item)}>
        {item.label}
      </ChromeMenuItem>
    </Fragment>
  ));
}
