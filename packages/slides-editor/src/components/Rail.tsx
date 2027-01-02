/**
 * The slide rail: a 192px panel on the left, headed by Add slide and the
 * View menu, then the slides as 135px thumbnails with their numbers in
 * the gutter and skip, held, conflict, comment and presence marks. Slides
 * are multi-selected, dragged to reorder, and have a right-click menu.
 * Sections show in the grid and canvas views, not here.
 *
 * When the rail doesn't show, the same list sits in the card the edge lines
 * open into (`card`): no header and no resize handle, default-sized
 * thumbnails, and picking a slide lets the card close.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type UIEvent as ReactUIEvent } from 'react';
import { AlertTriangle, EyeOff, MessageCircle } from 'lucide-react';
import { cn } from '@openartifactsai/ui';
import { markMoreEdges } from '@openartifactsai/editor-kit';
import { SLIDE_HEIGHT, SLIDE_WIDTH } from '@openartifactsai/slides-core';
import { revealInList } from '../lib/reveal.ts';
import { useDeck } from '../state/deck.ts';
import { useCommentCounts, useOrder, usePeersBySlide } from '../state/outline.ts';
import { useView } from '../state/view.ts';
import { COLUMN_ROOM, DEFAULT_THUMB, dropLineShift, SMALLEST_THUMB, stripScroll, thumbAcross, widestInColumn, widestInStrip, widthPerHeight, type SlideShape, type StripMoment } from '../lib/rail-strip.ts';
import type { PeerView } from '../services/agent.ts';
import { setClipboardRegion } from '../services/clipboard.ts';
import { ContextMenu } from './ContextMenu.tsx';
import { menuSlides, SlideActions, ThumbMenuItems, type SlideMenuPlace } from './SlideMenu.tsx';
import { SlideThumb } from './SlideThumb.tsx';
import { RailPlanned, useArriving } from './Creation.tsx';
import { RailHeader } from './StartCard.tsx';
import { useSlideDrag } from './useSlideDrag.ts';
import { CarriedCard } from './CarriedCard.tsx';
import { useStageGesture } from './stage/store.ts';
import { LiveArtifactMark } from './LiveArtifactMark.tsx';

/** Width of the edge lines' card holding the rail, px: a default thumbnail and its room. */
export const RAIL_CARD_WIDTH = DEFAULT_THUMB + COLUMN_ROOM;

const NONE_PICKED: readonly string[] = [];

/** What the rail tells the card it is shown in (see `SlideEdgeLines`). */
export interface RailInCard {
  /** A slide was picked (a click that didn't drag, or Enter): the card may close. */
  onPicked(): void;
  /** The rail holds the card open while a menu, a drag or a sweep is in progress. */
  onHold(held: boolean): void;
}

/** Up to three presence dots, then a count. */
export function PeerDots({ peers }: { peers: readonly PeerView[] | undefined }): ReactNode {
  if (!peers?.length) return null;
  const shown = peers.slice(0, 3);
  return (
    <span className="flex -space-x-1" title={peers.map((p) => p.name).join(', ')}>
      {shown.map((peer) => (
        <span
          key={peer.id}
          className="flex size-4 items-center justify-center rounded-full text-[9px] font-semibold text-white ring-1 ring-chrome"
          style={{ background: peer.color }}
        >
          {peer.name.slice(0, 1).toUpperCase()}
        </span>
      ))}
      {peers.length > 3 ? <span className="pl-1.5 text-[10px] text-chrome-muted">+{peers.length - 3}</span> : null}
    </span>
  );
}

interface ThumbProps {
  id: string;
  /** The element's id, by which the list names the current thumbnail. */
  optionId: string;
  index: number;
  comments: number;
  peers: readonly PeerView[] | undefined;
  dragging: boolean;
  place: SlideMenuPlace;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>, id: string) => void;
  /** Told when one of the thumbnail's menus opens or closes (in the card, which it holds open). */
  onMenu?: (id: string, open: boolean) => void;
}

/** One rail thumbnail. */
const RailThumb = memo(function RailThumb({ id, optionId, index, comments, peers, dragging, place, onPointerDown, onMenu }: ThumbProps): ReactNode {
  const entry = useDeck((s) => s.slides[id]);
  const current = useView((s) => s.current === id);
  const selected = useView((s) => s.slideSelection.includes(id) && s.slideSelection.length > 1);
  const arriving = useArriving(id);
  const [contextOpen, setContextOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const menuOpen = contextOpen || actionsOpen;
  // Said while open, and taken back when it closes or the thumbnail goes (its slide deleted from the menu).
  useEffect(() => {
    if (!onMenu || !menuOpen) return;
    onMenu(id, true);
    return () => onMenu(id, false);
  }, [onMenu, menuOpen, id]);
  if (!entry) return null;
  const n = index + 1;
  const problem = entry.held ?? (entry.conflict ? uiText('Changed elsewhere at the same time') : null);
  return (
    <ContextMenu
      menu={<ThumbMenuItems id={id} place={place} />}
      slides={() => menuSlides(id)}
      onOpenChange={setContextOpen}
      className="mb-1 outline-none"
    >
      <div
        id={optionId}
        data-slide-index={index}
        data-slide-id={id}
        role="option"
        aria-selected={current || selected}
        aria-current={current || undefined}
        aria-label={uiFormat`Slide ${n}`}
        onPointerDown={(event) => onPointerDown(event, id)}
        className={cn('group relative cursor-default rounded-[6px] p-1', !current && 'hover:bg-chrome-hover', dragging && 'opacity-40', arriving && 'oa-arrive')}
      >
        <div className="absolute inset-y-0 right-full flex w-5 flex-col items-end gap-1 pr-2 pt-1 text-[13px] leading-5 tabular-nums">
          <span className={current ? 'font-medium text-chrome-accent' : 'text-chrome-muted'}>{n}</span>
          {entry.slide.hidden ? <EyeOff className="size-3 text-chrome-muted" aria-label={uiText('Skipped')} /> : null}
          {problem ? <AlertTriangle className="size-3 text-warning" aria-label={problem} /> : null}
        </div>
        <div
          data-thumb-box=""
          className={cn(
            'relative w-[var(--slide-thumb-width)] rounded-[4px] outline-3 outline-offset-2',
            current ? 'outline-chrome-accent' : selected ? 'outline-chrome-accent/45' : menuOpen ? 'outline-chrome-hover' : 'outline-transparent',
          )}
        >
          <div className={cn('overflow-hidden rounded-[4px] shadow-[0_0_0_1px_var(--chrome-line)]', entry.slide.hidden && 'opacity-50')}>
            <SlideThumb slide={entry.slide} virtual />
          </div>
          <div className="pointer-events-none absolute bottom-1 left-1 flex items-center gap-1">
            <LiveArtifactMark slide={entry.slide} />
            <PeerDots peers={peers} />
          </div>
          <SlideActions id={id} n={n} place={place} className="absolute bottom-1 right-1" onOpenChange={setActionsOpen} />
          {comments ? (
            <span className="pointer-events-none absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center gap-0.5 rounded-full bg-chrome-accent px-1 text-[10px] font-medium text-white">
              <MessageCircle className="size-2.5" />
              {comments}
            </span>
          ) : null}
        </div>
      </div>
    </ContextMenu>
  );
});

/** Props of {@link Rail}. */
export interface RailProps {
  /** The strip under the stage instead of the column beside it. */
  bottom?: boolean;
  /** Shown in the edge lines' card instead of beside the stage. */
  card?: RailInCard;
}

/** Read as it is drawn: a deck has a size of its own. */
const slideShape = (): SlideShape => ({ width: SLIDE_WIDTH, height: SLIDE_HEIGHT });

function widestThumb(bottom: boolean, room: { width: number; height: number; strip: number }): number {
  return bottom ? widestInStrip(room.height, room.strip, slideShape()) : widestInColumn(room.width);
}

/** The width of the rail's thumbnails, given the one the person last chose: what the window has room for. */
export function railThumbWidth(bottom: boolean, preferred: number, limit = widestThumb(bottom, { width: innerWidth, height: innerHeight, strip: innerWidth })): number {
  return Math.max(SMALLEST_THUMB, Math.min(limit, Math.round(preferred)));
}

/** The rail. */
export function Rail({ bottom = false, card }: RailProps): ReactNode {
  useDeck((s) => s.index.size);
  const preferred = useView((s) => s.thumbWidth);
  const current = useView((s) => s.current);
  const [room, setRoom] = useState(() => ({ width: innerWidth, height: innerHeight, strip: innerWidth }));
  const limit = widestThumb(bottom, room);
  const [preview, setPreview] = useState<number | null>(null);
  const clamp = (w: number): number => railThumbWidth(bottom, w, limit);
  // The card has a fixed width: its thumbnails keep the default size, whatever the rail was resized to.
  const asked = preview ?? preferred;
  const width = card ? DEFAULT_THUMB : clamp(asked);
  const drawn = bottom ? width * thumbAcross(slideShape()) : width;
  const save = (w: number): void => useView.getState().sizeThumbnails(clamp(w));
  const press = useRef<{ start: number; width: number; strip: StripMoment | null } | null>(null);
  const coordinate = (e: ReactPointerEvent): number => bottom ? -e.clientY * widthPerHeight(slideShape()) : e.clientX;
  const order = useOrder();
  const counts = useCommentCounts();
  const peers = usePeersBySlide();
  const dropGap = useView((s) => s.dropGap);
  // An artifact card dragged here from the stage.
  const cardGap = useStageGesture((s) => s.carry?.gap ?? null);
  const scroller = useRef<HTMLDivElement>(null);
  const listId = useId();
  const onPicked = card?.onPicked;
  const { drag, busy, onPointerDown, sweep } = useSlideDrag(scroller, bottom ? 'x' : 'y', { onPick: onPicked && (() => onPicked()) });
  const dragging = new Set(drag?.ids ?? []);

  // In the card: the slides whose menu is open, and the card held open while any is or a gesture goes on.
  const [menus, setMenus] = useState<ReadonlySet<string>>(() => new Set());
  const onMenu = useCallback((id: string, open: boolean) => {
    setMenus((before) => {
      if (before.has(id) === open) return before;
      const after = new Set(before);
      if (open) after.add(id);
      else after.delete(id);
      return after;
    });
  }, []);
  const onHold = card?.onHold;
  const held = busy || menus.size > 0;
  useEffect(() => onHold?.(held), [onHold, held]);
  useEffect(() => () => onHold?.(false), [onHold]);

  // In the card, Enter on the list goes to the slide on stage and lets the card close.
  const onListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (!onPicked || event.key !== 'Enter' || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || event.target !== event.currentTarget) return;
    event.preventDefault();
    event.stopPropagation();
    onPicked();
  };

  useLayoutEffect(() => {
    const list = scroller.current;
    const measure = (): void => {
      const next = { width: innerWidth, height: innerHeight, strip: list?.clientWidth ?? innerWidth };
      setRoom((before) => (before.width === next.width && before.height === next.height && before.strip === next.strip ? before : next));
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = new ResizeObserver(measure);
    if (bottom && list) observer.observe(list);
    return () => {
      window.removeEventListener('resize', measure);
      observer.disconnect();
    };
  }, [bottom]);

  useLayoutEffect(() => {
    const list = scroller.current;
    const thumb = !drag && current ? list?.querySelector(`[data-slide-id="${CSS.escape(current)}"]`) : null;
    if (list && thumb) revealInList(list, thumb);
  }, [bottom ? null : width, current, bottom, drag]);

  // The strip as it was last seen, and the width asked for then: a new width keeps what is looked at in place.
  const strip = useRef<StripMoment | null>(null);
  const askedBefore = useRef(asked);
  useLayoutEffect(() => {
    const list = scroller.current;
    const automatic = askedBefore.current === asked;
    askedBefore.current = asked;
    if (!bottom || !list) {
      strip.current = null;
      return;
    }
    const last = strip.current;
    const now = { length: list.clientWidth, drawn };
    if (last && (last.drawn !== now.drawn || last.length !== now.length)) {
      list.scrollLeft = stripScroll(press.current?.strip ?? last, now, order.indexOf(current ?? ''), automatic);
    }
    strip.current = { ...now, scroll: list.scrollLeft };
  }, [bottom, drawn, asked, room.strip]);
  const onStripScroll = (event: ReactUIEvent<HTMLDivElement>): void => {
    const { clientWidth, scrollLeft } = event.currentTarget;
    if (strip.current?.length === clientWidth) strip.current = { ...strip.current, scroll: scrollLeft };
  };

  useEffect(() => (bottom && scroller.current ? markMoreEdges(scroller.current) : undefined), [bottom]);

  // Beside the stage every slide keeps a 4px gap above it, lit while a drag
  // would drop there; the gap after the last slide only exists during a drag.
  // The strip at the bottom draws a line in its wide gaps instead.
  const picked = useView((s) => (drag && !bottom ? s.slideSelection : NONE_PICKED));
  const isPicked = (id: string | undefined): boolean => id !== undefined && (id === current || picked.includes(id));
  const line = (gap: number): ReactNode => {
    const lit = drag !== null ? dropGap === gap : cardGap === gap;
    if (bottom) return lit ? <div className="-ml-1 mr-0.5 w-0.5 shrink-0 self-stretch rounded bg-chrome-accent" aria-hidden /> : null;
    if (gap === order.length && !drag && cardGap === null) return null;
    const shift = drag ? dropLineShift(isPicked(order[gap - 1]), isPicked(order[gap])) : 0;
    return <div data-drop-gap="" className={cn('relative h-1 w-full shrink-0 rounded-sm', gap === order.length && '-mb-1', lit && 'bg-chrome-accent')} style={{ top: shift }} aria-hidden />;
  };

  const list = (
    <div
      ref={scroller}
      role="listbox"
      aria-multiselectable
      data-open-artifacts-thumbs
      onPointerDownCapture={sweep}
      aria-label={uiText('Slide thumbnails')}
      aria-activedescendant={current && order.includes(current) ? `${listId}-${current}` : undefined}
      aria-orientation={bottom ? 'horizontal' : 'vertical'}
      // In the card the list takes the focus (the edge lines' keyboard path lands on it); its keys are the rail's.
      tabIndex={card ? 0 : undefined}
      onFocus={card ? () => setClipboardRegion('slides') : undefined}
      onKeyDown={card ? onListKeyDown : undefined}
      onScroll={bottom ? onStripScroll : undefined}
      className={cn('flex min-h-0 items-end py-2 outline-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
        // Beside the stage, F6 puts the focus on the list.
        !card && 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-chrome-focus focus-visible:outline-solid',
        bottom ? 'gap-8 overflow-x-auto pl-9 pr-4' : 'flex-1 flex-col overflow-y-auto px-3')}
    >
      {order.map((id, index) => (
        <div key={id} className={cn('flex shrink-0 items-end', !bottom && 'flex-col')}>
          {line(index)}
          <RailThumb id={id} optionId={`${listId}-${id}`} index={index} comments={counts.get(id) ?? 0} peers={peers.get(id)} dragging={dragging.has(id)} place={bottom ? 'strip' : 'column'} onPointerDown={onPointerDown} onMenu={card ? onMenu : undefined} />
        </div>
      ))}
      {line(order.length)}
      <RailPlanned first={order.length} column={!bottom} />
      <CarriedCard />
    </div>
  );

  if (card) {
    return (
      <div data-rail-card="" className="relative flex min-h-0 flex-col" style={{ '--slide-thumb-width': `${drawn}px` } as CSSProperties}>
        {list}
      </div>
    );
  }

  return (
    <aside
      data-rail-position={bottom ? 'bottom' : 'side'}
      className={cn('relative flex shrink-0 flex-col border-chrome-sep bg-chrome text-chrome-fg', bottom ? 'border-t pb-[env(safe-area-inset-bottom)]' : 'h-full border-r')}
      style={{ width: bottom ? undefined : width + COLUMN_ROOM, '--slide-thumb-width': `${drawn}px` } as CSSProperties}
      aria-label={uiText('Slides')}
    >
      {bottom ? null : <RailHeader />}
      {list}
      <div
        role="separator"
        aria-label={uiText('Resize slide thumbnails')}
        aria-orientation={bottom ? 'horizontal' : 'vertical'}
        aria-valuemin={SMALLEST_THUMB}
        aria-valuemax={limit}
        aria-valuenow={width}
        aria-valuetext={uiFormat`${width} pixels wide`}
        title={uiText('Drag to resize thumbnails. Double-click to reset.')}
        className={cn('absolute z-10 touch-none select-none outline-none hover:bg-chrome-accent/30 focus-visible:bg-chrome-accent/60',
          bottom ? 'inset-x-0 -top-1 h-2 cursor-row-resize' : 'inset-y-0 -right-1 w-2 cursor-col-resize')}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          const step = e.shiftKey ? 32 : 8;
          switch (e.key) {
            case 'ArrowUp': case 'ArrowRight': save(width + step); break;
            case 'ArrowDown': case 'ArrowLeft': save(width - step); break;
            case 'Home': save(SMALLEST_THUMB); break;
            case 'End': save(limit); break;
            case 'Enter': save(DEFAULT_THUMB); break;
            default: return;
          }
          e.preventDefault();
          e.stopPropagation();
        }}
        onDoubleClick={() => save(DEFAULT_THUMB)}
        onPointerDown={(e) => {
          if (e.button || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          press.current = { start: coordinate(e), width, strip: strip.current };
        }}
        onPointerMove={(e) => {
          if (e.isPrimary && press.current) setPreview(clamp(press.current.width + coordinate(e) - press.current.start));
        }}
        onPointerUp={(e) => {
          if (!e.isPrimary || !press.current) return;
          save(press.current.width + coordinate(e) - press.current.start);
          press.current = null;
          setPreview(null);
        }}
        onLostPointerCapture={() => { press.current = null; setPreview(null); }}
      />
    </aside>
  );
}
