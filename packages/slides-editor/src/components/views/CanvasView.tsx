/**
 * The Canvas view: every slide laid out on a zoomable canvas, section by
 * section in rows that wrap, its label (and one-sentence description) on the left. Slides are
 * selected and dragged here as in the grid (a section label drags its rows);
 * the "+" after a slide adds a slide or starts a section there. Wheel pans, ⌘/Ctrl-wheel or a pinch
 * zooms (with "Scroll to zoom" on, the plain wheel zooms too), dragging the background pans, and "Fit all slides" frames the deck.
 *
 * The board is drawn by the WebGL canvas engine (CanvasEngineBoard.tsx,
 * engineBoard.ts); with `?open_artifacts_engine=off`, without WebGL2, or with no slides it
 * is DOM, as below.
 *
 * Double-click (or Enter) edits a slide in place: the stage shows it with
 * its neighbours on either side in place of the rail, and "Back to canvas"
 * (or Escape) returns to the canvas where it was.
 */

import { uiFormat, uiText } from '../../i18n/locale.ts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Plus } from 'lucide-react';
import { SLIDE_HEIGHT, SLIDE_WIDTH, slideTitle } from '@openartifactsai/slides-core';
import { Button, cn } from '@openartifactsai/ui';
import { useDeck } from '../../state/deck.ts';
import { useImportPending } from '../../services/creation.ts';
import { useCommentCounts, useOrder, useOutline, usePeersBySlide } from '../../state/outline.ts';
import { useView } from '../../state/view.ts';
import { addSlide, canChange } from '../../services/commands.ts';
import { watchSlideZoom } from '../../services/slide-zoom.ts';
import { useElementSize } from '../../render/SlideView.tsx';
import { installRightDragPan, onControl, wheelZooms } from '@openartifactsai/editor-kit';
import { Card, ChromeButton, ChromeDivider, Tip } from '@openartifactsai/editor-kit/react';
import { SlideThumb } from '../SlideThumb.tsx';
import { noteThumbsMoved } from '../../services/live.ts';
import { Stage } from '../Stage.tsx';
import { useSlideDrag } from '../useSlideDrag.ts';
import { useSectionDrag } from './sectionDrag.ts';
import { CanvasControls } from './CanvasControls.tsx';
import { GapAdd, SectionLabel, SlideTile } from './shared.tsx';
import { SHOW_MATCH_EVENT } from '../../lib/reveal.ts';
import { canvasLayout, groupBoxes, rowSlides, sectionLineY, showsWhole, tileBounds, GAP_X, LABEL_W, TILE_W } from './canvasLayout.ts';
import { CanvasEngineBoard } from './CanvasEngineBoard.tsx';
import { engineOff, WHEEL_ZOOM_MAX } from './engineBoard.ts';

/** Margin kept around the deck by "Fit all slides", screen px. */
const FIT_MARGIN = 48;
const MIN_SCALE = 0.05;
const MAX_SCALE = 2;

/** The camera: screen = world × scale + offset. */
interface Camera {
  x: number;
  y: number;
  scale: number;
}

/** Where the canvas was when a slide was opened from it (restored on return). */
let savedCamera: Camera | null = null;

const clampScale = (scale: number): number => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/** The camera that frames a world of `w` × `h` in a viewport of `vw` × `vh`. */
function fitCamera(w: number, h: number, vw: number, vh: number): Camera {
  const scale = clampScale(Math.min((vw - FIT_MARGIN * 2) / w, (vh - FIT_MARGIN * 2) / h, 1));
  return { scale, x: (vw - w * scale) / 2, y: Math.max(FIT_MARGIN, (vh - h * scale) / 2) };
}

/** Edits a slide in place on the canvas. */
function editSlide(id: string): void {
  useView.getState().editOnCanvas(id);
}

/* -------------------------------------------------------------------------- */
/* Canvas                                                                      */
/* -------------------------------------------------------------------------- */

/** The canvas view (or a slide being edited on it). */
export function CanvasView(): ReactNode {
  const editing = useView((s) => s.canvasEdit);
  const { groups } = useOutline();
  // Set when the view opens and kept, also while a slide is edited in place: the board comes back as it was.
  const [columns] = useState(() => rowSlides(groups, SLIDE_WIDTH, SLIDE_HEIGHT));
  return editing ? <CanvasEdit /> : <CanvasBoard columns={columns} />;
}

/** The engine failed to start once: the DOM board from then on. */
let engineFailed = false;

/** All slides on the zoomable canvas: drawn by the canvas engine, or by the DOM (`?open_artifacts_engine=off`, no WebGL2, or no slides). */
function CanvasBoard({ columns }: { columns: number }): ReactNode {
  const empty = useOrder().length === 0;
  const [, setFailed] = useState(engineFailed);
  if (engineOff || engineFailed || empty) return <DomBoard columns={columns} />;
  return (
    <CanvasEngineBoard
      columns={columns}
      onFail={(error) => {
        console.warn('Canvas engine unavailable; drawing the canvas with the DOM.', error);
        engineFailed = true;
        setFailed(true);
      }}
    />
  );
}

/** All slides on the zoomable canvas, as DOM. */
function DomBoard({ columns }: { columns: number }): ReactNode {
  const { order, groups } = useOutline();
  const counts = useCommentCounts();
  const peers = usePeersBySlide();
  const dropGap = useView((s) => s.dropGap);
  const editable = useDeck((s) => !s.readOnly) && canChange();
  const importing = useImportPending();
  const viewport = useRef<HTMLDivElement>(null);
  const size = useElementSize(viewport);
  const { drag, onPointerDown } = useSlideDrag(viewport, 'grid');
  const sectionDrag = useSectionDrag((s) => s.drag);
  const dragging = new Set(drag?.ids ?? []);

  // Tiles follow the deck's size (deck.json `size`, 16:9 or 4:3).
  useDeck((s) => s.index.size);
  const layout = useMemo(() => canvasLayout(groups, SLIDE_WIDTH, SLIDE_HEIGHT, columns), [groups, columns, SLIDE_WIDTH, SLIDE_HEIGHT]);
  const { width: worldW, height: worldH } = layout;

  const [camera, setCamera] = useState<Camera | null>(savedCamera);
  const cameraRef = useRef<Camera | null>(camera);
  cameraRef.current = camera;
  const move = useCallback((next: Camera) => {
    cameraRef.current = next;
    savedCamera = next;
    setCamera(next);
    // Tiles near the view go live once the camera rests (services/live.ts).
    noteThumbsMoved();
  }, []);

  const fit = useCallback(() => {
    if (size) move(fitCamera(worldW, worldH, size.w, size.h));
  }, [size, worldW, worldH, move]);

  // Frame the deck the first time the canvas has a size.
  useLayoutEffect(() => {
    if (!cameraRef.current && size) fit();
  }, [size, fit]);

  /** Zooms by `factor` keeping the screen point (px, py) still. */
  const zoomAt = useCallback(
    (factor: number, px: number, py: number) => {
      const cam = cameraRef.current;
      if (!cam) return;
      const scale = clampScale(cam.scale * factor);
      const k = scale / cam.scale;
      move({ scale, x: px - (px - cam.x) * k, y: py - (py - cam.y) * k });
    },
    [move],
  );

  // Wheel pans; ⌘/Ctrl-wheel and trackpad pinches zoom (non-passive to keep the page still).
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const cam = cameraRef.current;
      if (!cam) return;
      const rect = el.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey || wheelZooms()) {
        const factor = Math.min(WHEEL_ZOOM_MAX, Math.max(1 / WHEEL_ZOOM_MAX, Math.exp(-event.deltaY * 0.01)));
        zoomAt(factor, event.clientX - rect.left, event.clientY - rect.top);
      } else {
        const dx = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
        const dy = event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY;
        move({ ...cam, x: cam.x - dx, y: cam.y - dy });
      }
    };
    return watchSlideZoom(el, {
      wheel: onWheel,
      scale: () => cameraRef.current?.scale ?? 1,
      zoomTo(scale, x, y) {
        const cam = cameraRef.current;
        if (!cam) return;
        const rect = el.getBoundingClientRect();
        zoomAt(scale / cam.scale, x - rect.left, y - rect.top);
      },
      pinch(wanted, from, to) {
        const cam = cameraRef.current;
        if (!cam) return;
        const rect = el.getBoundingClientRect();
        const scale = clampScale(wanted);
        const k = scale / cam.scale;
        move({ scale, x: to.x - rect.left - (from.x - rect.left - cam.x) * k, y: to.y - rect.top - (from.y - rect.top - cam.y) * k });
      },
      pan(dx, dy) {
        const cam = cameraRef.current;
        if (cam) move({ ...cam, x: cam.x + dx, y: cam.y + dy });
      },
      pansFrom: (target) => onControl(target) && el.contains(target as Element) && !(target as Element).closest('[data-section-label], [data-canvas-controls]'),
    });
  }, [zoomAt, move]);

  // The right button drags the canvas, over slides too; a right-click without travel opens the menu as before.
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    return installRightDragPan(el, {
      accepts: (event) => !(event.target as Element).closest('[data-canvas-controls]'),
      pan(dx, dy) {
        const cam = cameraRef.current;
        if (cam) move({ ...cam, x: cam.x + dx, y: cam.y + dy });
      },
    });
  }, [move]);

  // A find step to a slide out of sight pans to it.
  useEffect(() => {
    const show = (): void => {
      const cam = cameraRef.current;
      const tile = layout.byId.get(useView.getState().current ?? '');
      if (!cam || !size || !tile) return;
      if (showsWhole({ x: -cam.x / cam.scale, y: -cam.y / cam.scale, w: size.w / cam.scale, h: size.h / cam.scale }, tile)) return;
      move({ ...cam, x: size.w / 2 - cam.scale * (tile.x + tile.w / 2), y: size.h / 2 - cam.scale * (tile.y + tile.h / 2) });
    };
    window.addEventListener(SHOW_MATCH_EVENT, show);
    return () => window.removeEventListener(SHOW_MATCH_EVENT, show);
  }, [layout, size, move]);

  const center = (): { x: number; y: number } => ({ x: (size?.w ?? 0) / 2, y: (size?.h ?? 0) / 2 });

  // Dragging the background pans; a click on it clears the selection.
  const onBackgroundDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 && event.button !== 1) return;
    const target = event.target as HTMLElement;
    if (target.closest('[data-slide-index], [data-section-label], [data-empty-section], button, textarea, [data-canvas-controls]')) return;
    const cam = cameraRef.current;
    if (!cam) return;
    event.preventDefault();
    const { pointerId, clientX: startX, clientY: startY } = event;
    let moved = false;
    const onMove = (e: PointerEvent): void => {
      if (e.pointerId !== pointerId) return;
      if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) < 3) return;
      moved = true;
      move({ ...cam, x: cam.x + e.clientX - startX, y: cam.y + e.clientY - startY });
    };
    const onUp = (e: PointerEvent): void => {
      if (e.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (!moved && e.type === 'pointerup') {
        const view = useView.getState();
        view.selectSections([]);
        view.selectSlides(view.current ? [view.current] : []);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div
      ref={viewport}
      role="listbox"
      aria-label={uiText('Canvas')}
      aria-multiselectable
      data-open-artifacts-thumbs
      className={cn('relative min-h-0 flex-1 touch-none overflow-hidden bg-stage', !drag && 'cursor-grab active:cursor-grabbing')}
      onPointerDown={onBackgroundDown}
    >
      {order.length === 0 ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-chrome-muted">
          <p>{uiText('No slides yet.')}</p>
          {editable && !importing ? (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => addSlide('blank', null)}>
              {uiText('Add slide')}
            </Button>
          ) : null}
        </div>
      ) : camera ? (
        <div data-section-rows className="absolute left-0 top-0 origin-top-left" style={{ width: worldW, height: worldH, transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})` }}>
          {sectionDrag && sectionDrag.gap !== null ? (
            <div aria-hidden className="pointer-events-none absolute left-0 h-1 rounded bg-accent" style={{ top: sectionLineY(layout, sectionDrag.gap), width: worldW }} />
          ) : null}
          {groupBoxes(layout).map(({ head, rows, top, height }) => {
            const { section, run, empty, group } = head;
            return (
              <section
                key={head.key ?? '-'}
                aria-label={section?.description || uiFormat`Section ${group + 1}`}
                className={cn(section && sectionDrag?.keys.includes(section.key) && 'opacity-40')}
              >
                {/* The section's extent, for section drags (its children are placed absolutely). */}
                <div data-section-row={group} data-section-key={head.key ?? ''} aria-hidden className="pointer-events-none absolute left-0" style={{ top, width: 1, height }} />
                <div className="absolute" style={{ left: 0, top, width: LABEL_W - GAP_X }}>
                  {/* Labels stay readable when zoomed out: they scale up against the camera, up to 4×. */}
                  <div className="origin-top-left" style={{ transform: `scale(${Math.min(4, Math.max(1, 0.6 / camera.scale))})`, width: (LABEL_W - GAP_X) / Math.min(4, Math.max(1, 0.6 / camera.scale)) }}>
                    <SectionLabel
                      section={section}
                      n={group}
                      ids={run}
                      previousGap={group > 0 ? group - 1 : null}
                      nextGap={group < groups.length - 1 ? group + 2 : null}
                    />
                  </div>
                </div>
                {empty ? (
                  <div
                    data-empty-section={section?.key}
                    className={cn(
                      'absolute flex items-center justify-center rounded-lg border-2 border-dashed border-line text-lg text-fg-subtle',
                      drag?.section === section?.key && 'border-accent bg-accent-soft text-accent',
                    )}
                    style={{ left: empty.x, top: empty.y, width: empty.w, height: empty.h }}
                  >
                    {uiText('An empty section. Drop slides here.')}
                  </div>
                ) : (
                  rows.flatMap((row) => row.ids.map((id, i) => {
                    const index = row.first + i;
                    return (
                      <div key={id} className="group/gap absolute" style={{ left: LABEL_W + i * (TILE_W + GAP_X), top: row.top, width: TILE_W }}>
                        <SlideTile
                          id={id}
                          index={index}
                          width={TILE_W}
                          comments={counts.get(id) ?? 0}
                          peers={peers.get(id)}
                          dragging={dragging.has(id)}
                          dropBefore={drag !== null && dropGap === index}
                          dropAfter={drag !== null && i === row.ids.length - 1 && dropGap === index + 1}
                          onPointerDown={onPointerDown}
                          onOpen={editSlide}
                        />
                        {editable && !drag ? (
                          <div className="absolute top-0 z-10 flex items-center justify-center" style={{ left: TILE_W, width: GAP_X, height: layout.slideH }}>
                            <GapAdd gap={index + 1} after={id} />
                          </div>
                        ) : null}
                      </div>
                    );
                  }))
                )}
              </section>
            );
          })}
        </div>
      ) : null}

      <CanvasControls zoom={(action) => {
        if (action === 'fit') return fit();
        if (!size || !camera) return;
        if (action === 'selection') {
          const box = tileBounds(layout, useView.getState().slideSelection);
          if (!box) return;
          const scale = clampScale(Math.min((size.w - FIT_MARGIN * 2) / box.w, (size.h - FIT_MARGIN * 2) / box.h));
          move({ scale, x: center().x - scale * (box.x + box.w / 2), y: center().y - scale * (box.y + box.h / 2) });
          return;
        }
        zoomAt(action === 'actual' ? 1 / camera.scale : 1.25 ** action, center().x, center().y);
      }}>
        {camera ? `${Math.round(camera.scale * 100)}%` : ''}
      </CanvasControls>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Editing a slide on the canvas                                               */
/* -------------------------------------------------------------------------- */

/** How many neighbours are shown on each side of the slide being edited. */
const NEIGHBOURS = 2;

/** A neighbour slide beside the stage; clicking it edits that slide instead. */
function Neighbour({ id, n }: { id: string; n: number }): ReactNode {
  const slide = useDeck((s) => s.slides[id]?.slide);
  if (!slide) return null;
  return (
    <button
      type="button"
      aria-label={uiFormat`Edit slide ${n}`}
      className="group w-full text-left"
      onClick={() => useView.getState().showSlide(id)}
    >
      <div className="overflow-hidden rounded-[6px] opacity-60 shadow-[0_0_0_1px_var(--chrome-line)] transition group-hover:opacity-100">
        <SlideThumb slide={slide} edited />
      </div>
      <div className="truncate pt-1 text-[11px] text-chrome-muted">
        <span className="tabular-nums">{n}</span> {slideTitle(slide)}
      </div>
    </button>
  );
}

/** The slide being edited, with its neighbours on either side. */
function CanvasEdit(): ReactNode {
  const order = useOrder();
  const current = useView((s) => s.current);
  const at = current ? order.indexOf(current) : -1;

  // The slide was deleted (here or elsewhere): back to the canvas.
  useEffect(() => {
    if (at < 0) useView.getState().editOnCanvas(null);
  }, [at]);
  if (at < 0) return null;

  const before = order.slice(Math.max(0, at - NEIGHBOURS), at);
  const after = order.slice(at + 1, at + 1 + NEIGHBOURS);
  const column = (ids: string[], offset: number): ReactNode => (
    <div data-canvas-neighbours="" className="flex w-40 shrink-0 flex-col justify-center gap-4 overflow-hidden px-3 pb-14 pt-14 max-md:hidden">
      {ids.map((id, i) => (
        <Neighbour key={id} id={id} n={offset + i + 1} />
      ))}
    </div>
  );

  return (
    <div className="relative flex min-h-0 flex-1 bg-stage">
      {column(before, at - before.length)}
      <div className="relative min-w-0 flex-1">
        <Stage />
        <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center">
          <Card className="h-9 px-1 py-px">
            <Tip label={uiText('Back to canvas')} shortcut="Esc">
              <ChromeButton className="pl-1.5 pr-2" onClick={() => useView.getState().editOnCanvas(null)}>
                <ArrowLeft className="size-4" strokeWidth={1.5} />
                {uiText('Canvas')}
              </ChromeButton>
            </Tip>
            <ChromeDivider />
            <span className="px-2 text-[13px] tabular-nums text-chrome-secondary">
              {uiFormat`Slide ${at + 1} of ${order.length}`}
            </span>
          </Card>
        </div>
      </div>
      {column(after, at + 1)}
    </div>
  );
}
