/**
 * The controls at the right of an artboard's title (see lib/board-actions.ts):
 * the error mark, Tweaks, Open full window, Export and Play.
 *
 * As the title gets narrow, they hide one by one (still there for a screen
 * reader and the keyboard, and back while one has focus or an open menu);
 * Play keeps its icon longest.
 */

import { Download, Maximize2, Play, SlidersHorizontal } from 'lucide-react';
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { BoardEntry } from '@openartifactsai/design-core';
import { cn, toast } from '@openartifactsai/ui';
import { mayExportHere } from '@openartifactsai/editor-kit';
import { ChromeMenu, ChromeMenuItem, ChromeMenuSeparator, Tip } from '@openartifactsai/editor-kit/react';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { openScreen } from '../services/prototype.ts';
import { session } from '../services/session.ts';
import { exportAllPdf, exportAllPng, exportCanvasZip, exportHtmlZip, exportPdf, exportPng, exportSelectedPdf, pageArtboards, pageOfBoard, pngOptions, type ExportOutcome } from '../services/export.ts';
import { boardExportItems, boardPlay, playsInPrototype, type BoardExportItem } from '../lib/board-actions.ts';
import { selectedBoardsOf } from '../lib/selection.ts';
import { flowPaper } from '../lib/pagination.ts';
import type { BoardProblem } from '../lib/board-errors.ts';
import { ErrorMark } from './BoardErrors.tsx';
import { VIEW_ONLY_REASON } from './PropertiesPanel.tsx';

// Visually hidden at a narrow title, unless the control (or something in it) has focus or an open menu.
const HIDE_PROBLEM = '@max-[12.125rem]/hdr:not-[:focus-visible,[aria-expanded=true],:has(:focus-visible,[aria-expanded=true])]:sr-only';
const HIDE_TWEAKS = '@max-[10.5rem]/hdr:not-[:focus-visible,[aria-expanded=true],:has(:focus-visible,[aria-expanded=true])]:sr-only';
const HIDE_DOWNLOAD = '@max-[8.75rem]/hdr:not-[:focus-visible,[aria-expanded=true],:has(:focus-visible,[aria-expanded=true])]:sr-only';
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
  if (outcome.state === 'busy') toast.add({ title: 'Still exporting…' });
  else if (outcome.state === 'failed') toast.add({ title: 'Couldn’t export', description: outcome.reason });
}

/** Opens the artboard full window, or a prototype screen in Prototype view. */
export function expandOrPlay(path: string): void {
  const { canvas, readOnly } = useDocument.getState();
  const entry = canvas.boards[path];
  if (!entry) return;
  if (playsInPrototype(entry, !readOnly)) openScreen(path);
  else useView.getState().focus(path);
}

export function BoardActions({ path, entry, title, problem, tweakable }: { path: string; entry: BoardEntry; title: string; problem: BoardProblem | null; tweakable: boolean }): ReactNode {
  const playing = useView((s) => s.playing);
  const readOnly = useDocument((s) => s.readOnly);
  const tweaksOpen = useView((s) => s.panel === 'tweaks' && s.panelOpen && s.selection.kind === 'objects' && s.selection.boards.length === 1 && s.selection.boards[0] === path && s.selection.notes.length === 0);
  const editable = !readOnly;
  const play = boardPlay(path, entry, playing, editable);
  const expand = play === null;
  const beforeTweaks = problem ? 1 : 0;
  const beforeExpand = beforeTweaks + (tweakable ? 1 : 0);
  const beforeDownload = beforeExpand + (expand ? 1 : 0);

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
        <Tip label={readOnly ? VIEW_ONLY_REASON : tweaksOpen ? 'Hide this artboard’s tweaks' : 'Show this artboard’s tweaks'}>
          <span className={cn('flex', play !== null ? HIDE_TWEAKS : NARROW[beforeTweaks])}>
            <button type="button" data-board-action="tweaks" aria-label={`Tweaks for artboard ${title}`} aria-pressed={tweaksOpen} disabled={readOnly} onClick={toggleTweaks} className={cn(ICON_BUTTON, 'disabled:opacity-40')}>
              <SlidersHorizontal className="size-3" />
            </button>
          </span>
        </Tip>
      ) : null}
      {expand ? (
        <Tip label="Open full window">
          <button type="button" data-board-action="expand" aria-label={`Open artboard ${title} full window`} onClick={() => expandOrPlay(path)} className={cn(ICON_BUTTON, NARROW[beforeExpand])}>
            <Maximize2 className="size-3" />
          </button>
        </Tip>
      ) : null}
      <span className={cn('flex', play !== null ? HIDE_DOWNLOAD : NARROW[beforeDownload])}>
        <ExportMenu path={path} entry={entry} title={title} />
      </span>
      {play === 'play' ? (
        <ChromeMenu
          align="end"
          className="min-w-[160px]"
          trigger={
            <button type="button" data-board-action="play" aria-label={`Play prototype ${title}`} className={cn(PLAY_BUTTON, 'gap-0.5 pl-[3px] hover:bg-hover', HIDE_PLAY)}>
              <Play className="size-2.5 shrink-0" />
              <span className="@max-[5.25rem]/hdr:hidden">Play</span>
            </button>
          }
        >
          <ChromeMenuItem onSelect={() => useView.getState().play(path)}>Play on canvas</ChromeMenuItem>
          <ChromeMenuItem onSelect={() => expandOrPlay(path)}>Play full screen</ChromeMenuItem>
        </ChromeMenu>
      ) : play !== null ? (
        <button
          type="button"
          data-board-action="play"
          aria-label={play === 'edit' ? `Edit ${title}` : `Stop playing ${title}`}
          onClick={() => {
            // Edit and Stop both stop it and select it: a viewer inspects what an editor edits.
            const view = useView.getState();
            view.play(null);
            view.select({ kind: 'objects', boards: [path], notes: [] });
          }}
          className={cn(PLAY_BUTTON, 'bg-current')}
        >
          <span className="text-canvas">{play === 'edit' ? 'Edit' : 'Stop'}</span>
        </button>
      ) : null}
    </div>
  );
}

/** Export this artboard, its page's artboards, the selected artboards, or the project. Its rows are built while it is open. */
function ExportMenu({ path, entry, title }: { path: string; entry: BoardEntry; title: string }): ReactNode {
  const [open, setOpen] = useState(false);
  if (!mayExportHere(session().viewer.role, session().downloads)) {
    return (
      <Tip label="Downloads aren’t available to you">
        <span className="flex">
          <button type="button" data-board-action="export" aria-label={`Export artboard ${title}`} disabled className={cn(ICON_BUTTON, 'opacity-40')}>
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
      tip={{ label: 'Export this artboard' }}
      open={open}
      onOpenChange={setOpen}
      trigger={
        <button type="button" data-board-action="export" aria-label={`Export artboard ${title}`} className={ICON_BUTTON}>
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
  const page = pageOfBoard(path);
  const selected = selectedBoardsOf(selection).filter((p) => boards[p] && !boards[p].frameless);
  const items = boardExportItems({ png: pngOptions(entry.w, entry.h), paper: flowPaper(entry)?.paper ?? null, pageArtboards: pageArtboards(page).length, selectedArtboards: selected.length });
  const run = (item: BoardExportItem): void => {
    const job: Record<BoardExportItem['id'], () => Promise<ExportOutcome>> = {
      png1: () => exportPng(path, 1),
      png2: () => exportPng(path, 2),
      pdf: () => exportPdf(path),
      html: () => exportHtmlZip(path),
      allPdf: () => exportAllPdf(page),
      allPng: () => exportAllPng(page),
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
