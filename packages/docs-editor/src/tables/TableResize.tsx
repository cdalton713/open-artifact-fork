/**
 * The handle by the bottom-right corner of the table under the pointer: dragged sideways, it makes the whole table
 * narrower or wider, every column in proportion (none narrower than 48 px), up to the room beside the text, landing
 * on the text's width or that room when it comes within a few pixels of either. Let go, every column keeps its new
 * width, in one change. Shown for a table of its own with two columns or more, set at the left; only writers see it.
 */
import { Tip } from '@openartifactsai/editor-kit/react';
import { MoveHorizontal } from 'lucide-react';
import type { Node as PMNode } from 'prosemirror-model';
import { TableMap } from 'prosemirror-tables';
import type { EditorView } from 'prosemirror-view';
import { type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { useEditor } from '../editor/format.ts';
import { isTable, tableDom } from '../editor/schema.ts';
import { type DrawnCell, measureColumns, scaleColumns, snapWidth } from './fit.ts';
import { BESIDE, drawnAt, tableFrame, tableOfElement } from './place.ts';
import { releaseTableLock } from './plugin.ts';

/** The handle's box, beside the table's bottom-right corner, its square level with the bar that adds a column. */
const BOX = BESIDE + 6;

interface Hover {
  pos: number;
  left: number;
  top: number;
  width: number;
}

/** Whether the table can be resized from its corner: two columns or more, and set at the left. */
function resizable(node: PMNode): boolean {
  const align = tableDom(node.attrs)['data-align'];
  return isTable(node) && TableMap.get(node).width > 1 && (align === null || align === 'left');
}

/** Where the handle of the table at `pos` goes, from the page's top left; null when it has none. */
function placeAt(view: EditorView, pos: number): Hover | null {
  const node = view.state.doc.nodeAt(pos);
  const frame = node && resizable(node) ? tableFrame(view, pos) : null;
  if (!frame) return null;
  return { pos, left: frame.beside, top: frame.bottom, width: Math.round(frame.table.getBoundingClientRect().width) };
}

/** The table of its own under the pointer; `keep` while the pointer is on the handle. */
function tableAt(view: EditorView, x: number, y: number): number | 'keep' | null {
  const element = document.elementFromPoint(x, y);
  if (!element) return null;
  if (element.closest('[data-table-resize], [data-table-append]')) return 'keep';
  return tableOfElement(view, element);
}

/** Each column's width as drawn. */
function drawnWidths(view: EditorView, pos: number, node: PMNode): number[] | null {
  const map = TableMap.get(node);
  const seen = new Set<number>();
  const cells: DrawnCell[] = [];
  for (const offset of map.map) {
    if (seen.has(offset)) continue;
    seen.add(offset);
    const dom = view.nodeDOM(pos + 1 + offset);
    const { left, right } = map.findCell(offset);
    cells.push({ left, right, width: dom instanceof HTMLElement ? dom.getBoundingClientRect().width : null });
  }
  return measureColumns(cells, map.width);
}

/** The width of a box's content: the text, or the room a table's wrapper gives it. */
function contentWidth(element: HTMLElement): number {
  const style = getComputedStyle(element);
  return element.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
}

/**
 * Draws the table at `widths` while its handle is dragged, as it will be drawn once they are saved: every column at
 * its width, none held wider by what its cells hold (tables.css, `data-resizing`). Nothing is saved until it is let go.
 */
function drawWidths(table: HTMLTableElement, widths: readonly number[]): void {
  const cols = table.querySelectorAll<HTMLElement>(':scope > colgroup > col');
  if (cols.length !== widths.length) return;
  widths.forEach((width, index) => {
    cols[index]!.style.width = `${width}px`;
  });
  table.style.width = `${widths.reduce((all, width) => all + width, 0)}px`;
  table.style.removeProperty('min-width');
  table.setAttribute('data-resizing', '');
}

/** Every cell of the table at `pos` set to the widths of the columns it covers, in one change. */
function commitWidths(view: EditorView, pos: number, widths: readonly number[]): void {
  const node = view.state.doc.nodeAt(pos);
  if (!node || !isTable(node)) return;
  const map = TableMap.get(node);
  if (map.width !== widths.length) return;
  const tr = view.state.tr;
  const seen = new Set<number>();
  for (const offset of map.map) {
    if (seen.has(offset)) continue;
    seen.add(offset);
    const cell = node.nodeAt(offset);
    if (!cell) continue;
    const { left, right } = map.findCell(offset);
    tr.setNodeMarkup(pos + 1 + offset, undefined, { ...cell.attrs, colwidth: widths.slice(left, right) });
  }
  view.dispatch(releaseTableLock(tr));
}

export function TableResize(): ReactNode {
  const view = useEditor(hold => hold.view);
  const state = useEditor(hold => hold.state);
  const [shown, setShown] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const held = useRef(false);
  held.current = dragging;

  useEffect(() => {
    const scroller = view?.dom.closest('[data-doc-scroll]');
    if (!view || !scroller) return undefined;
    let frame = 0;
    let pointer = { x: 0, y: 0, buttons: 0 };
    const track = () => {
      frame = 0;
      if (held.current) return;
      if (pointer.buttons || !view.editable) return setShown(null);
      const next = tableAt(view, pointer.x, pointer.y);
      if (next !== 'keep') setShown(next);
    };
    const move = (event: Event) => {
      const { clientX, clientY, buttons } = event as MouseEvent;
      pointer = { x: clientX, y: clientY, buttons };
      if (!frame) frame = requestAnimationFrame(track);
    };
    const leave = () => {
      if (!held.current) setShown(null);
    };
    scroller.addEventListener('mousemove', move, { passive: true });
    scroller.addEventListener('mouseleave', leave);
    view.dom.addEventListener('keydown', leave);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener('mousemove', move);
      scroller.removeEventListener('mouseleave', leave);
      view.dom.removeEventListener('keydown', leave);
    };
  }, [view]);

  useEffect(() => setShown(null), [view]);

  if (!view || !state || shown === null || !view.editable) return null;
  const place = placeAt(view, shown);
  if (!place) return null;

  const press = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // The caret stays in the editor.
    event.preventDefault();
    const pos = place.pos;
    const node = view.state.doc.nodeAt(pos);
    const drawn = drawnAt(view, pos);
    const start = node && drawn ? drawnWidths(view, pos, node) : null;
    if (!node || !drawn || !start) return;
    const { table, wrapper } = drawn;
    const saved = {
      table: table.getAttribute('style'),
      cols: [...table.querySelectorAll<HTMLElement>(':scope > colgroup > col')].map(col => col.getAttribute('style')),
    };
    const restore = () => {
      table.removeAttribute('data-resizing');
      if (saved.table === null) table.removeAttribute('style');
      else table.setAttribute('style', saved.table);
      table.querySelectorAll<HTMLElement>(':scope > colgroup > col').forEach((col, index) => {
        const style = saved.cols[index];
        if (style == null) col.removeAttribute('style');
        else col.setAttribute('style', style);
      });
    };
    const total = start.reduce((all, width) => all + width, 0);
    // The widths a table lands on: the text's, and the room beside it, which it grows no wider than (unless it already is).
    const room = Math.floor(contentWidth(wrapper));
    const stops = [Math.floor(contentWidth(view.dom)), room];
    const widest = Math.max(room, Math.round(total));
    const originX = event.clientX;
    let widths: number[] | null = null;
    setDragging(true);
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== event.pointerId) return;
      const goal = Math.min(widest, snapWidth(total + move.clientX - originX, stops));
      widths = scaleColumns(start, goal);
      drawWidths(table, widths);
      setShown(pos);
    };
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      document.body.style.removeProperty('cursor');
      restore();
      setDragging(false);
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== event.pointerId) return;
      stop();
      if (widths && widths.some((width, index) => Math.abs(width - start[index]!) >= 1)) commitWidths(view, pos, widths);
    };
    const onCancel = () => stop();
    const onKey = (key: KeyboardEvent) => {
      if (key.key !== 'Escape') return;
      key.preventDefault();
      key.stopPropagation();
      stop();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    document.body.style.cursor = 'ew-resize';
  };

  return (
    <Tip label="Resize table" side="bottom" disabled={dragging}>
      <div
        role="slider"
        tabIndex={-1}
        aria-label="Resize table"
        aria-orientation="horizontal"
        aria-valuenow={place.width}
        aria-valuemin={0}
        aria-valuetext={`${place.width} pixels wide`}
        data-table-resize=""
        data-dragging={dragging ? '' : undefined}
        className="table-resize absolute z-20"
        style={{ left: place.left, top: place.top, width: BOX, height: BOX }}
        onPointerDown={press}
      >
        <MoveHorizontal className="size-3" strokeWidth={2} />
      </div>
    </Tip>
  );
}
