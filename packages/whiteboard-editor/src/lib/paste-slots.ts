/** One paste may fill several independent positions in a selection. */
import {
  arrowEndIds,
  canonicalValuesEqual,
  estimateTextBlockSize,
  findArrowSide,
  hasBlankText,
  isBoxElement,
  isElementLocked,
  isPastingCutItems,
  layoutBoxResolver,
  liftArrow,
  measureTextBlock,
  pasteElements,
  ridesHost,
  selectionGroupCells,
  setArrowEnds,
  stickersForPaste,
  textOrPlaceholder,
  topLevelSelectedIds,
  wouldExceedElementLimit,
  type ArrowElement,
  type BoardContent,
  type BoardElement,
  type CopiedLinkBoards,
  type ElementId,
  type ElementMeasure,
  type ElementMeasures,
  type ElementsById,
  type PastedCut,
} from '@openartifactsai/whiteboard-core';
import { placeCopy } from './paste-fit.ts';
import { acceptsWords, pastedDetail } from './paste-style.ts';

export type PasteSlots = BoardElement[][];

export function hasPasteBody(items: readonly BoardElement[]): boolean {
  return items.every(item => item.type !== 'container') && items.some(item => item.type !== 'arrow');
}

export function selectionHasWords(items: readonly BoardElement[]): boolean {
  return items.some(item => acceptsWords(item) && (item.type !== 'shape' || !hasBlankText(item)));
}

export function slotsFor(items: readonly BoardElement[], picked: ReadonlySet<ElementId>, sizes?: ElementMeasures): PasteSlots {
  const index = new Map(items.map(item => [item.id, item]));
  const cells = selectionGroupCells(items, topLevelSelectedIds(items, picked, sizes));
  return cells.map(cell => cell.ids.map(id => index.get(id)!))
    .filter(cell => hasPasteBody(cell) && !cell.some(isElementLocked));
}

/** A media read can outlast edits by another participant or a regroup. */
export function slotsStillOpen(snapshot: PasteSlots, items: readonly BoardElement[], editing?: ElementId, sizes?: ElementMeasures): PasteSlots {
  const before = new Map(snapshot.map(group => [group[0].id, group]));
  const picked = new Set(snapshot.flat().map(item => item.id));
  return slotsFor(items, picked, sizes).filter(group =>
    group.every(item => item.id !== editing) && canonicalValuesEqual(group, before.get(group[0].id)),
  );
}

function alias(item: BoardElement, old: ElementId, id: ElementId): BoardElement {
  if (item.id === old) return { ...item, id };
  if (item.type === 'arrow') {
    return { ...item, from: item.from === old ? id : item.from, to: item.to === old ? id : item.to };
  }
  if (!ridesHost(item)) return item;
  if (item.on?.[0] === old) {
    const [, ...offset] = item.on;
    item = { ...item, on: [id, ...offset] };
  }
  if (item.type === 'sticker' && item.cell?.[0] === old) {
    const [, ...row] = item.cell;
    return { ...item, cell: [id, ...row] };
  }
  return item;
}

function redirect(
  arrow: ArrowElement, gone: Set<ElementId>, attach: ElementId | undefined, index: ElementsById, sizes: ElementMeasures,
): ArrowElement | undefined {
  if (!arrowEndIds(arrow).some(id => gone.has(id))) return arrow;
  const loose = attach ? undefined : liftArrow(arrow, index, layoutBoxResolver(sizes));
  if (!attach && !loose) return;
  const change = (key: 'from' | 'to') => {
    const id = arrow[key];
    if (typeof id !== 'string' || !gone.has(id)) return;
    if (loose) return { end: loose[key] };
    return { end: attach!, side: findArrowSide(key === 'from' ? arrow.fromSide : arrow.toSide) };
  };
  return setArrowEnds(arrow, { from: change('from'), to: change('to') });
}

function singleBody(items: BoardElement[], picked?: Set<ElementId>): BoardElement | undefined {
  const bodies = items.filter(item => item.type !== 'arrow' && (!picked || picked.has(item.id)));
  return bodies.length === 1 ? bodies[0] : undefined;
}

interface Insert {
  elements: BoardElement[];
  ids: ElementId[];
}

export function fitIntoSlot(
  board: BoardElement[], slot: BoardElement[], copies: BoardElement[], sizes: ElementMeasures, author: string | null,
): Insert | undefined {
  const picked = topLevelSelectedIds(copies, new Set(copies.map(item => item.id)), sizes);
  const incoming = singleBody(copies, picked);
  const index = new Map(board.map(item => [item.id, item]));
  const joined = copies.filter((item): item is ArrowElement => item.type === 'arrow' && arrowEndIds(item).some(id => index.has(id)));
  if (incoming && copies.length === joined.length + 1) {
    const field = pastedDetail(incoming, slot, board, author, sizes);
    if (field) {
      const elements = board.map(item => item.id === field.id ? field : item);
      for (const arrow of joined) {
        if (!arrowEndIds(arrow).includes(field.id)) elements.push(alias(arrow, incoming.id, field.id));
      }
      return { elements, ids: slot.map(item => item.id) };
    }
  }

  const gone = new Set(slot.map(item => item.id));
  const outside = new Set(board.flatMap(item => gone.has(item.id) ? [] : item.groups ?? []));
  const groups = slot[0].groups?.filter(key => outside.has(key)) ?? [];
  const placed = placeCopy({ items: copies, target: slot, selected: picked, groups, sizes });
  if (!placed.length) return;

  // A frame with text keeps its identity. A new picture of the same kind
  // needs its own id for the resource, as do members of a pasted group.
  const old = singleBody(slot);
  const keep = incoming && old && !incoming.groups && !/^L\d+\./.test(old.id) &&
    (old.type !== incoming.type || acceptsWords(old));
  // A cut can bring along a connection to the very frame it replaces.
  const surviving = placed.filter(item => item.type !== 'arrow' || !arrowEndIds(item).some(id => gone.has(id)));
  const batch = keep ? surviving.map(item => alias(item, incoming.id, old.id)) : surviving;
  const ids = [...picked].map(id => keep && id === incoming.id ? old.id : id);
  const roots = new Set(ids);
  const attach = batch.find(item => roots.has(item.id) && isBoxElement(item))?.id;
  const elements: BoardElement[] = [];
  for (const item of board) {
    if (item.id === slot[0].id) elements.push(...batch);
    if (gone.has(item.id)) continue;
    if (item.type === 'arrow') {
      const wire = redirect(item, gone, attach, index, sizes);
      if (wire) elements.push(wire);
    } else if (ridesHost(item) && item.on && gone.has(item.on[0])) {
      const { on, ...detached } = item;
      if (detached.type === 'sticker') delete detached.cell;
      elements.push(detached);
    } else {
      elements.push(item);
    }
  }
  return { elements, ids };
}

export interface SlotPaste {
  snapshot: PasteSlots;
  whole?: BoardContent;
  items: readonly BoardElement[];
  sizes: ElementMeasures;
  measured?: ElementMeasures;
  boards?: CopiedLinkBoards;
  cut?: ReadonlySet<ElementId>;
  left?: PastedCut;
  editing?: ElementId;
  author: { id: string | null; name: string | null };
}

/** undefined hands control back to ordinary paste. A full board must stop both paths. */
export function fillSlots(content: BoardContent, input: SlotPaste): 'full' | (Insert & { replaced: ElementId[] }) | undefined {
  if (!input.snapshot.length || !hasPasteBody(input.items)) return;
  const slots = slotsStillOpen(input.snapshot, content.elements, input.editing, input.sizes);
  if (!slots.length) return;
  if (wouldExceedElementLimit(input.whole ?? content, input.items.length * slots.length)) return 'full';

  const measured = new Map(input.measured ?? input.sizes);
  const bodies: Array<ElementMeasure | undefined> = [];
  for (const item of input.items) {
    if (item.type === 'arrow') continue;
    if (item.type === 'text' && !measured.has(item.id)) {
      const text = textOrPlaceholder(item);
      measured.set(item.id, item.wrap ? estimateTextBlockSize(text, item.size, item.wrap) : measureTextBlock(text, item.size));
    }
    bodies.push(measured.get(item.id));
  }
  const cut = input.snapshot.length === 1 ? input.cut : undefined;
  const move = isPastingCutItems(input.items, cut, content.elements);
  const items = stickersForPaste(input.items, cut, content.elements, input.author.id, measured);
  const sizes = new Map(input.sizes);
  const replaced: ElementId[] = [];
  const result: Insert = { elements: content.elements, ids: [] };
  for (const slot of slots) {
    const pasted = pasteElements(content, items, 0, 0, move, input.boards, move ? input.left : undefined);
    const copies = pasted.content.elements.slice(content.elements.length);
    bodies.forEach((size, i) => {
      if (size && copies[i]) sizes.set(copies[i].id, size);
    });
    const next = fitIntoSlot(result.elements, slot, copies, sizes, input.author.name);
    if (next) {
      replaced.push(...slot.map(item => item.id));
      result.ids.push(...next.ids);
      result.elements = next.elements;
    }
  }
  return { ...result, replaced };
}
