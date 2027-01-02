/**
 * A drag that changes the order of a row, a column or a grid. The stage
 * draws the order the drop would leave, so the siblings make room as the
 * drag goes on, while the dragged elements stay under the pointer.
 */

import { isLocked, isPinned, nodeAt, rotationOf, type NodePath, type Rect, type Slide } from '@openartifactsai/slides-core';
import { flushSync } from 'react-dom';
import { ownShift, reorderedBy, STRAY, withFlowOrder, type FlowKind, type Point } from '../../lib/flow-reorder.ts';
import { elementOf, measure, unionRect } from './geometry.ts';
import type { StageContext } from './gestures.ts';
import { useStageGesture } from './store.ts';

export interface FlowDragging {
  /** Draws the order a drop would leave after `travel`; false (and nothing drawn) when it would reorder nothing. */
  follow(travel: Point): boolean;
  /** Goes back to the stored order. */
  stop(): void;
  /** The change a drop makes now, and where the dragged elements end up; null when it reorders nothing. */
  landing(): { edit: (slide: Slide) => Slide; paths: NodePath[] } | null;
}

const within = (box: Rect, at: Point): boolean => at.x >= box.x && at.x <= box.x + box.w && at.y >= box.y && at.y <= box.y + box.h;

/** How the browser lays out a container's children, and from which side. */
function layoutOf(el: Element): { kind: FlowKind; reversed: { x: boolean; y: boolean }; upright: boolean } {
  const style = getComputedStyle(el);
  const grid = style.display.includes('grid');
  const column = !grid && style.flexDirection.startsWith('column');
  const back = !grid && style.flexDirection.endsWith('-reverse');
  const oneColumn = grid && !style.gridTemplateColumns.includes(' ');
  return {
    kind: grid || (!column && style.flexWrap !== 'nowrap') ? 'cells' : column ? 'column' : 'row',
    reversed: { x: (style.direction === 'rtl') !== (back && !column), y: back && column },
    upright: !column && !oneColumn,
  };
}

/** Starts a reordering drag of siblings in one container, or null when they cannot change places. `press` is in slide coordinates. */
export function dragInFlow(ctx: StageContext, slide: Slide, paths: readonly NodePath[], press: Point): FlowDragging | null {
  const host = paths[0]!.slice(0, -1);
  const node = host.length ? nodeAt(slide, host) : undefined;
  if (node?.kind !== 'box' || isLocked(slide, host)) return null;
  if (paths.some((path) => path.length !== host.length + 1 || !host.every((step, i) => path[i] === step))) return null;
  const turned = host.some((_, i) => {
    const holder = nodeAt(slide, host.slice(0, i + 1))!;
    return Boolean(holder.style.transform) || rotationOf(holder) !== 0;
  });
  if (turned) return null;
  const hostEl = elementOf(ctx.root, host);
  const places = node.children.flatMap((child, i) => (isPinned(child) ? [] : [i]));
  const dragged = paths.map((path) => places.indexOf(path[host.length]!));
  if (!hostEl || dragged.includes(-1)) return null;

  const pathOf = (place: number): NodePath => [...host, places[place]!];
  const drawn = (place: number): HTMLElement | null => elementOf(ctx.root, pathOf(place));
  const measured = (): Rect[] => places.flatMap((_, place) => {
    const el = drawn(place);
    return el ? [measure(ctx.root, el, ctx.scale)] : [];
  });
  const children = places.map((i) => node.children[i]!);
  const boxes = measured();
  if (boxes.length !== children.length) return null;
  const layout = layoutOf(hostEl);
  const held = dragged.find((place) => within(boxes[place]!, press)) ?? dragged[dragged.length - 1]!;
  const stored = children.map((_, i) => i);
  const rests = boxes.map((box, i) => {
    const shift = dragged.includes(i) ? ownShift(children[i]!) : { x: 0, y: 0 };
    return { ...box, x: box.x - shift.x, y: box.y - shift.y };
  });
  let shown: { order: readonly number[]; places: readonly Rect[] } = { order: stored, places: rests };

  const edit = (order: readonly number[]) => (from: Slide): Slide => withFlowOrder(from, host, order, dragged);
  const placeOf = (child: number): number => shown.order.indexOf(child);
  const release = (): void => {
    for (const child of dragged) drawn(placeOf(child))?.style.removeProperty('translate');
  };
  const draw = (order: readonly number[] | null): void => {
    release();
    flushSync(() => useStageGesture.getState().set({ draft: order && { slideId: ctx.slideId, slide: edit(order)(slide) }, drop: null }));
    shown = order ? { order, places: measured() } : { order: stored, places: rests };
  };

  return {
    follow(travel) {
      const area = measure(ctx.root, elementOf(ctx.root, host) ?? hostEl, ctx.scale);
      const order = within(area, { x: press.x + travel.x, y: press.y + travel.y })
        ? reorderedBy({ kind: layout.kind, reversed: layout.reversed, children, boxes, shown, dragged, held, press, travel, stray: STRAY / ctx.scale })
        : null;
      if (!order) {
        if (shown.order !== stored) draw(null);
        return false;
      }
      if (order.some((child, i) => child !== shown.order[i])) draw(order);
      for (const child of dragged) {
        const slot = shown.places[placeOf(child)];
        const el = drawn(placeOf(child));
        if (slot && el) el.style.translate = `${boxes[child]!.x + travel.x - slot.x}px ${boxes[child]!.y + travel.y - slot.y}px`;
      }
      const slot = unionRect(dragged.flatMap((child) => shown.places[placeOf(child)] ?? []));
      useStageGesture.getState().set({ drop: { host: area, slot, upright: layout.upright } });
      return true;
    },
    stop() {
      if (shown.order === stored) return;
      draw(null);
    },
    landing() {
      if (shown.order === stored) return null;
      release();
      return { edit: edit(shown.order), paths: dragged.map((child) => pathOf(placeOf(child))) };
    },
  };
}
