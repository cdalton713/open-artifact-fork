/**
 * The stage overlay, drawn in screen pixels over the slide: selection
 * frames with resize, rotate and connector-end handles, the hover outline,
 * snap guides, distances while Alt is held, the marquee, the shape being
 * drawn, other people's selections and the crop frame.
 *
 * The overlay itself lets pointer events through to the slide; only its
 * handles (and the crop pan area) take them.
 */

import { useCardInUse } from '../../services/card-in-use.ts';
import { uiFormat, uiText } from '../../i18n/locale.ts';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Plus, RotateCcw, RotateCw } from 'lucide-react';
import { isAncestorPath, isLocked, nodeAt, pathKey, pictureFlipScale, resolveContextId, rotationOf, samePath, type NodePath, type Slide, type TableNode } from '@openartifactsai/slides-core';
import { Button, SliderInput, Tooltip, cn } from '@openartifactsai/ui';
import { changeCurrent, editTable, tableAddRefusal } from '../../services/commands.ts';
import { useComments } from '../../services/comments.ts';
import { resolveSrc } from '../../services/session.ts';
import { useShownPicture } from '../../render/still-pictures.ts';
import { usePeersBySlide } from '../../state/outline.ts';
import { useView } from '../../state/view.ts';
import { cellSelector, outlinedCell } from '../../lib/menu-cell.ts';
import { tableTarget } from '../../lib/table-target.ts';
import { fitContent } from '../../lib/fit-content.ts';
import { bendHandle } from '../../render/geometry.ts';
import { hasEnds, lineRun } from './links.ts';
import { elementOf, HANDLES, hostRect, measureBox, rectFromPoints, type Box, type Handle } from './geometry.ts';
import { CROP_EDGES, handleState, pictureRect, type CropEdge } from './crop.ts';
import { cropDrag, finishCrop, resetPicture, useCrop, zoomPicture } from './crop-session.ts';
import { Distances, GapMarks } from './Distances.tsx';
import {
  stageEditable,
  startConnectorEnd,
  startBend,
  straighten,
  startResize,
  startRotate,
  type StageContext,
} from './gestures.ts';
import { EdgeStrips, SelectionFrame, StrokeLine, type PickedElement } from './SelectionFrame.tsx';
import { grabEdges, type Edge } from '../../lib/selection-frame.ts';
import { measureLine } from './member-line.ts';
import { useStageGesture, type DropPlace } from './store.ts';
import { SCALE_GRIP_ATTRIBUTE, startScaleGrip, useScale } from '../../services/scale.ts';
import { TableLines } from './TableLines.tsx';

/** Props of the overlay. */
export interface OverlayProps {
  ctx: StageContext;
  /** The slide as drawn (the draft while a gesture previews). */
  slide: Slide;
  /** Extra layers drawn over the slide (comment pins). */
  children?: ReactNode;
}

/** A measured element frame. */
interface Frame {
  key: string;
  path: NodePath;
  box: Box;
  /** The element among the others picked with it. */
  picked?: PickedElement;
}

/** Measures the frames of `paths` on the drawn slide. */
function measureFrames(ctx: StageContext, slide: Slide, paths: readonly NodePath[]): Frame[] {
  const out: Frame[] = [];
  for (const path of paths) {
    const node = nodeAt(slide, path);
    const el = elementOf(ctx.root, path);
    if (!node || !el) continue;
    const turned = Boolean(node.style.transform && node.style.transform !== 'none');
    const box = measureBox(ctx.root, el, ctx.scale, rotationOf(node), turned);
    if (paths.length < 2) {
      out.push({ key: pathKey(path), path, box });
      continue;
    }
    const { rotation, ...rect } = box;
    out.push({ key: pathKey(path), path, box, picked: { member: { path, rect, rotation, host: hostRect(ctx.root, slide, path, ctx.scale) }, line: measureLine(ctx, slide, path) } });
  }
  return out;
}

/** Re-measures whenever the selected elements change size (typing, fonts) and when a picture arrives or fails, which may move them. */
function useResizeTick(ctx: StageContext, paths: readonly NodePath[]): void {
  const relayout = useStageGesture((s) => s.relayout);
  const keys = paths.map(pathKey).join(',');
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => relayout());
    observer.observe(ctx.root);
    for (const key of keys ? keys.split(',') : []) {
      const el = elementOf(ctx.root, key);
      if (el) observer.observe(el);
    }
    const settled = (event: Event): void => {
      if (event.target instanceof HTMLImageElement) relayout();
    };
    const pictures = new AbortController();
    for (const type of ['load', 'error']) ctx.root.addEventListener(type, settled, { capture: true, signal: pictures.signal });
    return () => {
      pictures.abort();
      observer.disconnect();
    };
  }, [ctx.root, keys, relayout]);
}

/** The overlay. */
export function Overlay({ ctx, slide, children }: OverlayProps): ReactNode {
  const selection = useView((s) => s.selection);
  const textEdit = useView((s) => s.textEdit);
  const cropping = useView((s) => s.cropping);
  const hover = useStageGesture((s) => s.hover);
  const move = useStageGesture((s) => s.move);
  const guides = useStageGesture((s) => s.guides);
  const evenGaps = useStageGesture((s) => s.gaps);
  const drop = useStageGesture((s) => s.drop);
  const marquee = useStageGesture((s) => s.marquee);
  const draw = useStageGesture((s) => s.draw);
  const tick = useStageGesture((s) => s.layoutTick);
  const gesturing = useStageGesture((s) => Boolean(s.draft || s.move));
  const scaleGrips = useScale((s) => s.session?.grips ?? null);
  const cardInUse = useCardInUse((s) => s.frame !== null);
  // Comment mode outlines what a click comments on, in the comments' color, until a card or composer opens.
  const commenting = useComments((s) => s.on);
  const commentOpen = useComments((s) => s.draft !== null || s.active !== null);
  const [frames, setFrames] = useState<Frame[]>([]);
  const [hoverFrame, setHoverFrame] = useState<Frame | null>(null);
  const editable = stageEditable(ctx);
  const s = ctx.scale;

  useResizeTick(ctx, selection);

  useLayoutEffect(() => {
    // Frames follow a move from where it began, whatever order the slide shows meanwhile.
    if (useStageGesture.getState().move) return;
    setFrames(measureFrames(ctx, slide, selection));
    const showHover = hover && (commenting || !selection.some((p) => samePath(p, hover)));
    setHoverFrame(showHover ? (measureFrames(ctx, slide, [hover])[0] ?? null) : null);
  }, [ctx, slide, selection, hover, tick, textEdit, commenting, gesturing]);

  /** Shifts frames that are being moved. */
  const shifted = (frame: Frame): Box =>
    move && move.keys.includes(frame.key) ? { ...frame.box, x: frame.box.x + move.dx, y: frame.box.y + move.dy } : frame.box;

  const single = frames.length === 1 ? frames[0]! : null;
  const singleNode = single ? nodeAt(slide, single.path) : undefined;
  const showHandles = Boolean(single && singleNode && editable && !textEdit && !cropping && !move);
  const locked = single !== null && isLocked(slide, single.path);
  const reshapes = showHandles && !locked;
  // A line shows its ends instead of a frame.
  const byEnds = Boolean(singleNode && hasEnds(singleNode) && !(editable && locked) && !scaleGrips);
  const typingInTable = Boolean(textEdit?.cell && single && samePath(textEdit.path, single.path));
  const linesOn = Boolean(single && singleNode?.kind === 'table' && editable && !cropping && !move && !scaleGrips && !isLocked(slide, single.path) && (!textEdit || typingInTable));

  return (
    <div className="pointer-events-none absolute inset-0 overflow-visible" data-open-artifacts-overlay>
      {hoverFrame && !gesturing && !cropping && !commenting ? <FrameBox box={hoverFrame.box} scale={s} className="border border-accent/60" /> : null}
      {hoverFrame && commenting && !commentOpen ? <FrameBox box={hoverFrame.box} scale={s} className="rounded-[2px] border-2 border-warning/80" /> : null}

      {!cropping && !cardInUse && !byEnds && frames.map((frame) => frame.picked?.line ? (
        <StrokeLine key={frame.key} line={frame.picked.line} scale={s} shift={move?.keys.includes(frame.key) ? move : undefined} />
      ) : (
        <FrameBox key={frame.key} box={shifted(frame)} scale={s} className={cn('border-accent', frames.length > 1 ? 'border' : 'border-[1.5px]', textEdit && 'border-dashed')}>
          {reshapes && single === frame && singleNode && singleNode.kind !== 'connector' && scaleGrips !== 'none' ? (
            <ResizeHandles ctx={ctx} path={frame.path} scaling={scaleGrips ?? undefined} edges={singleNode.kind === 'table' ? undefined : grabEdges(frame.box, [frame.box], s)} />
          ) : null}
          {(typingInTable ? linesOn : showHandles && !scaleGrips) && single === frame && singleNode?.kind === 'table' ? <TableAddButtons ctx={ctx} table={singleNode} path={frame.path} typing={textEdit?.cell} /> : null}
          {linesOn && single === frame && singleNode?.kind === 'table' ? <TableLines root={ctx.root} path={frame.path} table={singleNode} slideId={ctx.slideId} /> : null}
        </FrameBox>
      ))}

      {!scaleGrips && single && !cropping && !move && (byEnds || (reshapes && singleNode?.kind === 'connector')) ? <ConnectorHandles ctx={ctx} slide={slide} path={single.path} editable={reshapes} /> : null}

      {frames.length > 1 ? (
        <SelectionFrame
          ctx={ctx}
          slide={slide}
          picked={frames.flatMap((frame) => frame.picked ?? [])}
          shift={move}
          mode={!editable || textEdit || cropping || move ? 'still' : scaleGrips === null ? 'resize' : scaleGrips === 'all' && frames.length === selection.length ? 'scale' : 'still'}
        />
      ) : null}

      <MenuCellFrame ctx={ctx} slide={slide} />

      <PeerFrames ctx={ctx} slide={slide} />

      {guides ? (
        <>
          {guides.x.map((x) => (
            <div key={`x${x}`} className="absolute top-0 h-full w-px bg-danger" style={{ left: x * s }} />
          ))}
          {guides.y.map((y) => (
            <div key={`y${y}`} className="absolute left-0 h-px w-full bg-danger" style={{ top: y * s }} />
          ))}
        </>
      ) : null}

      {drop ? <DropMark drop={drop} scale={s} /> : null}

      {evenGaps?.length ? <GapMarks gaps={evenGaps} scale={s} /> : null}

      <Distances ctx={ctx} />

      {marquee ? (
        <div className="absolute border border-accent bg-accent/10" style={{ left: marquee.x * s, top: marquee.y * s, width: marquee.w * s, height: marquee.h * s }} />
      ) : null}

      {draw ? <DrawPreview scale={s} /> : null}

      {cropping && editable ? <CropLayer ctx={ctx} slide={slide} path={cropping} /> : null}

      {children}
    </div>
  );
}

/** Where a dragged child lands: its container outlined, and a bar in the place it takes. */
function DropMark({ drop: { host, slot, upright }, scale }: { drop: DropPlace; scale: number }): ReactNode {
  return (
    <>
      <div className="absolute border border-accent/60" style={{ left: host.x * scale, top: host.y * scale, width: host.w * scale, height: host.h * scale }} />
      {slot ? (
        <div
          data-open-artifacts-drop-mark
          className="absolute rounded-[1px] bg-accent/55"
          style={
            upright
              ? { left: (slot.x + slot.w / 2) * scale - 1, top: slot.y * scale, width: 2, height: slot.h * scale }
              : { left: slot.x * scale, top: (slot.y + slot.h / 2) * scale - 1, width: slot.w * scale, height: 2 }
          }
        />
      ) : null}
    </>
  );
}

/** The table cell an open context menu acts on: an inset accent outline over a faint accent fill. */
function MenuCellFrame({ ctx, slide }: { ctx: StageContext; slide: Slide }): ReactNode {
  const target = useStageGesture((g) => g.menuCell);
  const current = useView((v) => v.current);
  const tick = useStageGesture((g) => g.layoutTick);
  const [outline, setOutline] = useState<{ box: Box; cell: readonly [number, number] } | null>(null);
  useLayoutEffect(() => {
    const cell = outlinedCell(target, current, slide);
    const node = target ? nodeAt(slide, target.path) : undefined;
    const el = cell && target ? elementOf(ctx.root, target.path)?.querySelector(cellSelector(cell)) : null;
    setOutline(cell && el && node ? { box: measureBox(ctx.root, el, ctx.scale, rotationOf(node)), cell } : null);
  }, [ctx, slide, target, current, tick]);
  if (!outline) return null;
  return (
    <div data-open-artifacts-menu-cell={outline.cell.join(':')}>
      <FrameBox box={outline.box} scale={ctx.scale} className="border-2 border-accent bg-accent/10" />
    </div>
  );
}

/** A box drawn at slide coordinates (rotated with its element). */
function FrameBox({ box, scale, className, color, children }: { box: Box; scale: number; className?: string; color?: string; children?: ReactNode }): ReactNode {
  return (
    <div
      className={cn('absolute', className)}
      style={{
        borderColor: color,
        left: box.x * scale,
        top: box.y * scale,
        width: box.w * scale,
        height: box.h * scale,
        transform: box.rotation ? `rotate(${box.rotation}deg)` : undefined,
      }}
    >
      {children}
    </div>
  );
}

/**
 * The eight resize handles and the rotation handle of one element. While
 * Scale is on they scale instead (`far`: only the bottom-right one, for an
 * element in the flow that keeps its top-left).
 */
function ResizeHandles({ ctx, path, scaling, edges }: { ctx: StageContext; path: NodePath; scaling?: 'all' | 'far'; edges?: readonly Edge[] }): ReactNode {
  const handles = scaling === 'far' ? HANDLES.filter((handle) => handle.id === 'se') : HANDLES;
  return (
    <>
      {!scaling && edges ? <EdgeStrips edges={edges} onPress={(event, handle) => startResize(ctx, event, path, handle)} onFit={(handle) => sizeByContent(path, handle)} /> : null}
      {handles.map((handle) => (
        <div
          key={handle.id}
          role="presentation"
          className="pointer-events-auto absolute size-2.5 touch-none rounded-[2px] border border-accent bg-surface shadow-sm pointer-coarse:before:absolute pointer-coarse:before:-inset-2 pointer-coarse:before:content-['']"
          style={{
            left: `calc(${((handle.hx + 1) / 2) * 100}% - 5px)`,
            top: `calc(${((handle.hy + 1) / 2) * 100}% - 5px)`,
            cursor: handle.cursor,
          }}
          {...{ [scaling ? SCALE_GRIP_ATTRIBUTE : 'data-resize-handle']: handle.id }}
          // The Scale field keeps the focus while a grip is dragged.
          onMouseDown={scaling ? (event) => event.preventDefault() : undefined}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            if (scaling) {
              startScaleGrip(event, handle.id);
              return;
            }
            event.stopPropagation();
            event.preventDefault();
            startResize(ctx, event, path, handle);
          }}
        />
      ))}
      <div className="absolute left-1/2 top-0 h-5 w-px -translate-y-full bg-accent" />
      <div
        role="presentation"
        data-turn-handle=""
        title={uiText('Rotate (Shift snaps to 15\u00b0)')}
        className="pointer-events-auto absolute left-1/2 top-0 flex size-4 touch-none -translate-x-1/2 -translate-y-[calc(100%+18px)] cursor-grab items-center justify-center rounded-full border border-accent bg-surface text-accent shadow-sm"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.stopPropagation();
          event.preventDefault();
          startRotate(ctx, event, path);
        }}
      >
        <RotateCw className="size-2.5" />
      </div>
    </>
  );
}

/** How far the cell being typed in reaches below its table's box, in screen pixels, as the words make it taller. */
function useTypedCellOverflow(root: HTMLElement, path: NodePath, typing: readonly [number, number] | undefined): number {
  const [over, setOver] = useState(0);
  const at = typing && `${pathKey(path)} ${cellSelector(typing)}`;
  useLayoutEffect(() => {
    const [key, selector] = at?.split(' ') ?? [];
    const box = key === undefined ? null : elementOf(root, key);
    const cell = selector === undefined ? null : box?.querySelector(selector);
    if (!box || !cell) return setOver(0);
    const observer = new ResizeObserver(() => setOver(Math.max(0, cell.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom)));
    observer.observe(cell);
    observer.observe(box);
    return () => observer.disconnect();
  }, [root, at]);
  return over;
}

/** Double-clicking an edge lets the content decide that side again. */
function sizeByContent(path: NodePath, handle: Handle): void {
  changeCurrent(uiText('Size'), (slide) => fitContent(slide, path, handle));
}

/** "+" buttons past a selected table's right and bottom edges: add a column, add a row. */
function TableAddButtons({ ctx, table, path, typing }: { ctx: StageContext; table: TableNode; path: NodePath; typing?: readonly [number, number] }): ReactNode {
  const over = useTypedCellOverflow(ctx.root, path, typing);
  const buttons = [
    { what: 'column' as const, label: uiText('Add a column'), style: { left: 'calc(100% + 14px)', top: '50%', transform: 'translateY(-50%)' } },
    { what: 'row' as const, label: uiText('Add a row'), style: { top: `calc(100% + ${14 + over}px)`, left: '50%', transform: 'translateX(-50%)' } },
  ];
  return (
    <>
      {buttons.map(({ what, label, style }) => {
        const refusal = tableAddRefusal(table, what);
        return (
          <Tooltip key={what} label={refusal ?? label}>
            <button
              type="button"
              tabIndex={-1}
              data-open-artifacts-table-add={what}
              aria-label={label}
              aria-disabled={refusal !== null}
              className={cn(
                'pointer-events-auto absolute flex size-5 items-center justify-center rounded-full border border-accent bg-surface text-accent shadow-sm',
                refusal ? 'cursor-not-allowed opacity-50' : 'hover:bg-accent hover:text-accent-fg',
              )}
              style={style}
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.preventDefault()}
              onDoubleClick={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                if (!refusal) editTable(path, what === 'row' ? 'addRow' : 'addColumn', undefined, typing && tableTarget(ctx.slideId, path, table, typing), Boolean(typing));
              }}
            >
              <Plus className="size-3" strokeWidth={2} />
            </button>
          </Tooltip>
        );
      })}
    </>
  );
}

/** The ends of a pinned connector or line and its midpoint handle; someone who can't edit only sees the ends. */
function ConnectorHandles({ ctx, slide, path, editable }: { ctx: StageContext; slide: Slide; path: NodePath; editable: boolean }): ReactNode {
  const run = lineRun(ctx, slide, path);
  if (!run) return null;
  const { node, a, b, shaft } = run;
  const ends = node.points ? [a, b] : [];
  const [x, y] = bendHandle(a, b, node.bend);
  const canBend = editable && node.route === 'straight' && Math.hypot(a[0] - b[0], a[1] - b[1]) * ctx.scale > 30;
  return (
    <>
      <svg aria-hidden="true" className="absolute left-0 top-0 hidden size-px overflow-visible forced-colors:block">
        <path d={shaft} transform={`scale(${ctx.scale})`} vectorEffect="non-scaling-stroke" className="fill-none stroke-[Highlight] stroke-1" />
      </svg>
      {canBend ? (
        <div
          role="presentation"
          title={node.bend ? uiText('Drag to bend or double-click to straighten') : uiText('Drag to bend')}
          data-bend-handle
          className="pointer-events-auto absolute size-2.5 rotate-45 cursor-move touch-none rounded-[2px] border border-surface bg-accent shadow-sm"
          style={{ left: x * ctx.scale - 5, top: y * ctx.scale - 5 }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.stopPropagation();
            event.preventDefault();
            startBend(ctx, event, path);
          }}
          onDoubleClick={(event) => {
            event.stopPropagation();
            if (node.bend) straighten(ctx, path);
          }}
        />
      ) : null}
      {ends.map((end, i) => (
        <div
          key={i}
          role="presentation"
          title={!editable ? undefined : i === 0 ? uiText('Start') : uiText('End')}
          data-connector-end={i}
          className={cn('absolute size-3 rounded-full border-2 border-accent shadow-sm', editable && 'pointer-events-auto cursor-move', (i ? node.endTarget : node.startTarget) ? 'bg-accent' : 'bg-surface')}
          style={{ left: end[0] * ctx.scale - 6, top: end[1] * ctx.scale - 6 }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.stopPropagation();
            event.preventDefault();
            startConnectorEnd(ctx, event, path, i as 0 | 1);
          }}
        />
      ))}
    </>
  );
}

/** The element being drawn by a draw tool. */
function DrawPreview({ scale }: { scale: number }): ReactNode {
  const draw = useStageGesture((s) => s.draw);
  if (!draw) return null;
  if (draw.tool === 'line' || draw.tool === 'connector') {
    return (
      <svg className="absolute inset-0 size-full overflow-visible">
        <line x1={draw.from.x * scale} y1={draw.from.y * scale} x2={draw.to.x * scale} y2={draw.to.y * scale} stroke="var(--color-accent)" strokeWidth={2} strokeDasharray="6 4" />
      </svg>
    );
  }
  const r = rectFromPoints(draw.from, draw.to);
  return (
    <div
      className={cn('absolute border-2 border-dashed border-accent bg-accent/5', draw.tool === 'ellipse' && 'rounded-full', draw.tool === 'rounded' && 'rounded-xl')}
      style={{ left: r.x * scale, top: r.y * scale, width: r.w * scale, height: r.h * scale }}
    />
  );
}

/** Other people's (and the agent's) selections on this slide. */
function PeerFrames({ ctx, slide }: { ctx: StageContext; slide: Slide }): ReactNode {
  const peers = usePeersBySlide().get(ctx.slideId);
  const tick = useStageGesture((s) => s.layoutTick);
  const [frames, setFrames] = useState<{ id: string; name: string; color: string; box: Box }[]>([]);
  const wanted = useMemo(() => (peers ?? []).flatMap(peer => {
    const context = peer.state;
    if (!context || context.mode !== 'edit' || context.slideId !== ctx.slideId) return [];
    return [...new Set(context.selected)].flatMap(entry => {
      const address = resolveContextId(slide, entry);
      return address ? [{ peer, context, entry, ...address }] : [];
    });
  }), [peers, slide, ctx.slideId]);
  useLayoutEffect(() => {
    setFrames(wanted.flatMap(({ peer, context, entry, path, cell }) => {
      const node = nodeAt(slide, path);
      const el = elementOf(ctx.root, path);
      if (!node || !el) return [];
      const measure = (target: Element) => measureBox(ctx.root, target, ctx.scale, rotationOf(node));
      const cells = node.kind !== 'table' ? [] : cell ? [cell] : [
        ...(context.rows ?? []).flatMap(row => node.rows[Number(row)]?.cells.map((_, c) => [Number(row), c] as const) ?? []),
        ...(context.cols ?? []).flatMap(col => node.rows.map((_, r) => [r, Number(col)] as const)),
      ];
      const boxes = cells.length ? cells.flatMap(position => {
        const target = el.querySelector(cellSelector(position));
        return target ? [measure(target)] : [];
      }) : [measure(el)];
      return boxes.map((box, i) => ({ id: `${peer.id}:${entry}:${i}`, name: i === 0 ? peer.name : '', color: peer.color, box }));
    }));
  }, [ctx, slide, wanted, tick]);
  return (
    <>
      {frames.map(frame => (
        <FrameBox key={frame.id} box={frame.box} scale={ctx.scale} className="pointer-events-none border-2" color={frame.color}>
          {frame.name && (
            <span data-peer-selection="" aria-hidden="true"
              className="absolute -top-5 left-0 max-w-40 truncate rounded px-1 text-[10px] font-medium leading-4 text-white"
              style={{ backgroundColor: frame.color }}>{frame.name}</span>
          )}
        </FrameBox>
      ))}
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Crop                                                                        */
/* -------------------------------------------------------------------------- */

/** Cursors of the crop handles. */
const CROP_CURSORS: Record<CropEdge, string> = {
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize',
};

/** Names of the crop handles. */
const CROP_LABELS: Record<CropEdge, string> = {
  n: uiText('top edge'),
  s: uiText('bottom edge'),
  e: uiText('right edge'),
  w: uiText('left edge'),
  ne: uiText('top right'),
  nw: uiText('top left'),
  se: uiText('bottom right'),
  sw: uiText('bottom left'),
};

/**
 * The crop frame: the whole picture ghosted, a pan area, side and corner
 * handles that move the frame's edges, and the crop bar.
 */
function CropLayer({ ctx, slide, path }: { ctx: StageContext; slide: Slide; path: NodePath }): ReactNode {
  const node = nodeAt(slide, path);
  const tick = useStageGesture((s) => s.layoutTick);
  const relayout = useStageGesture((s) => s.relayout);
  const edit = useCrop(s => s.session);
  const [layout, setLayout] = useState<{ box: Box; toolX: number; toolY: number; width: number } | null>(null);
  const pan = useRef<HTMLDivElement>(null);
  const picture = useShownPicture(node?.kind === 'image' ? node.src : undefined, slide, resolveSrc);

  useLayoutEffect(() => {
    const el = elementOf(ctx.root, path);
    const stage = ctx.root.closest('[data-open-artifacts-stage]');
    if (!el || !stage || node?.kind !== 'image') return;
    const measure = (): void => {
      const box = measureBox(ctx.root, el, ctx.scale, rotationOf(node));
      const panel = stage.getBoundingClientRect();
      const page = ctx.root.getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      const width = Math.max(180, Math.min(288, panel.width - 16));
      const left = Math.max(panel.x + 8, Math.min(panel.right - width - 8, bounds.x + (bounds.width - width) / 2));
      const below = bounds.bottom + 20;
      const top = below + 52 < panel.bottom ? below : Math.max(panel.y + 8, Math.min(bounds.y - 64, panel.bottom - 56));
      setLayout({
        box: { ...box, x: box.x + el.clientLeft, y: box.y + el.clientTop, w: el.clientWidth, h: el.clientHeight },
        toolX: left - page.x, toolY: top - page.y, width,
      });
    };
    measure();
    stage.addEventListener('scroll', measure);
    const img = el.querySelector('img');
    img?.addEventListener('load', relayout);
    return () => {
      stage.removeEventListener('scroll', measure);
      img?.removeEventListener('load', relayout);
    };
  }, [ctx, path, tick, node, relayout]);
  useLayoutEffect(() => { pan.current?.focus({ preventScroll: true }); }, [!!layout]);
  if (!edit || !layout || node?.kind !== 'image' || !node.src) return null;
  const { box } = layout;
  const { crop, window } = edit.live;
  const image = pictureRect(window, edit.natural, crop);
  const mirror = node.video ? undefined : pictureFlipScale(node.flip);
  const off = handleState(slide, path);
  const s = ctx.scale;
  const help = off
    ? uiText('Arrow keys move the picture. Plus and minus zoom. Drag an edge or focus it and use the arrow keys. Press Enter to finish.')
    : uiText('Arrow keys move the picture. Plus and minus zoom. Press Enter to finish.');
  return (
    <div data-picture-crop>
      <div
        className="absolute"
        style={{ left: box.x * s, top: box.y * s, width: box.w * s, height: box.h * s, transform: `rotate(${box.rotation}deg)` }}
      >
        <img
          src={picture} alt="" draggable={false}
          className="absolute max-w-none opacity-35"
          style={{ left: image.x * s, top: image.y * s, width: image.w * s, height: image.h * s, transform: mirror && `scale(${mirror})` }}
        />
        <div
          ref={pan}
          data-crop-pan={box.rotation}
          role="group"
          aria-label={uiText('Crop picture')}
          aria-description={help}
          tabIndex={0}
          title={uiText('Drag the picture to reposition it')}
          className="pointer-events-auto absolute inset-0 touch-none cursor-move outline-2 outline-accent"
          onPointerDown={e => cropDrag(e, box.rotation)}
          onDoubleClick={e => { e.stopPropagation(); finishCrop(); }}
        >
          <span className="sr-only" role="status">{help}</span>
        </div>
        {off && CROP_EDGES.map(edge => {
          const fx = edge.includes('w') ? 0 : edge.includes('e') ? 1 : .5;
          const fy = edge.includes('n') ? 0 : edge.includes('s') ? 1 : .5;
          return (
            <button
              key={edge} type="button" data-crop-edge={edge}
              aria-label={uiFormat`Crop ${CROP_LABELS[edge]}`}
              title={off[edge] ?? uiFormat`Drag to crop the ${CROP_LABELS[edge]}`}
              aria-disabled={!!off[edge]} tabIndex={off[edge] ? -1 : 0}
              className="pointer-events-auto absolute grid size-5 -translate-x-1/2 -translate-y-1/2 touch-none place-items-center rounded-sm focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:size-11"
              style={{ left: `${fx * 100}%`, top: `${fy * 100}%`, cursor: off[edge] ? 'not-allowed' : CROP_CURSORS[edge] }}
              onPointerDown={e => {
                if (!off[edge]) cropDrag(e, box.rotation, edge);
                else { e.preventDefault(); e.stopPropagation(); }
              }}
            >
              <span className={cn('block rounded-xs border-2 border-white bg-accent shadow-control', off[edge] && 'opacity-40',
                edge.length === 2 ? 'size-3' : fx === .5 ? 'h-2 w-4' : 'h-4 w-2')} />
            </button>
          );
        })}
      </div>
      <div
        data-crop-actions
        className="pointer-events-auto absolute flex items-center gap-2 rounded-control border border-line bg-surface px-2 py-1 shadow-popup"
        style={{ left: layout.toolX, top: layout.toolY, width: layout.width }}
        onPointerDown={event => event.stopPropagation()}
      >
        <span className="text-xs text-fg-muted">{Math.round(crop.zoom * 100)}%</span>
        <div className="min-w-0 flex-1">
          <SliderInput aria-label={uiText('Crop zoom')} value={crop.zoom} min={1} max={Math.max(5, crop.zoom)} step={.05} onChange={zoomPicture} onCommit={() => pan.current?.focus({ preventScroll: true })} />
        </div>
        <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={resetPicture} aria-label={uiText('Reset crop')} />
        <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} title={uiText('Finish cropping (Enter)')} onClick={() => finishCrop()}>{uiText('Done')}</Button>
      </div>
    </div>
  );
}

/** True when `path` is `selection` or inside it. */
export function withinSelection(selection: readonly NodePath[], path: NodePath): boolean {
  return selection.some((p) => samePath(p, path) || isAncestorPath(p, path));
}
