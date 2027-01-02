/**
 * The resize handles of selected elements and of several canvas objects:
 * what they surround, and the drag that follows one.
 */

import type { Guide } from '@openartifactsai/canvas-engine';
import type { Canvas, Rect } from '@openartifactsai/design-core';
import { attributeValue, elementChildren, elementPath, resolveElement, styleMap, type HtmlElement, type TemplateModel } from '@openartifactsai/dc';

import { elementBox, elementsDragKeeps, resizeElements, uniformScale, type DragModifiers, type ElementBox } from '../lib/element-resize.ts';
import { snapTargets, type SnapTargets } from '../lib/draw-snap.ts';
import { lineElement } from '../lib/line-element.ts';
import { lockMark, isElementLocked } from '../lib/locks.ts';
import { rotatedNoteBounds } from '../lib/notes.ts';
import type { Address } from '../lib/ops.ts';
import { rootElementOf } from '../lib/page-fill.ts';
import { objectMembers, objectsDragKeeps, resizeObjects, snappedDrag, unionOf, type Handle, type ObjectMember } from '../lib/resize-rect.ts';
import { noteRect } from '../lib/scene.ts';
import type { Selection } from '../lib/selection.ts';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { templateOf } from './agent.ts';
import { edit } from './commands.ts';
import { boardApi } from './frames.ts';
import { measuredNoteSize } from './note-metrics.ts';
import { shownBoards, shownNotes } from './prototype.ts';

interface ElementMember {
  tid: number;
  element: HtmlElement;
  address: Address;
  box: ElementBox;
}

interface ElementSet {
  kind: 'elements';
  board: string;
  model: TemplateModel;
  members: ElementMember[];
  /** Around the members, in artboard px. */
  rect: Rect;
}

interface ObjectSet {
  kind: 'objects';
  members: ObjectMember[];
  /** Around the members, on the canvas. */
  rect: Rect;
}

export type ResizeSet = ElementSet | ObjectSet;

const lockedAt = (element: HtmlElement): boolean => {
  if (isElementLocked(element)) return true;
  for (let up = element.parent; up; up = up.parent) if (lockMark(up) === 'locked') return true;
  return false;
};

/** One selected element with its measurements; `null` when it cannot be resized or moved by handles. */
function measure(board: string, model: TemplateModel, element: HtmlElement, address: Address): ElementMember | null {
  const api = boardApi(board);
  const tid = model.tidOf.get(element);
  if (!api || tid === undefined) return null;
  if (element === rootElementOf(model) || lineElement(model, element)) return null;
  // One template element drawn several times would change them all.
  if ((api.rects([tid])[tid]?.length ?? 0) !== 1) return null;
  const inspection = api.inspect(tid);
  if (!inspection || !(inspection.rect.width > 0 && inspection.rect.height > 0)) return null;
  const ancestors: Record<string, string>[] = [];
  for (let up = element.parent; up; up = up.parent) {
    const computed = api.inspect(model.tidOf.get(up)!)?.computed;
    if (computed) ancestors.push(computed);
  }
  const scale = uniformScale(ancestors);
  if (scale === null) return null;
  const { x, y, width: w, height: h } = inspection.rect;
  const box = elementBox({
    model,
    element,
    inline: styleMap(attributeValue(element, 'style') ?? ''),
    computed: inspection.computed,
    rect: { x, y, w, h },
    parentDisplay: inspection.parentDisplay,
    parentDirection: inspection.parentDirection,
    scale,
  });
  return { tid, element, address, box };
}

function elementSet(selection: Extract<Selection, { kind: 'elements' }>): ElementSet | null {
  const { board } = selection;
  const doc = useDocument.getState();
  const source = doc.boards[board]?.source;
  const entry = doc.canvas.boards[board];
  if (!source || !entry || entry.locked) return null;
  const model = templateOf(source);
  const picked = selection.items.map((item) => resolveElement(model, item.tid, item.path)).filter((element): element is HtmlElement => Boolean(element));
  const free = picked.filter((element) => !lockedAt(element) && !picked.some((other) => other !== element && other.start <= element.start && element.end <= other.end));
  const members: ElementMember[] = [];
  for (const element of free) {
    const member = measure(board, model, element, { tid: model.tidOf.get(element)!, path: elementPath(model, element) });
    if (!member) return null;
    members.push(member);
  }
  if (!members.length) return null;
  if (selection.items.length === 1 ? !members[0]!.box.resizable || members[0]!.box.turned : !members.some(({ box }) => box.movable || box.resizable)) return null;
  return { kind: 'elements', board, model, members, rect: unionOf(members.map(({ box }) => box.rect)) };
}

/** What the selection's handles surround; `null` when it has none of these (a single canvas object has its own). */
export function resizeSet(selection: Selection): ResizeSet | null {
  if (selection.kind === 'elements') return elementSet(selection);
  if (selection.kind !== 'objects' || selection.boards.length + selection.notes.length < 2) return null;
  const members = objectMembers(useDocument.getState().canvas, selection.boards, selection.notes, measuredNoteSize);
  return members.length ? { kind: 'objects', members, rect: unionOf(members.map((member) => member.bounds)) } : null;
}

export interface ResizeDrag {
  /**
   * Resizes by `dx`, `dy` from where the drag started (canvas px), snapping
   * within `reach`; returns the guides to show.
   */
  step(dx: number, dy: number, keys: DragModifiers, reach: number | null): Guide[];
  end(): void;
  cancel(): void;
}

/** The boxes an element drag snaps to: the parents and siblings of what is dragged. */
function elementTargets(set: ElementSet): SnapTargets {
  const dragged = new Set(set.members.map((member) => member.element));
  const tids = new Set<number>();
  for (const { element } of set.members) {
    for (const near of [element.parent, ...elementChildren(element.parent ?? set.model.nodes)]) {
      const tid = near && !dragged.has(near) ? set.model.tidOf.get(near) : undefined;
      if (tid !== undefined) tids.add(tid);
    }
  }
  const found = boardApi(set.board)?.rects([...tids]) ?? {};
  return snapTargets([...tids].flatMap((tid) => {
    const rect = found[tid]?.[0];
    return rect && rect.width > 0 && rect.height > 0 ? [{ x: rect.x, y: rect.y, w: rect.width, h: rect.height }] : [];
  }));
}

/** Guides are drawn on the canvas; an artboard's own start at its corner. */
const onCanvas = (guides: Guide[], at: { x: number; y: number }): Guide[] =>
  guides.map((guide) => (guide.vertical ? { ...guide, at: guide.at + at.x, from: guide.from + at.y, to: guide.to + at.y } : { ...guide, at: guide.at + at.y, from: guide.from + at.x, to: guide.to + at.x }));

let drags = 0;

function elementDrag(set: ElementSet, handle: Handle): ResizeDrag {
  const { board, members, rect } = set;
  const boxes = members.map((member) => member.box);
  const inline = members.map((member) => styleMap(attributeValue(member.element, 'style') ?? ''));
  const written = members.map(() => new Set<string>());
  const targets = elementTargets(set);
  const entry = useDocument.getState().canvas.boards[board]!;
  const key = `resize-element:${++drags}`;
  let differs = false;

  const revert = () => {
    const doc = useDocument.getState();
    const last = doc.undo[doc.undo.length - 1];
    if (last?.scope === 'board' && last.key === key) doc.undoLast();
  };
  return {
    step(dx, dy, keys, reach) {
      const snap = snappedDrag(rect, handle, dx, dy, elementsDragKeeps(boxes, handle, keys), targets, reach);
      const patches = resizeElements(boxes, handle, snap.dx, snap.dy, keys);
      differs = patches.some((patch) => Object.keys(patch).length > 0);
      const edits = patches.flatMap((patch, i) => {
        // What an earlier step wrote and this one does not goes back to how it was.
        const full: Record<string, string | null> = { ...patch };
        for (const name of written[i]!) full[name] ??= inline[i]![name] ?? null;
        for (const name of Object.keys(patch)) written[i]!.add(name);
        return Object.keys(full).length ? [{ target: members[i]!.address, patch: full }] : [];
      });
      if (edits.length) edit(board, { kind: 'styles', edits }, { coalesce: key });
      return onCanvas(snap.guides, entry);
    },
    end() {
      if (!differs) revert();
    },
    cancel: revert,
  };
}

function objectDrag(set: ObjectSet, handle: Handle): ResizeDrag {
  const doc = useDocument.getState();
  const base: Canvas = doc.canvas;
  const { members, rect } = set;
  const dragged = new Set(members.map((member) => member.id));
  const page = useView.getState().page;
  const targets = snapTargets([
    ...shownBoards(base, page).filter((path) => !dragged.has(path)).map((path) => base.boards[path]!),
    ...shownNotes(base, page).filter((id) => !dragged.has(id)).map((id) => rotatedNoteBounds(base.notes[id]!, noteRect(base.notes[id]!, measuredNoteSize(id)))),
  ]);
  doc.beginGesture();
  return {
    step(dx, dy, keys, reach) {
      const snap = snappedDrag(rect, handle, dx, dy, objectsDragKeeps(base, members, handle, keys), targets, reach);
      useDocument.getState().updateCanvas(() => resizeObjects(base, members, handle, snap.dx, snap.dy, keys));
      return snap.guides;
    },
    end: () => useDocument.getState().endGesture(),
    cancel: () => {
      useDocument.getState().updateCanvas(() => base);
      useDocument.getState().endGesture();
    },
  };
}

export function startResize(set: ResizeSet, handle: Handle): ResizeDrag {
  return set.kind === 'elements' ? elementDrag(set, handle) : objectDrag(set, handle);
}
