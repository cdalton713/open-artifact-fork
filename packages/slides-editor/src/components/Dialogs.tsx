/**
 * The editor's dialogs: the new-slide layout picker, insert or change a
 * video link, insert a table, the keyboard
 * shortcuts, the PDF and web page download options (which warn when the
 * file will miss slides), "download anyway?" while the agent is still
 * writing the deck, the notes of the last download (what it could not
 * carry over), and "Regenerate picture" (a generated picture made again from
 * its prompt).
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { LAYOUT_IDS, LAYOUT_NAMES, LIMITS, makeLayout, parseVideoUrl, VIDEO_PROVIDER_LABELS, type LayoutId, type Slide, type VideoProvider } from '@openartifactsai/slides-core';
import { ArtifactDialog } from './ArtifactDialog.tsx';
import { LayoutDialog } from './LayoutDialog.tsx';
import { Button, Dialog, NumberInput, Segmented, SwitchInput, cn, isComposingKey } from '@openartifactsai/ui';
import { useDeck } from '../state/deck.ts';
import { useOrder } from '../state/outline.ts';
import { useSelectedNodes } from '../state/selection.ts';
import { useUi } from '../state/ui.ts';
import { useView } from '../state/view.ts';
import { insertVideoLink } from '../services/assets.ts';
import { addSlide, insertTable } from '../services/commands.ts';
import { addArtifactSlide, artifactSource, canEmbedArtifacts } from '../services/linked-artifacts.ts';
import { slideFromLayout } from '../services/new-slide.ts';
import { ownLayouts, readLayoutFiles, useLayoutFiles } from '../services/own-layouts.ts';
import { useAgent } from '../services/agent.ts';
import { plannedIds, useCreation, writingShortfall } from '../services/creation.ts';
import { ALL_SLIDES_ARRIVED, partialDownloadWords } from '../lib/arrival-words.ts';
import { rangeWords, settledRange, takesFocus, typedRange, type RangeText, type TypedRange } from '../lib/download-range.ts';
import { stageDestination } from '../lib/focus-landing.ts';
import { dropHeldEnter } from '../lib/held-enter.ts';
import { heldSlideNumbers, type HtmlQuality, type PdfQuality, type SlideRange } from '../services/exports.ts';
import { clearedLine, exportWarning, warningSpeech, type WarningPart } from '../services/export/warning.ts';
import { answerPartialExport, startExport, useExportUi } from '../services/shell.ts';
import { SlideThumb } from './SlideThumb.tsx';
import { activeEditor } from './TextEditor.tsx';
import { refocusEditor } from './TextStyleControl.tsx';
import { announce, isApplePlatform } from '@openartifactsai/editor-kit';
import { ArtifactPicker, ArtifactTypeIcon, ShortcutsSheet } from '@openartifactsai/editor-kit/react';
import { keyText, shortcutGroups } from '../lib/shortcut-list.ts';
import { useSingleKeys } from '../state/single-keys.ts';
import { useComments } from '../services/comments.ts';
import { agentNameNow, regenerate, useRegenerate } from '../services/regenerate.ts';

/** All the way to the front or back: ⌥⌘ on the Mac; Ctrl+Alt is AltGr elsewhere, so Ctrl+Shift there. */

/** The dialogs, mounted once by the app. */
export function Dialogs(): ReactNode {
  const dialog = useUi((s) => s.dialog);
  const close = (): void => useUi.getState().close();
  // Read with the deck, so that the picker opens with them.
  const hasLayouts = useDeck((s) => s.status === 'ready' && !s.readOnly && Boolean(s.index.layouts?.length));
  useEffect(() => {
    if (hasLayouts) void readLayoutFiles();
  }, [hasLayouts]);
  return (
    <>
      {dialog === 'newSlide' ? <NewSlideDialog onClose={close} /> : null}
      {dialog === 'videoLink' ? <VideoLinkDialog onClose={close} /> : null}
      {dialog === 'artifact' ? <ArtifactDialog onClose={close} /> : null}
      {dialog === 'table' ? <TableDialog onClose={close} /> : null}
      {dialog === 'layoutCheck' ? <LayoutDialog onClose={close} /> : null}
      {dialog === 'regenerate' ? <RegenerateDialog onClose={close} /> : null}
      <ShortcutsDialog open={dialog === 'shortcuts'} onClose={close} />
      <PdfDialog />
      <HtmlDialog />
      <PartialExportDialog />
      <ExportNotesDialog />
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* New slide                                                                   */
/* -------------------------------------------------------------------------- */

/** A layout's preview slide (built once per layout), as a first slide has it. */
export function LayoutPreview({ layout }: { layout: LayoutId }): ReactNode {
  const slide = useMemo(() => makeLayout(layout, `preview-${layout}`, uiText), [layout]);
  return <SlideThumb slide={slide} />;
}

/** The slide `layout` makes after the current one. */
function NewSlidePreview({ layout }: { layout: LayoutId }): ReactNode {
  const after = useView((s) => s.current);
  const slides = useDeck((s) => s.slides);
  const slide = useMemo(() => slideFromLayout(layout, `preview-${layout}`, after), [layout, after, slides]);
  return <SlideThumb slide={slide} />;
}

/**
 * "New slide": pick a layout; the slide goes after the current one (first,
 * in a deck without slides). A deck with layouts of its own offers those and
 * no others. The focused layout, the first on opening, shows its ring whether
 * the picker opened by click or key: Enter picks it. The last choice, Artifact,
 * picks one in the same dialog for a slide of its own.
 */
function NewSlideDialog({ onClose }: { onClose: () => void }): ReactNode {
  const [page, setPage] = useState<'layouts' | 'artifact' | 'back'>('layouts');
  const [source] = useState(artifactSource);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (page === 'artifact') search.current?.focus();
  }, [page]);
  const files = useLayoutFiles((s) => s.files);
  useEffect(() => {
    void readLayoutFiles();
  }, []);
  const own = useMemo(() => ownLayouts(files), [files]);
  if (page === 'artifact') {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()} title={uiText('New slide')} className="w-[min(34rem,calc(100vw-2rem))]" finalFocus={stageDestination}>
        <ArtifactPicker
          source={source}
          inputRef={search}
          back={{ label: uiText('Back to layouts'), go: () => setPage('back') }}
          onPick={({ href, type }) => {
            onClose();
            addArtifactSlide(href, type);
          }}
        />
      </Dialog>
    );
  }
  const choices: { key: string; name: string; layout: LayoutId | Slide; preview: ReactNode }[] = own.length
    ? own.map(({ name, slide }) => ({ key: `own:${slide.id}`, name, layout: slide, preview: <SlideThumb slide={slide} /> }))
    : LAYOUT_IDS.map((layout) => ({ key: layout, name: uiText(LAYOUT_NAMES[layout]), layout, preview: <NewSlidePreview layout={layout} /> }));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title={uiText('New slide')} className="w-[min(34rem,calc(100vw-2rem))]">
      <div role="listbox" aria-label={uiText('Layouts')} className="mt-3 grid max-h-[60vh] grid-cols-2 gap-3 overflow-y-auto p-1">
        {choices.map(({ key, name, layout, preview }, i) => (
          <button
            key={key}
            type="button"
            role="option"
            aria-label={name}
            aria-selected={false}
            autoFocus={i === 0 && page === 'layouts'}
            className="group flex min-w-0 flex-col gap-1.5 rounded-[8px] p-1 text-left outline-none hover:bg-hover focus:ring-2 focus:ring-accent"
            onClick={() => {
              onClose();
              addSlide(layout);
            }}
          >
            <span className="block overflow-hidden rounded-[4px] ring-1 ring-line group-hover:ring-line-strong">{preview}</span>
            <span className="truncate px-0.5 text-[13px] text-fg-muted group-hover:text-fg group-focus:text-fg">{name}</span>
          </button>
        ))}
        {canEmbedArtifacts() ? (
          <button
            type="button"
            role="option"
            aria-selected={false}
            autoFocus={page === 'back'}
            className="group flex flex-col gap-1.5 rounded-[8px] p-1 text-left outline-none hover:bg-hover focus:ring-2 focus:ring-accent"
            onClick={() => setPage('artifact')}
          >
            <span className="flex aspect-video w-full items-center justify-center gap-4 rounded-[4px] text-fg-muted ring-1 ring-line group-hover:ring-line-strong">
              {['data', 'design', 'docs'].map((type) => <ArtifactTypeIcon key={type} type={type} className="size-7" />)}
            </span>
            <span className="px-0.5 text-[13px] text-fg-muted group-hover:text-fg group-focus:text-fg">{uiText('Artifact')}</span>
          </button>
        ) : null}
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Video link                                                                  */
/* -------------------------------------------------------------------------- */

function VideoLinkDialog({ onClose }: { onClose: () => void }): ReactNode {
  const { paths, nodes } = useSelectedNodes();
  const target = nodes.length === 1 && nodes[0]!.kind === 'image' ? paths[0] : undefined;
  const existing = target && nodes[0]!.kind === 'image' ? nodes[0]!.video?.link : undefined;
  const [text, setText] = useState('');
  const link = text.trim() ? parseVideoUrl(text.trim()) : null;
  const providers = (Object.keys(VIDEO_PROVIDER_LABELS) as VideoProvider[]).map((p) => VIDEO_PROVIDER_LABELS[p]).join(', ');
  const apply = (): void => {
    if (!link) return;
    if (insertVideoLink(text, target)) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      onKeyCapture={dropHeldEnter}
      title={existing ? uiText('Change video link') : uiText('Insert video link')}
      description={uiFormat`Paste a link from ${providers}. The video plays on the slide while presenting.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {uiText('Cancel')}
          </Button>
          <Button variant="primary" disabled={!link} onClick={apply}>
            {existing ? uiText('Change') : uiText('Insert')}
          </Button>
        </>
      }
    >
      <input
        autoFocus
        type="url"
        value={text}
        aria-label={uiText('Video link')}
        placeholder="https://"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !isComposingKey(event.nativeEvent)) apply();
        }}
        className={cn('h-8 w-full rounded-control border bg-canvas px-2 text-[13px] text-fg outline-none focus:border-accent', !text.trim() || link ? 'border-line' : 'border-danger')}
      />
      <p className="mt-2 min-h-4 text-xs text-fg-muted">
        {!text.trim() ? '' : !link ? uiText("This link isn't a video this deck can play.")
          : link.start ? uiFormat`${VIDEO_PROVIDER_LABELS[link.provider]} video, from ${link.start}s`
          : uiFormat`${VIDEO_PROVIDER_LABELS[link.provider]} video`}
      </p>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Regenerate picture                                                          */
/* -------------------------------------------------------------------------- */

/**
 * "Regenerate picture": the prompt the picture was made with, to edit or keep, then made again: with the person's
 * source when a source made it (the dialog naming the one that makes it this time, which may not be the one that made
 * it), else sent to the agent, whose own tool made it.
 */
function RegenerateDialog({ onClose }: { onClose: () => void }): ReactNode {
  const target = useRegenerate((s) => s.target);
  const busy = useRegenerate((s) => s.busy);
  const [prompt, setPrompt] = useState(() => target?.offer.provenance.request.prompt ?? '');
  if (!target) return null;
  const { offer, path } = target;
  const toAgent = offer.route === 'agent';
  const agent = agentNameNow();
  const go = async (): Promise<void> => {
    if (busy || !prompt.trim()) return;
    useRegenerate.setState({ busy: true });
    const done = await regenerate(path, offer, prompt);
    useRegenerate.setState({ busy: false });
    if (done) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={uiText('Regenerate image')}
      description={toAgent
        ? uiFormat`${agent} makes it again with the tool that made it (${offer.provenance.source}).`
        : offer.now && !offer.now.same
          ? uiFormat`Made with ${offer.provenance.source}; your image source is now ${offer.now.label}, which makes the new picture in this one’s place.`
          : uiFormat`${offer.now?.label ?? offer.provenance.source} makes it again, and the new picture takes this one’s place.`}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {uiText('Cancel')}
          </Button>
          <Button variant="primary" data-regenerate-go={offer.route} disabled={busy || !prompt.trim()} onClick={() => void go()}>
            {busy ? uiText('Making the picture…') : toAgent ? uiFormat`Send to ${agent}` : uiText('Regenerate')}
          </Button>
        </>
      }
    >
      <textarea
        autoFocus
        data-regenerate-prompt=""
        value={prompt}
        disabled={busy}
        rows={4}
        maxLength={8000}
        aria-label={uiText('Prompt')}
        onChange={(event) => setPrompt(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !isComposingKey(event.nativeEvent)) {
            event.preventDefault();
            void go();
          }
        }}
        className="w-full resize-none rounded-control border border-line bg-canvas px-2 py-1.5 text-[13px] text-fg outline-none focus:border-accent"
      />
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Table                                                                       */
/* -------------------------------------------------------------------------- */

/** Size of the hover picker. */
const PICKER = 8;

function TableDialog({ onClose }: { onClose: () => void }): ReactNode {
  const [rows, setRows] = useState(3);
  const [cols, setCols] = useState(3);
  const [hover, setHover] = useState<[number, number] | null>(null);
  const inserted = useRef(false);
  const insert = (r: number, c: number): void => {
    inserted.current = true;
    insertTable(r, c);
    onClose();
  };
  const [shownR, shownC] = hover ?? [rows, cols];
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      onKeyCapture={dropHeldEnter}
      title={uiText('Insert table')}
      finalFocus={() => !inserted.current || (activeEditor() ?? stageDestination())}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {uiText('Cancel')}
          </Button>
          <Button variant="primary" onClick={() => insert(rows, cols)}>
            {uiText('Insert')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col items-center gap-3">
        <div role="grid" aria-label={uiText('Table size')} className="grid gap-1" style={{ gridTemplateColumns: `repeat(${PICKER}, 1.25rem)` }} onPointerLeave={() => setHover(null)}>
          {Array.from({ length: PICKER * PICKER }, (_, i) => {
            const r = Math.floor(i / PICKER) + 1;
            const c = (i % PICKER) + 1;
            const on = r <= shownR && c <= shownC;
            return (
              <button
                key={i}
                type="button"
                aria-label={`${r} × ${c}`}
                className={cn('size-5 rounded-[3px] border', on ? 'border-accent bg-accent-soft' : 'border-line bg-canvas')}
                onPointerEnter={() => setHover([r, c])}
                onClick={() => insert(r, c)}
              />
            );
          })}
        </div>
        <div className="text-xs tabular-nums text-fg-muted">
          {shownR} × {shownC}
        </div>
        <div className="flex items-center gap-2">
          <NumberInput label={uiText('Rows')} value={rows} min={1} max={LIMITS.tableRows} step={1} onCommit={(v) => v !== null && setRows(Math.round(v))} className="w-24" />
          <span className="text-fg-subtle">×</span>
          <NumberInput label={uiText('Columns')} value={cols} min={1} max={LIMITS.tableColumns} step={1} onCommit={(v) => v !== null && setCols(Math.round(v))} className="w-24" />
        </div>
      </div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Shortcuts                                                                   */
/* -------------------------------------------------------------------------- */

const SINGLE_KEY_SHORTCUTS = uiText('Single-key shortcuts');

/** Back to the link field the shortcuts were opened from, or to the words being typed. */
function backToTyping(): HTMLElement | boolean {
  const field = document.querySelector<HTMLElement>('[data-open-artifacts-link-field]');
  if (field) return field;
  refocusEditor();
  return false;
}

function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }): ReactNode {
  const readOnly = useDeck((s) => s.readOnly);
  const comments = useComments((s) => s.available);
  const typing = useView((s) => s.textEdit !== null);
  const singleKeys = useSingleKeys((s) => s.on);
  const setSingleKeys = useSingleKeys((s) => s.set);
  const apple = isApplePlatform();
  const groups = shortcutGroups({ readOnly, comments, singleKeys, apple }).map((group) => ({
    title: group.name,
    rows: group.rows.map((row) => ({ label: row.label, keys: row.keys.map((key) => keyText(key, apple)) })),
  }));
  return (
    <ShortcutsSheet
      title={uiText('Keyboard shortcuts')}
      open={open}
      onOpenChange={(next) => !next && onClose()}
      {...(typing ? { finalFocus: backToTyping } : {})}
      groups={groups}
      footer={
        <label className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-3 text-[13px]" data-single-keys-switch="">
          <span>{SINGLE_KEY_SHORTCUTS}</span>
          <SwitchInput checked={singleKeys} onChange={setSingleKeys} aria-label={SINGLE_KEY_SHORTCUTS} />
        </label>
      }
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Downloads                                                                   */
/* -------------------------------------------------------------------------- */

/** What a download dialog shows and reads out about slides the file will miss. */
interface DownloadWarning {
  parts: WarningPart[];
  /** The line under the description: the warning, or what cleared it. */
  line: string | null;
  cleared: boolean;
  /** The last thing read out; `serial` makes the same words read again. */
  speech: { text: string; serial: number };
}

/**
 * The warning of a download dialog while it is `open`, kept up to date as
 * the agent writes and slides are fixed. What changes after the dialog
 * opened is read out from the dialog itself (a modal dialog hides the
 * page's own live region); what it opens with is its description.
 */
function useDownloadWarning(open: boolean, range?: SlideRange): DownloadWarning {
  // Closed, the dialog does not follow the deck.
  const slides = useDeck((s) => (open ? s.slides : null));
  const order = useDeck((s) => (open ? s.index.order : null));
  const status = useDeck((s) => (open ? s.status : null));
  const busy = useAgent((s) => open && s.status.busy);
  const writing = useCreation((s) => open && s.writing);
  const parts = useMemo(
    () => (open ? exportWarning({ range, writing: writingShortfall(), held: status === 'ready' ? heldSlideNumbers(useDeck.getState()) : [] }) : []),
    [open, slides, order, status, busy, writing, range],
  );
  const key = parts.map((part) => `${part.kind}:${part.say}:${part.line}`).join('\n');
  const seen = useRef<WarningPart[] | null>(null);
  const selection = range ? `${range.from}-${range.to}` : '';
  const previousRange = useRef(selection);
  const [cleared, setCleared] = useState<string | null>(null);
  const [speech, setSpeech] = useState({ text: '', serial: 0 });
  useEffect(() => {
    if (!open) {
      seen.current = null;
      setCleared(null);
      setSpeech((last) => (last.text ? { text: '', serial: last.serial } : last));
      return;
    }
    const before = seen.current;
    seen.current = parts;
    const changedRange = selection !== previousRange.current;
    previousRange.current = selection;
    if (changedRange) {
      // An excluded page did not get repaired. The range control announces the new selection.
      setCleared(null);
      setSpeech(last => last.text ? { ...last, text: '' } : last);
      return;
    }
    if (before === null) return;
    const text = warningSpeech(before, parts);
    if (text) setSpeech((last) => ({ text, serial: last.serial + 1 }));
    if (parts.length) setCleared(null);
    else {
      const line = clearedLine(before);
      if (line) setCleared(line);
    }
    // `key` stands for `parts`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, key, selection]);
  const line = parts.length ? parts.map((part) => part.line).join(' ') : cleared;
  return { parts, line, cleared: parts.length === 0 && cleared !== null, speech };
}

/** A download dialog's description with its warning line. */
function WarnedDescription({ text, warning }: { text: string; warning: DownloadWarning }): ReactNode {
  return (
    <>
      {text}
      {warning.line ? (
        <span data-testid="slides-download-warning" className={cn('mt-2 block', warning.cleared ? 'text-fg-muted' : 'text-warning')}>
          {warning.line}
        </span>
      ) : null}
    </>
  );
}

/** Reads a download dialog's warning changes out. */
function WarningStatus({ warning }: { warning: DownloadWarning }): ReactNode {
  return (
    <span className="sr-only" role="status" aria-live="polite" data-testid="slides-download-warning-status">
      {warning.speech.text ? <span key={warning.speech.serial}>{warning.speech.text}</span> : null}
    </span>
  );
}

/** Whether downloading past the warning answers "download anyway?": the dialog showed the deck is still being written. */
const warnedOfWriting = (warning: DownloadWarning): boolean => warning.parts.some((part) => part.kind === 'writing');

function useNotesAvailable(open: boolean, range?: SlideRange): boolean {
  const slides = useDeck((s) => s.slides);
  const order = useOrder();
  return useMemo(() => {
    if (!open) return false;
    return order.some((id, idx) => {
      const n = idx + 1;
      if (range && (n < range.from || n > range.to)) return false;
      const item = slides[id];
      return !!item && !item.held && !item.slide.hidden && !!item.slide.notes.trim();
    });
  }, [open, range, slides, order]);
}

/** The part of the deck a download dialog takes, as typed and as understood. */
interface DownloadRange {
  /** Slides in the deck. */
  count: number;
  enabled: boolean;
  setEnabled(on: boolean): void;
  text: RangeText;
  type(end: keyof RangeText, typed: string): void;
  /** The person is done with a field: what it holds is put right, or said to be wrong. */
  leave(end: keyof RangeText): void;
  /** The slides to download; undefined for the whole deck. */
  range: SlideRange | undefined;
  /** What is wrong with the fields the person is done with. */
  problem: TypedRange['problem'];
  wrong: TypedRange['wrong'];
  error: string | null;
  /** How often Download was pressed with a range that cannot be used. */
  refused: number;
  /** The last thing said about a range put right; `serial` makes the same words read again. */
  said: { text: string; serial: number };
  /** Download was pressed: whether the range can be used. */
  confirm(): boolean;
}

const RANGE_RIGHT: TypedRange = { problem: null, wrong: { from: false, to: false } };
const LEFT = { from: true, to: true };
/** Closing the dialog also leaves its field: what is said waits this long for that. */
const SAID_AFTER_MS = 200;

function useDownloadRange(open: boolean): DownloadRange {
  const slides = useDeck((s) => s.slides);
  const order = useOrder();
  const count = order.length;
  const whole = (): RangeText => ({ from: '1', to: String(Math.max(1, count)) });
  const [enabled, setEnabled] = useState(false);
  const [text, setText] = useState(whole);
  const [changed, setChanged] = useState<keyof RangeText>('to');
  const [left, setLeft] = useState(LEFT);
  const [refused, setRefused] = useState(0);
  const [said, setSaid] = useState({ text: '', serial: 0 });
  const unsaid = useRef<{ text: string; timer: number } | null>(null);
  const forget = (): void => {
    if (unsaid.current) clearTimeout(unsaid.current.timer);
    unsaid.current = null;
  };
  useEffect(() => {
    if (!open) return;
    setEnabled(false);
    setText(whole());
    setLeft(LEFT);
    return () => {
      forget();
      setSaid((last) => ({ ...last, text: '' }));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  // Slides that come or go while the dialog is open: a range nobody asked for stays the whole deck.
  useEffect(() => {
    setText((last) => (enabled ? settledRange(last, changed, count) : whole()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);

  const active = open && enabled && count > 1;
  const settled = settledRange(text, changed, count);
  const typed = useMemo((): TypedRange => {
    if (!active) return RANGE_RIGHT;
    const check = typedRange(settled.from, settled.to, count, (slide) => {
      const item = slides[order[slide - 1]!];
      return Boolean(item && !item.held && !item.slide.hidden);
    });
    return check.range?.from === 1 && check.range.to === count ? RANGE_RIGHT : check;
  }, [active, settled.from, settled.to, count, slides, order]);

  const wrong = { from: typed.wrong.from && left.from, to: typed.wrong.to && left.to };
  const problem = typed.problem === 'skipped' ? (left.from && left.to ? 'skipped' : null) : wrong.from || wrong.to ? typed.problem : null;
  const error = problem === 'misread' ? uiFormat`Enter a whole number from 1 to ${count}.`
    : problem === 'skipped' ? uiText('Every slide in this range is skipped. Change the range to download.')
    : null;

  /** Writes the range put right into the fields; the words for it when it is not the one typed. */
  const settle = (): string | null => {
    setText(settled);
    const ends = { from: Number(settled.from), to: Number(settled.to) };
    const same = ends.from === Number(text.from) && ends.to === Number(text.to);
    return same || typed.problem === 'misread' ? null : rangeWords(ends);
  };
  return {
    count, enabled, text, wrong, problem, error, refused, said,
    range: typed.range,
    setEnabled(on) {
      setEnabled(on);
      setLeft(LEFT);
      if (!on) forget();
    },
    type(end, value) {
      setText((last) => ({ ...last, [end]: value }));
      setChanged(end);
      setLeft((last) => ({ ...last, [end]: false }));
    },
    leave(end) {
      if (!active) return;
      setLeft((last) => ({ ...last, [end]: true }));
      const words = settle();
      if (words === null) return;
      forget();
      const timer = window.setTimeout(() => {
        unsaid.current = null;
        setSaid((last) => ({ text: words, serial: last.serial + 1 }));
      }, SAID_AFTER_MS);
      unsaid.current = { text: words, timer };
    },
    confirm() {
      if (!active) return true;
      const words = settle() ?? unsaid.current?.text;
      if (typed.problem) {
        setLeft(LEFT);
        setRefused((times) => times + 1);
        return false;
      }
      forget();
      if (words) announce(words);
      return true;
    },
  };
}

const TOUCH_SCREEN = '(hover: none) and (pointer: coarse)';

/** Sends the focus to the field to put right when the range of a download cannot be used, or gives the message to read out. */
function useRangeProblem({ problem, error, refused }: DownloadRange, submit: RefObject<HTMLButtonElement | null>): { group: RefObject<HTMLDivElement | null>; spoken: string } {
  const group = useRef<HTMLDivElement>(null);
  const message = useRef(error);
  const [spoken, setSpoken] = useState('');
  useEffect(() => {
    message.current = error;
  }, [error]);
  // Once for each problem and each press of Download: not again when only the number of slides in the message changes.
  useEffect(() => {
    setSpoken('');
    if (!problem) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      const field = group.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]');
      // Reading the field reads its message too.
      if (field && field === active) return;
      const blank = active === null || active === document.body || active === group.current?.closest('[role="dialog"]');
      const on = blank ? 'nothing' : active === submit.current ? 'download' : 'other';
      if (field && takesFocus({ here: document.hasFocus(), touch: matchMedia(TOUCH_SCREEN).matches, on })) field.focus();
      else setSpoken(message.current ?? '');
    });
    return () => cancelAnimationFrame(frame);
  }, [problem, refused, submit]);
  return { group, spoken };
}

const RANGE_FIELD = 'h-7 w-14 rounded border border-line bg-surface px-2 text-center tabular-nums text-fg outline-none focus:border-accent aria-invalid:border-danger';

function DownloadRangeChoice({ choice, submit }: { choice: DownloadRange; submit: RefObject<HTMLButtonElement | null> }): ReactNode {
  const { count, enabled, text, wrong, error, said } = choice;
  const { group, spoken } = useRangeProblem(choice, submit);
  const errorId = useId();
  if (count <= 1) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex items-center gap-2 text-[13px]">
        <SwitchInput checked={enabled} onChange={choice.setEnabled} aria-label={uiText('Only some slides')} />
        {uiText('Only some slides')}
      </label>
      {enabled ? (
        <div
          ref={group}
          role="group"
          aria-label={uiFormat`Range of slides, 1 to ${count}`}
          className="flex flex-wrap items-center gap-2 pl-1 text-xs"
        >
          <label className="flex items-center gap-1.5">
            <span className="text-fg-muted">{uiText('From')}</span>
            <input
              type="text"
              inputMode="numeric"
              value={text.from}
              aria-invalid={wrong.from || undefined}
              aria-describedby={wrong.from ? errorId : undefined}
              onChange={(e) => choice.type('from', e.target.value)}
              onBlur={() => choice.leave('from')}
              className={RANGE_FIELD}
            />
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-fg-muted">{uiText('To')}</span>
            <input
              type="text"
              inputMode="numeric"
              value={text.to}
              aria-invalid={wrong.to || undefined}
              aria-describedby={wrong.to ? errorId : undefined}
              onChange={(e) => choice.type('to', e.target.value)}
              onBlur={() => choice.leave('to')}
              className={RANGE_FIELD}
            />
          </label>
          <span className="text-fg-muted">{uiFormat`of ${count}`}</span>
        </div>
      ) : null}
      {error ? (
        <p id={errorId} className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      <span className="sr-only" role="alert">
        {spoken}
      </span>
      <span className="sr-only" role="status" aria-live="polite">
        {said.text ? <span key={said.serial}>{said.text}</span> : null}
      </span>
    </div>
  );
}

function NotesChoice({ checked, set, available }: { checked: boolean; set: (value: boolean) => void; available: boolean }) {
  return (
    <label className="flex items-center gap-2 text-[13px]" title={available ? undefined : uiText('The slides being downloaded have no speaker notes.')}>
      <SwitchInput checked={checked && available} disabled={!available} onChange={set} aria-label={uiText('Include speaker notes')} />
      {uiText('Include speaker notes')}
    </label>
  );
}

/** PDF options: picture quality, slide range and speaker notes. */
function PdfDialog(): ReactNode {
  const pdf = useExportUi((s) => s.pdf);
  const [quality, setQuality] = useState<PdfQuality>('better');
  const [notes, setNotes] = useState(false);
  const slides = useDownloadRange(pdf !== null);
  const available = useNotesAvailable(pdf !== null, slides.range);
  const warning = useDownloadWarning(pdf !== null, slides.range);
  const cancel = useRef<HTMLButtonElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const close = (): void => {
    pdf?.report?.('declined');
    useExportUi.getState().closePdf();
  };
  return (
    <Dialog
      open={pdf !== null}
      onOpenChange={(open) => !open && close()}
      onKeyCapture={dropHeldEnter}
      title={uiText('Download PDF')}
      description={<WarnedDescription text={uiText('Each slide becomes a page with selectable, searchable text and working links.')} warning={warning} />}
      // With a warning, Enter should not download by reflex.
      initialFocus={warning.parts.length ? cancel : undefined}
      footer={
        <>
          <Button ref={cancel} variant="ghost" onClick={close}>
            {uiText('Cancel')}
          </Button>
          <Button
            ref={submit}
            variant="primary"
            aria-disabled={slides.problem !== null}
            className="aria-disabled:opacity-45"
            onClick={() => {
              if (!pdf || !slides.confirm()) return;
              const { report } = pdf;
              useExportUi.getState().closePdf();
              void startExport({ format: 'pdf', quality, notes: available && notes, ...(slides.range ? { range: slides.range } : {}) }, report, warnedOfWriting(warning));
            }}
          >
            {warning.parts.length ? uiText('Download anyway') : uiText('Download')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <WarningStatus warning={warning} />
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-fg-muted">{uiText('Picture quality')}</span>
          <Segmented<PdfQuality>
            value={quality}
            options={[
              { value: 'good', label: uiText('Good') },
              { value: 'better', label: uiText('Better') },
              { value: 'best', label: uiText('Best') },
            ]}
            onChange={setQuality}
          />
          <span className="text-[11px] text-fg-subtle">{uiText('Higher quality makes a larger file.')}</span>
        </div>
        <DownloadRangeChoice choice={slides} submit={submit} />
        <NotesChoice checked={notes} set={setNotes} available={available} />
      </div>
    </Dialog>
  );
}

/** Notes in a web page are readable by anyone with the file, so opt in on each download. */
function HtmlDialog(): ReactNode {
  const html = useExportUi((s) => s.html);
  const [quality, setQuality] = useState<HtmlQuality>('best');
  const [notes, setNotes] = useState(false);
  const slides = useDownloadRange(html !== null);
  useEffect(() => {
    if (!html) setNotes(false);
  }, [html]);
  const available = useNotesAvailable(html !== null, slides.range);
  const warning = useDownloadWarning(html !== null, slides.range);
  const cancel = useRef<HTMLButtonElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const close = (): void => {
    html?.report?.('declined');
    useExportUi.getState().closeHtml();
  };
  return (
    <Dialog
      open={html !== null}
      onOpenChange={(open) => !open && close()}
      onKeyCapture={dropHeldEnter}
      title={uiText('Download web page')}
      description={<WarnedDescription text={uiText('One file that presents the deck in any browser, with builds, transitions and videos.')} warning={warning} />}
      initialFocus={warning.parts.length ? cancel : undefined}
      footer={
        <>
          <Button ref={cancel} variant="ghost" onClick={close}>
            {uiText('Cancel')}
          </Button>
          <Button
            ref={submit}
            variant="primary"
            aria-disabled={slides.problem !== null}
            className="aria-disabled:opacity-45"
            onClick={() => {
              if (!html || !slides.confirm()) return;
              const { report } = html;
              useExportUi.getState().closeHtml();
              void startExport({ format: 'html', quality, notes: available && notes, ...(slides.range ? { range: slides.range } : {}) }, report, warnedOfWriting(warning));
            }}
          >
            {warning.parts.length ? uiText('Download anyway') : uiText('Download')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <WarningStatus warning={warning} />
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-fg-muted">{uiText('Picture quality')}</span>
          <Segmented<HtmlQuality>
            value={quality}
            options={[
              { value: 'good', label: uiText('Good') },
              { value: 'better', label: uiText('Better') },
              { value: 'best', label: uiText('Best') },
            ]}
            onChange={setQuality}
          />
          <span className="text-[11px] text-fg-subtle">{uiText('Best keeps images as they are, shrinking them only if the file would pass 200 MB. Better and Good shrink large images to make a smaller file.')}</span>
        </div>
        <DownloadRangeChoice choice={slides} submit={submit} />
        <div>
          <NotesChoice checked={notes} set={setNotes} available={available} />
          {notes && available && <p className="mt-1 text-xs text-fg-muted">{uiText('Anyone with the file can open the notes.')}</p>}
        </div>
      </div>
    </Dialog>
  );
}

/** "Only x of y slides": a download asked for while slides of the outline have not arrived. */
function PartialExportDialog(): ReactNode {
  const partial = useExportUi((s) => s.partial);
  // The rest may arrive while the question is open.
  const missing = useDeck((s) => plannedIds(s.index.order, s.slides).length);
  const cancel = useRef<HTMLButtonElement>(null);
  const written = Math.max(partial?.progress.written ?? 0, (partial?.progress.planned ?? 0) - missing);
  const planned = partial?.progress.planned ?? 0;
  const words = partialDownloadWords(written, planned, partial?.progress.adding ?? false);
  const arrived = partial !== null && missing === 0;
  return (
    <Dialog
      open={partial !== null}
      onOpenChange={(open) => !open && answerPartialExport(false)}
      title={words.title}
      initialFocus={cancel}
      description={arrived ? ALL_SLIDES_ARRIVED : words.message}
      footer={
        <>
          <Button ref={cancel} variant="ghost" onClick={() => answerPartialExport(false)}>
            {uiText('Cancel')}
          </Button>
          <Button variant="primary" onClick={() => answerPartialExport(true)}>
            {arrived ? uiText('Download') : words.confirm}
          </Button>
        </>
      }
    />
  );
}

/** What the last download could not carry over. */
function ExportNotesDialog(): ReactNode {
  const result = useExportUi((s) => s.notes);
  const close = (): void => useExportUi.getState().setNotes(null);
  return (
    <Dialog
      open={result !== null}
      onOpenChange={(open) => !open && close()}
      title={result?.name ?? ''}
      description={result && !result.failed ? uiText('The file was downloaded with these changes.') : undefined}
      finalFocus={stageDestination}
      footer={
        <Button variant="primary" onClick={close}>
          {uiText('OK')}
        </Button>
      }
    >
      <ul className="flex max-h-[50vh] list-disc flex-col gap-1 overflow-y-auto pl-5 text-xs text-fg-muted">
        {result?.notes.map((note, i) => (
          <li key={i}>{note}</li>
        ))}
      </ul>
    </Dialog>
  );
}
