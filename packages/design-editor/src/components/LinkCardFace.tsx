/**
 * The inside of a link card: a tile with the kind of artifact it opens, its title and a second line, and an arrow
 * that opens it in a new tab. The title is what the host says the artifact is called now (services/linked-artifacts.ts).
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { AppWindow, ArrowUpRight, ChartLine, CirclePlay, Loader2, NotebookText, Palette, Presentation, Shapes, Table2, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { CanvasNote, LinkKind } from '@openartifactsai/design-core';
import { linkCardKind, linkCardSubtitle, linkCardTitle, linkWithoutQuery } from '../lib/link-card.ts';
import { useDocument } from '../state/document.ts';
import { useInlinePage, useLinkedArtifact } from '../services/linked-artifacts.ts';
import { useCardInput, useCardPart } from '@openartifactsai/editor-kit/react';
import { watchCardEscape } from '@openartifactsai/editor-kit/part-report';
import { escapeCard } from '../services/card-in-use.ts';
import { activeEngine } from '../services/engine.ts';

const KIND_ICONS: Record<LinkKind, LucideIcon> = {
  slides: Presentation,
  motion: CirclePlay,
  doc: NotebookText,
  sheet: Table2,
  design: Palette,
  dashboard: ChartLine,
  whiteboard: Shapes,
};

export function LinkCardFace({ note }: { note: CanvasNote }) {
  const live = useLinkedArtifact(note.href);
  const kind = linkCardKind(note, live);
  const Icon = kind ? KIND_ICONS[kind] : AppWindow;
  const title = linkCardTitle(note, live);
  return (
    <>
      <span aria-hidden="true" data-link-kind={kind ?? 'artifact'} className="grid size-[72px] shrink-0 place-items-center rounded-[20px] bg-black/[0.05] text-[#6b6b66]">
        <Icon className="size-10" strokeWidth={1.5} />
      </span>
      <span className="flex max-h-[72px] min-w-0 flex-1 flex-col gap-0.5 overflow-hidden">
        <span data-link-title className="line-clamp-2 shrink-0 text-[28px] leading-[36px] font-semibold [overflow-wrap:anywhere] text-[#1d1d1b]">{title}</span>
        <span data-link-subtitle className="shrink-0 truncate text-[23px] leading-[30px] text-[#6b6b66]">{linkCardSubtitle(note, live)}</span>
      </span>
      {note.href ? (
        <a
          href={note.href}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={uiFormat`Open ${title}`}
          title={linkWithoutQuery(note.href)}
          onPointerDown={(event) => event.stopPropagation()}
          className="pointer-events-auto shrink-0 rounded-md text-[#6b6b66] hover:text-[#1d1d1b]"
        >
          <ArrowUpRight className="size-8" strokeWidth={1.75} />
        </a>
      ) : null}
    </>
  );
}

/** The address a live card frames: the artifact without the Shell's bar, told whether it may edit. */
function cardAddress(page: string, type: string, enabled: boolean): string {
  const url = new URL(page);
  if (!enabled && !url.hash && (type === 'slides' || type === 'data')) url.hash = 'view-inline';
  url.searchParams.set('toolbar', '0');
  url.searchParams.set('ask', '0');
  url.searchParams.set('open_artifacts_card', enabled ? 'edit' : 'read');
  return url.href;
}

/** Leave a draggable title above the live page. Editing still requires access to the linked artifact. */
export function InlineLink({ note }: { note: CanvasNote }) {
  const page = useInlinePage(note.href);
  const known = useLinkedArtifact(note.href);
  const readOnly = useDocument(s => s.readOnly);
  const enabled = !readOnly && !note.locked && note.live?.editable === true;
  const source = page && known ? cardAddress(page, known.type, enabled) : null;
  const part = useCardPart(source);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  const { ref: partRef } = part;
  const shown = useCallback((next: HTMLIFrameElement | null) => {
    partRef(next);
    setFrame(next);
  }, [partRef]);
  // The engine moves the card, by the mouse it captured on its canvas.
  useCardInput(frame, source, { keys: false, wheel: enabled, zoom: enabled, drag: enabled }, undefined, () => activeEngine()?.canvas ?? null);
  useEffect(() => {
    if (frame && source && enabled) return watchCardEscape(frame, source, escapeCard);
  }, [frame, source, enabled]);
  if (!page || !known || !source) return <LinkCardFace note={note} />;
  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden rounded-lg bg-white text-black">
      <div className="flex h-10 shrink-0 items-center gap-3 border-b border-black/10 px-3">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{known.title}</span>
        <span className="text-xs text-black/60">{enabled ? uiText('Allow edits') : uiText('View only here')}</span>
        <a aria-label={uiFormat`Open ${known.title}`} className="pointer-events-auto" target="_blank" rel="noopener noreferrer" href={page} onPointerDown={event => event.stopPropagation()}>
          <ArrowUpRight className="size-4" />
        </a>
      </div>
      {part.missing ? (
        <div data-part-missing="" className="pointer-events-auto flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-4 text-center text-sm">
          <p role="status">{uiText('This part can\u2019t be found.')}</p>
          <a className="rounded-md border border-black/15 px-3 py-1 font-medium" target="_blank" rel="noopener noreferrer" href={page} onPointerDown={event => event.stopPropagation()}>
            {uiText('Open')}
          </a>
        </div>
      ) : null}
      <iframe
        ref={shown}
        data-card-frame=""
        onLoad={() => setLoaded(source)}
        src={source}
        title={known.title}
        allow="fullscreen"
        loading="lazy"
        referrerPolicy="no-referrer"
        inert={!enabled || part.missing}
        // Kept while hidden: it says when the part is back.
        className={`w-full border-0 ${part.missing ? 'invisible absolute h-px' : 'min-h-0 flex-1'} ${enabled ? 'pointer-events-auto' : 'pointer-events-none'}`}
      />
      {enabled && !part.missing && loaded !== source ? (
        <span data-card-busy="" role="status" aria-label={uiText('Loading')} className="pointer-events-none absolute bottom-[10%] left-1/2 -translate-x-1/2 rounded-full bg-black/50 p-2 text-white">
          <Loader2 className="size-9 animate-spin" />
        </span>
      ) : null}
    </div>
  );
}
