/**
 * The bars beside a table's far side and below its foot that add a column after its last one and a row after its last
 * one, the caret going into the new cell level with where the bar was clicked. The column's bar shows while the
 * pointer is in the last column, the row's while it is in the last row; only writers see them.
 */
import { announce } from '@openartifactsai/editor-kit';
import { Tip } from '@openartifactsai/editor-kit/react';
import { Plus } from 'lucide-react';
import { TableMap, cellAround } from 'prosemirror-tables';
import type { EditorView } from 'prosemirror-view';
import { type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { useEditor } from '../editor/format.ts';
import { isTable } from '../editor/schema.ts';
import { BESIDE, tableFrame, tableOfElement } from './place.ts';
import { insertAction, targetOf } from './table-menu.ts';

interface Shown {
  pos: number;
  col: boolean;
  row: boolean;
}

const same = (a: Shown | null, b: Shown | null) => a === b || (!!a && !!b && a.pos === b.pos && a.col === b.col && a.row === b.row);

/** The table under the pointer and whether the pointer is in its last column or row; `keep` while on a bar. */
function shownAt(view: EditorView, x: number, y: number): Shown | 'keep' | null {
  const element = document.elementFromPoint(x, y);
  if (!element) return null;
  if (element.closest('[data-table-append]')) return 'keep';
  const pos = tableOfElement(view, element);
  const node = pos === null ? null : view.state.doc.nodeAt(pos);
  if (pos === null || !node || !isTable(node)) return null;
  const cell = element.closest('td, th');
  if (!cell || !view.dom.contains(cell)) return 'keep';
  const $cell = cellAround(view.state.doc.resolve(view.posAtDOM(cell, 0)));
  const target = $cell ? targetOf(view.state, $cell.pos) : null;
  if (!target || target.tablePos !== pos) return null;
  const map = TableMap.get(target.table);
  const rect = map.findCell(target.cellPos - pos - 1);
  return { pos, col: rect.right === map.width, row: rect.bottom === map.height };
}

/** The row (or column) of the table at `pos` level with the pointer, by the cells of its last column (or row). */
function lineAt(view: EditorView, pos: number, kind: 'row' | 'col', at: number): number {
  const node = view.state.doc.nodeAt(pos);
  if (!node || !isTable(node)) return 0;
  const map = TableMap.get(node);
  const count = kind === 'row' ? map.height : map.width;
  for (let index = 0; index < count; index++) {
    const offset = kind === 'row' ? map.map[index * map.width + map.width - 1]! : map.map[(map.height - 1) * map.width + index]!;
    const dom = view.nodeDOM(pos + 1 + offset);
    if (!(dom instanceof HTMLElement)) continue;
    const box = dom.getBoundingClientRect();
    if (kind === 'row' ? at < box.bottom : at < box.right) return index;
  }
  return count - 1;
}

/** Adds a column after the last (or a row after the last), level with the pointer, through the table menu's own entry. */
function append(view: EditorView, pos: number, kind: 'row' | 'col', event: ReactMouseEvent): void {
  const node = view.state.doc.nodeAt(pos);
  if (!node || !isTable(node)) return;
  const map = TableMap.get(node);
  const line = lineAt(view, pos, kind === 'col' ? 'row' : 'col', kind === 'col' ? event.clientY : event.clientX);
  const index = kind === 'col' ? line * map.width + map.width - 1 : (map.height - 1) * map.width + line;
  const target = targetOf(view.state, pos + 1 + map.map[index]!);
  if (!target) return;
  const cell = { bid: (target.cell.attrs.bid as string | null) ?? null, pos: target.cellPos };
  insertAction(kind === 'col' ? 'addColumnAfter' : 'addRowAfter', cell, announce).run(view);
  view.focus();
}

export function TableAppend(): ReactNode {
  const view = useEditor(hold => hold.view);
  const state = useEditor(hold => hold.state);
  const [shown, setShown] = useState<Shown | null>(null);
  const last = useRef<Shown | null>(null);

  useEffect(() => {
    const scroller = view?.dom.closest('[data-doc-scroll]');
    if (!view || !scroller) return undefined;
    let frame = 0;
    let pointer = { x: 0, y: 0, buttons: 0 };
    const show = (next: Shown | null) => {
      if (same(next, last.current)) return;
      last.current = next;
      setShown(next);
    };
    const track = () => {
      frame = 0;
      if (pointer.buttons || !view.editable) return show(null);
      const next = shownAt(view, pointer.x, pointer.y);
      if (next !== 'keep') show(next && (next.col || next.row) ? next : null);
    };
    const move = (event: Event) => {
      const { clientX, clientY, buttons } = event as MouseEvent;
      pointer = { x: clientX, y: clientY, buttons };
      if (!frame) frame = requestAnimationFrame(track);
    };
    const leave = () => show(null);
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

  useEffect(() => {
    last.current = null;
    setShown(null);
  }, [view]);

  if (!view || !state || !shown || !view.editable) return null;
  const node = state.doc.nodeAt(shown.pos);
  const frame = node && isTable(node) ? tableFrame(view, shown.pos) : null;
  if (!frame) return null;

  const bar = (kind: 'row' | 'col') => {
    const label = kind === 'col' ? 'Add column' : 'Add row';
    const style =
      kind === 'col'
        ? { left: frame.beside, top: frame.top, width: BESIDE, height: frame.bottom - frame.top }
        : { left: frame.left, top: frame.bottom, width: frame.right - frame.left, height: BESIDE };
    return (
      <Tip key={kind} label={label} side={kind === 'col' ? 'right' : 'bottom'}>
        <button
          type="button"
          tabIndex={-1}
          aria-label={label}
          data-table-append={kind}
          className="table-append absolute z-20"
          style={style}
          // The caret stays in the editor until the new cell takes it.
          onMouseDown={event => event.preventDefault()}
          onClick={event => append(view, shown.pos, kind, event)}
        >
          <Plus className="size-3" strokeWidth={2} />
        </button>
      </Tip>
    );
  };

  return (
    <>
      {shown.col && bar('col')}
      {shown.row && bar('row')}
    </>
  );
}
