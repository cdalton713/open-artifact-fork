import {
  applyResizeDrag,
  boxCenter,
  carriedArrowEnds,
  elementBounds,
  elementLayoutBox,
  elementPlainText,
  elementTurn,
  isRotatableElement,
  moveElements,
  smallestTextScale,
  unionBounds,
  withElementGroups,
  withElementTurn,
  type BoardElement,
  type Box,
  type ElementId,
  type ElementMeasures,
} from '@openartifactsai/whiteboard-core';
import { RESIZE_FITTING } from '../selection/resize-fitting.ts';
import { acceptsPhoto, matchTableStyle } from './paste-style.ts';

function frameOf(items: BoardElement[], sizes?: ElementMeasures): Box {
  if (items.length === 1) return elementLayoutBox(items[0], sizes)!;
  return unionBounds(items.map((item) => elementBounds(item, sizes)!))!;
}

function memberBox(item: BoardElement, sizes: ElementMeasures): Box {
  const box = elementLayoutBox(item, sizes)!;
  return item.type === 'stroke' ? { ...box, x: item.x, y: item.y } : box;
}

function matchFrame(items: BoardElement[], frame: Box, room: Box, stretch: boolean): Box {
  if (stretch) return { ...frame, w: room.w, h: room.h };
  let min = 0;
  let max = Math.min(room.w / frame.w, room.h / frame.h);
  for (const item of items) {
    if (item.type === 'sticker') continue;
    if (item.type !== 'link' && item.type !== 'timer' && !elementPlainText(item).trim()) continue;
    max = Math.min(max, 1);
    if (items.length > 1) min = Math.max(min, item.type === 'shape' ? smallestTextScale(item, item) : 1);
  }
  const factor = Math.max(min, max);
  return { ...frame, w: frame.w * factor, h: frame.h * factor };
}

export interface PastePlacement {
  items: BoardElement[];
  selected: Set<ElementId>;
  sizes: ElementMeasures;
  target: BoardElement[];
  groups: string[];
}

export function placeCopy({ items, selected, sizes, target, groups }: PastePlacement): BoardElement[] {
  const top = (el: BoardElement) => selected.has(el.id) && el.type !== 'arrow';
  const incoming = items.filter(top);
  if (!incoming.length) return [];
  const old = target.filter((el) => el.type !== 'arrow');
  const source = incoming.length === 1 ? incoming[0] : undefined;
  const destination = old.length === 1 ? old[0] : undefined;
  const turns = source && isRotatableElement(source);
  const room = destination && !turns ? elementBounds(destination, sizes)! : frameOf(old, sizes);
  const prepared = items.map((item) => {
    if (item !== source) return item;
    if (item.type === 'table' && destination?.type === 'table') return matchTableStyle(item, destination);
    return turns ? withElementTurn(item, 0) : item;
  });
  const boxes = prepared.filter(top);
  const members = new Map(boxes.map((item) => [item.id, memberBox(item, sizes)]));
  const all = new Set(items.map((item) => item.id));
  const start = members.size === 1 ? members.get(boxes[0].id)! : frameOf(boxes, sizes);
  const shape = destination?.type === 'shape' && !destination.text.trim() && ['rect', 'rounded'].includes(destination.kind);
  const stretch = source?.type === 'html' || (source?.type === 'link' && !!source.preview) ||
    !!(shape && source && acceptsPhoto(source));
  const horizontal = source?.type === 'text' || source?.type === 'table';
  const requested = horizontal ? { ...start, w: room.w } : matchFrame(boxes, start, room, stretch);
  const scaled = applyResizeDrag(prepared, {
    before: { elements: prepared }, start, members, freeEnds: carriedArrowEnds(prepared, all, []),
    edge: { x: 'right', y: horizontal ? null : 'bottom' },
  }, requested, RESIZE_FITTING);
  const measured = !horizontal && !stretch && requested.w === start.w ? sizes : undefined;
  const box = frameOf(scaled.filter(top), measured);
  const align = source?.type === 'table' ? (b: Box) => b : boxCenter;
  const offset = align(room);
  const origin = align(box);
  const moved = moveElements({ elements: scaled }, all, offset.x - origin.x, offset.y - origin.y);
  return moved.elements.map((item) => {
    if (!selected.has(item.id)) return item;
    const placed = turns && item.id === source.id ? withElementTurn(item, elementTurn(destination)) : item;
    return groups.length ? withElementGroups(placed, (placed.groups ?? []).concat(groups)) : placed;
  });
}
