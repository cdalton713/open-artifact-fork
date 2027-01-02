/** The box around several picked elements, with the handles that resize or scale them together. */

import { useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { nodeAt, pathKey, samePath, type Slide } from '@openartifactsai/slides-core';
import { cn, Tooltip } from '@openartifactsai/ui';
import { checkMultiResize, memberBounds, memberSpan, selectionKeepsRatio, type ResizeMember } from '../../lib/multi-resize.ts';
import { grabEdges, handlesFor, isSmall, STRIP, type Edge } from '../../lib/selection-frame.ts';
import { SCALE_GRIP_ATTRIBUTE, startScaleGrip } from '../../services/scale.ts';
import { HANDLES, unionRect, type Handle } from './geometry.ts';
import { pickAt, pressOf, startMove, startMultiResize, type StageContext } from './gestures.ts';
import { lineData, type StageLine } from './member-line.ts';

/** A picked line, drawn over along its length instead of boxed. */
export function StrokeLine({ line, scale, shift }: { line: StageLine; scale: number; shift?: { dx: number; dy: number } }): ReactNode {
  return (
    <svg className="absolute inset-0 size-full overflow-visible" data-selected-line>
      <path d={lineData(line, scale)} fill="none" stroke="var(--color-accent)" strokeWidth={1} transform={shift ? `translate(${shift.dx * scale} ${shift.dy * scale})` : undefined} />
    </svg>
  );
}

/** Takes hold of a box anywhere along its edges, under its handles. */
export function EdgeStrips({ edges, onPress, onFit }: { edges: readonly Edge[]; onPress: (event: ReactPointerEvent, handle: Handle) => void; onFit?: (handle: Handle) => void }): ReactNode {
  // The first click of a double click may be the one that picked the element, before there was a strip.
  const clicked = useRef(false);
  return HANDLES.filter((handle) => edges.some((edge) => edge === handle.id)).map((handle) => {
    const at = `calc(${handle.hx + handle.hy > 0 ? 100 : 0}% - ${STRIP / 2}px)`;
    const place = handle.hx ? { left: at, top: 0, width: STRIP, height: '100%' } : { left: 0, top: at, width: '100%', height: STRIP };
    return (
      <div
        key={handle.id}
        role="presentation"
        data-resize-edge={handle.id}
        className="pointer-events-auto absolute touch-none"
        style={{ ...place, cursor: handle.cursor }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.stopPropagation();
          event.preventDefault();
          onPress(event, handle);
        }}
        onClick={(event) => {
          clicked.current ||= event.detail === 1;
        }}
        onDoubleClick={(event) => {
          if (!clicked.current) return;
          event.stopPropagation();
          onFit?.(handle);
        }}
      />
    );
  });
}

function Grip({ handle, reason, scales, onPress }: { handle: Handle; reason?: string; scales?: boolean; onPress: (event: ReactPointerEvent) => void }): ReactNode {
  const grip = (
    <div
      role="presentation"
      data-multi-resize-handle={handle.id}
      aria-disabled={reason ? true : undefined}
      className={cn('pointer-events-auto absolute size-2.5 touch-none rounded-[2px] border border-accent bg-surface shadow-sm', reason && 'opacity-50')}
      style={{
        left: `calc(${((handle.hx + 1) / 2) * 100}% - 5px)`,
        top: `calc(${((handle.hy + 1) / 2) * 100}% - 5px)`,
        cursor: reason ? 'not-allowed' : handle.cursor,
      }}
      {...(scales ? { [SCALE_GRIP_ATTRIBUTE]: handle.id } : {})}
      // The Scale field keeps the focus while a grip is dragged.
      onMouseDown={scales ? (event) => event.preventDefault() : undefined}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        event.preventDefault();
        if (!reason) onPress(event);
      }}
    />
  );
  return reason ? <Tooltip label={reason}>{grip}</Tooltip> : grip;
}

/** A picked element as it was last measured. */
export interface PickedElement {
  member: ResizeMember;
  /** The way it runs, for a line. */
  line?: StageLine;
}

/** The frame around everything picked. `mode` says what its handles do; `still` shows none. */
export function SelectionFrame({ ctx, slide, picked, shift, mode }: {
  ctx: StageContext;
  slide: Slide;
  picked: readonly PickedElement[];
  shift: { keys: readonly string[]; dx: number; dy: number } | null;
  mode: 'resize' | 'scale' | 'still';
}): ReactNode {
  const s = ctx.scale;
  const drawn = picked.flatMap(({ member, line }) => {
    const node = nodeAt(slide, member.path);
    if (!node) return [];
    const box = memberBounds(node, member);
    const by = shift?.keys.includes(pathKey(member.path)) ? shift : { dx: 0, dy: 0 };
    return [{ path: member.path, line, box: { ...box, x: box.x + by.dx, y: box.y + by.dy }, span: memberSpan(node, member) }];
  });
  const selection = picked.map(({ member }) => member.path);
  const check = mode === 'resize' ? checkMultiResize(slide, selection, new Map(picked.map(({ member }) => [pathKey(member.path), member]))) : null;
  const box = check?.ok ? check.bounds : unionRect(drawn.map((body) => body.box));
  if (!box) return null;
  const reason = check && !check.ok && !check.locked ? check.reason : undefined;
  const edges = check?.ok && !selectionKeepsRatio(slide, check.items)
    ? grabEdges(box, drawn.map(({ line, box: body }) => (line && !line.route.quadratic ? { points: line.route.points, reach: line.reach } : body)), s)
    : [];
  const handles = mode === 'scale' ? HANDLES.filter((handle) => handle.hx && handle.hy) : check?.ok || reason ? handlesFor(HANDLES, unionRect(drawn.map((body) => body.span))!) : [];
  const start = (event: ReactPointerEvent, handle: Handle): void =>
    mode === 'scale' ? startScaleGrip(event, handle.id) : startMultiResize(ctx, event, selection, handle);
  // An edge passes over the small ones: what is pressed there is the object. A finger is too wide to tell.
  const onSmall = (event: ReactPointerEvent): boolean => {
    const at = event.pointerType === 'touch' ? null : pickAt(ctx, slide, event.clientX, event.clientY, selection, pressOf(event));
    return drawn.some(({ path, line, box: body }) => at !== null && samePath(path, at) && (line !== undefined || isSmall(body, s)));
  };
  const grab = (event: ReactPointerEvent, handle: Handle): void => (onSmall(event) ? startMove(ctx, event, selection) : start(event, handle));
  return (
    <div className="absolute outline-2 outline-accent" data-selection-frame style={{ left: box.x * s, top: box.y * s, width: box.w * s, height: box.h * s }}>
      <EdgeStrips edges={edges} onPress={grab} />
      {handles.map((handle) => <Grip key={handle.id} handle={handle} reason={reason} scales={mode === 'scale'} onPress={(event) => start(event, handle)} />)}
    </div>
  );
}
