import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactElement } from 'react';
import { Ellipsis, Minus, Plus } from 'lucide-react';
import { announce } from '@openartifactsai/editor-kit';
import { ToolButton } from '@openartifactsai/editor-kit/react';
import { isComposingKey, Menu, MenuItem, MenuSeparator } from '@openartifactsai/ui';
import { sameFilmView, shapeIdOfSize, type FilmView } from '@openartifactsai/motion-core';
import { filmSource, storedFilmDocuments } from '../host/live-film.ts';
import { useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { Follower } from './follower.ts';
import { clampZoom, fitGridHigh, GRID_FULL_HIGH, GRID_GAP, GRID_MIN_ZOOM, GRID_NAME_HEIGHT, GRID_RAIL_HEIGHT, gridBoardWidth, gridBoards, liveBoards, reducedRatio, wheelPan, type GridBoard } from './grid.ts';
import { exportOf } from './grid-export.ts';
import { useHeld } from './held.ts';
import { showView, viewDocuments } from './lens.ts';
import { rovingIndex } from './model.ts';
import { useVersions } from './store.ts';
import { useViewStill } from './stills.ts';
import { useCanChange, useStrip } from './use-strip.ts';
import { VersionGroupItems } from './ViewStrip.tsx';
import * as words from './words.ts';

const MOST_ZOOM = 4;

function LiveBoard({ view, style, onDuration }: { view: FilmView; style: CSSProperties; onDuration: (duration: number) => void }): ReactElement {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    const follower = new Follower(element);
    const show = (): void => void follower.show(viewDocuments(storedFilmDocuments(), view));
    show();
    const stopFilm = filmSource.subscribe(show);
    const stopMeta = follower.onMeta((meta) => {
      if (meta !== null) onDuration(meta.duration);
      const { time, playing } = usePlayback.getState();
      follower.render(time, playing);
    });
    const stopTime = usePlayback.subscribe((state) => follower.render(state.time, state.playing));
    return () => {
      stopFilm();
      stopMeta();
      stopTime();
      follower.dispose();
    };
  }, [view.version, view.ratio]);
  return <div ref={host} aria-hidden="true" className="absolute top-0 overflow-hidden rounded-md bg-black [&>*]:size-full" style={style} />;
}

function StillBoard({ view, style }: { view: FilmView; style: CSSProperties }): ReactElement {
  const still = useViewStill(view);
  return (
    <div
      aria-hidden="true"
      className="absolute top-0 rounded-md bg-chrome-hover bg-cover bg-center"
      style={{
        ...style,
        ...(still === null ? {} : { backgroundImage: `url("${still}")` }),
      }}
    />
  );
}

function Rail({ duration }: { duration: number }): ReactElement {
  const time = usePlayback((s) => s.time);
  const done = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0;
  return (
    <div aria-hidden="true" className="absolute inset-x-0 flex items-center" style={{ height: GRID_RAIL_HEIGHT }}>
      <div className="h-1 w-full overflow-hidden rounded-full bg-chrome-hover">
        <div className="h-full bg-chrome-accent" style={{ width: `${done * 100}%` }} />
      </div>
    </div>
  );
}

function boardLabel(board: GridBoard): string {
  if (board.view === null || board.size === null) return words.versionMaking(board.name);
  const shape = words.shapeLabel(shapeIdOfSize(board.size), reducedRatio(board.size));
  return board.name === '' ? shape : words.versionAtRatio(board.name, shape);
}

function Caption({ board }: { board: GridBoard }): ReactElement {
  if (board.size === null) return <b className="font-medium">{board.name}</b>;
  const ratio = reducedRatio(board.size);
  const id = shapeIdOfSize(board.size);
  const head = board.name !== '' ? board.name : id !== null ? words.shapeName(id, ratio) : null;
  return head === null ? (
    <span>{words.shapeLabel(id, ratio)}</span>
  ) : (
    <>
      <b className="font-medium">{head}</b> <span className="text-chrome-muted">{ratio}</span>
    </>
  );
}

/** Escape alone, not part of typing and not handled already. */
const plainEscape = (event: globalThis.KeyboardEvent): boolean =>
  event.key === 'Escape' && !event.defaultPrevented && !isComposingKey(event) && !event.repeat && !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey);

/** A field, dialog or menu that takes Escape for itself. */
const ESCAPE_OWNERS = 'input, textarea, select, [role="dialog"], [role="alertdialog"], [role="menu"]';
const ownsEscape = (target: EventTarget | null): boolean => target instanceof HTMLElement && (target.isContentEditable || target.closest(ESCAPE_OWNERS) !== null);

/** The versions and aspect ratios side by side, in place of the player; each board plays along with the playhead. */
export function ViewGrid(): ReactElement | null {
  const grid = useVersions((s) => s.grid);
  return grid ? <Grid /> : null;
}

function Grid(): ReactElement {
  const model = useStrip();
  const view = useVersions((s) => s.view);
  const canChange = useCanChange();
  const held = useHeld();
  const mainDuration = useFilm((s) => s.meta?.duration ?? 0);
  const root = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  const [durations, setDurations] = useState<ReadonlyMap<string, number>>(new Map());
  const [focusAt, setFocusAt] = useState(-1);
  const boards = gridBoards(model);
  const fit = fitGridHigh(boards, room);
  const high = fit * zoom;
  const pct = Math.round((high / GRID_FULL_HIGH) * 100);
  const most = Math.max(1, (GRID_FULL_HIGH * MOST_ZOOM) / Math.max(1, fit));
  const live = liveBoards(boards, view);
  const open = boards.findIndex((board) => board.view !== null && sameFilmView(board.view, view));
  const tabAt = focusAt >= 0 && focusAt < boards.length ? focusAt : Math.max(0, open);

  useLayoutEffect(() => {
    const element = root.current;
    if (element === null) return;
    const measure = (): void => setRoom({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const zoomBy = (next: (zoom: number) => number): void =>
    setZoom((current) => {
      const zoomed = clampZoom(next(current), most);
      announce(words.zoomPct(Math.round(((fit * zoomed) / GRID_FULL_HIGH) * 100)));
      return zoomed;
    });

  useEffect(() => {
    const element = root.current;
    if (element === null) return;
    const wheel = (event: WheelEvent): void => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        return zoomBy((current) => current * Math.exp(-Math.min(60, Math.max(-60, event.deltaY)) * 0.01));
      }
      const pan = wheelPan(event);
      if (pan === null) return;
      event.preventDefault();
      element.scrollLeft += pan.x;
      element.scrollTop += pan.y;
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  });

  useEffect(() => {
    const key = (event: globalThis.KeyboardEvent): void => {
      if (!plainEscape(event) || ownsEscape(event.target)) return;
      event.preventDefault();
      useVersions.setState({ grid: false });
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);

  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const next = rovingIndex(event.key, index, boards.length);
    if (next === null) return;
    event.preventDefault();
    setFocusAt(next);
    root.current?.querySelectorAll<HTMLElement>('[data-grid-board]')[next]?.focus();
  };

  // Dragging the space between the boards pans the grid. A board's menu, drawn elsewhere, still passes its presses
  // up through here: only the grid's own background takes them.
  const grab = (event: PointerEvent<HTMLDivElement>): void => {
    const { target, currentTarget } = event;
    if (event.button !== 0 || !(target instanceof Element) || !currentTarget.contains(target) || target.closest('[data-grid-cell]') !== null) return;
    currentTarget.setPointerCapture(event.pointerId);
  };
  const drag = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.buttons === 0 || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    event.currentTarget.scrollLeft -= event.movementX;
    event.currentTarget.scrollTop -= event.movementY;
  };

  const rows = boards.length === 0 ? 0 : Math.max(...boards.map((board) => board.row)) + 1;
  return (
    <div data-film-grid="" className="absolute inset-0 z-[8] bg-chrome">
      <div ref={root} data-grid-pan="" className="absolute inset-0 overflow-auto" onPointerDown={grab} onPointerMove={drag}>
        <div role="group" aria-label={words.ASPECT_RATIOS} className="flex min-h-full w-max min-w-full flex-col items-center justify-center" style={{ gap: GRID_GAP, padding: GRID_GAP }}>
          {Array.from({ length: rows }, (_, row) => (
            <div key={row} className="flex items-start" style={{ gap: GRID_GAP }}>
              {boards
                .map((board, index) => ({ board, index }))
                .filter(({ board }) => board.row === row)
                .map(({ board, index }) => {
                  const isOpen = index === open;
                  const width = gridBoardWidth(board.size, high);
                  const picture: CSSProperties = {
                    top: GRID_NAME_HEIGHT,
                    left: 0,
                    width,
                    height: high,
                  };
                  const label = boardLabel(board);
                  const duration = isOpen ? mainDuration : (durations.get(board.key) ?? 0);
                  const boardHeld = held !== null && !isOpen ? held : null;
                  const versionRows = canChange && model.groups !== null;
                  return (
                    <div
                      key={board.key}
                      data-grid-cell=""
                      className="relative shrink-0"
                      style={{
                        width,
                        height: GRID_NAME_HEIGHT + high + GRID_RAIL_HEIGHT,
                      }}
                      data-open={isOpen || undefined}
                      data-making={board.view === null || undefined}
                    >
                      <div aria-hidden="true" title={label} className="truncate pr-8 text-[13px]" style={{ height: GRID_NAME_HEIGHT, lineHeight: `${GRID_NAME_HEIGHT}px` }}>
                        <Caption board={board} />
                      </div>
                      {board.view === null ? (
                        <div aria-hidden="true" data-status="loading" className="absolute animate-pulse rounded-md bg-chrome-hover" style={picture} />
                      ) : live.has(board.key) ? (
                        <LiveBoard
                          view={board.view}
                          style={picture}
                          onDuration={(seconds) => setDurations((known) => (known.get(board.key) === seconds ? known : new Map(known).set(board.key, seconds)))}
                        />
                      ) : (
                        <StillBoard view={board.view} style={picture} />
                      )}
                      <button
                        type="button"
                        data-grid-board=""
                        aria-current={isOpen || undefined}
                        aria-label={label}
                        aria-disabled={board.view === null || boardHeld !== null || undefined}
                        title={boardHeld ?? undefined}
                        tabIndex={index === tabAt ? 0 : -1}
                        onFocus={() => setFocusAt(index)}
                        onKeyDown={(event) => move(event, index)}
                        onClick={() => board.view !== null && !isOpen && boardHeld === null && showView(board.view)}
                        className="absolute rounded-md outline-none ring-chrome-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-chrome-focus data-[open]:ring-2"
                        data-open={isOpen || undefined}
                        style={picture}
                      />
                      <div className="absolute inset-x-0" style={{ top: GRID_NAME_HEIGHT + high }}>
                        <Rail duration={duration} />
                      </div>
                      {board.view !== null || versionRows ? (
                        <span className="absolute right-0 top-0.5">
                          <Menu side="bottom" align="end" trigger={<ToolButton size="md" label={words.optionsFor(label)} tipSide="bottom" icon={<Ellipsis />} />}>
                            {board.view !== null ? (
                              <MenuItem onSelect={() => board.view !== null && exportOf(board.view)} disabled={boardHeld !== null} title={boardHeld ?? undefined}>
                                {words.EXPORT}
                              </MenuItem>
                            ) : null}
                            {versionRows ? (
                              <>
                                {board.view !== null ? <MenuSeparator /> : null}
                                <VersionGroupItems version={board.version} name={board.name} />
                              </>
                            ) : null}
                          </Menu>
                        </span>
                      ) : null}
                    </div>
                  );
                })}
            </div>
          ))}
        </div>
      </div>
      <div role="group" aria-label={words.ZOOM} className="absolute bottom-3 left-1/2 z-[1] flex -translate-x-1/2 items-center gap-0.5 rounded-[10px] bg-chrome p-0.5 shadow-chrome">
        <ToolButton size="md" label={words.ZOOM_OUT} tipSide="top" icon={<Minus />} disabled={zoom <= GRID_MIN_ZOOM} onClick={() => zoomBy((current) => current * 0.8)} />
        <button
          type="button"
          aria-label={words.zoomFit(pct)}
          onClick={() => {
            setZoom(1);
            root.current?.scrollTo({ left: 0, top: 0 });
            announce(words.zoomPct(Math.round((fit / GRID_FULL_HIGH) * 100)));
          }}
          className="h-7 min-w-12 rounded-[8px] px-1.5 text-[13px] tabular-nums hover:bg-chrome-hover"
        >
          {words.zoomPct(pct)}
        </button>
        <ToolButton size="md" label={words.ZOOM_IN} tipSide="top" icon={<Plus />} disabled={zoom >= most} onClick={() => zoomBy((current) => current * 1.25)} />
      </div>
    </div>
  );
}
