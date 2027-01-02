/** Room for a table's words: a table too wide for a small page is drawn in before it scrolls, and a column let out for a long word. */
import { TableMap, cellAround } from 'prosemirror-tables';
import type { EditorView } from 'prosemirror-view';
import { type PageSide, tightenUntil, tightenings, wideWords } from './fit.ts';
import { contentWidth } from './widths.ts';

/** What lies beside the page, as its scrolling box says it. */
export function pageSide(scroller: HTMLElement | null): PageSide {
  const column = scroller?.dataset.marginColumn;
  return column === 'rail' || column === 'icons' ? column : 'none';
}

/** Marks how far the table in `wrapper` is drawn in (`data-tight`), by what fits it to its page. One whose columns are held is left as it is. */
export function tighten(view: EditorView, wrapper: HTMLElement): void {
  if (wrapper.hasAttribute('data-fit-lock')) return;
  const table = wrapper.querySelector<HTMLElement>(':scope > table');
  const page = view.dom.ownerDocument.defaultView;
  if (!table || !page) return;
  const fitted = wrapper.hasAttribute('data-fit') && !wrapper.parentElement?.closest('td, th');
  const steps = fitted ? tightenings(page.innerWidth, pageSide(view.dom.closest<HTMLElement>('[data-doc-scroll]'))) : [];
  const draw = (step: string | null) => {
    if (step) wrapper.dataset.tight = step;
    else delete wrapper.dataset.tight;
  };
  const own = wrapper.parentElement === view.dom && !table.dataset.align;
  const most = steps.length ? (own && parseFloat(getComputedStyle(wrapper).getPropertyValue('--table-limit'))) || contentWidth(wrapper) : 0;
  draw(
    tightenUntil(steps, wrapper.dataset.fit !== 'mixed', step => {
      draw(step);
      return table.offsetWidth <= most + 1;
    }),
  );
}

/** Whether a word of the cell at the caret is drawn over two lines because its column, one of `widths`, is too narrow for it. */
export function brokenWord(view: EditorView, tablePos: number, widths: readonly number[]): boolean {
  const { $head } = view.state.selection;
  const $cell = cellAround($head);
  const table = view.state.doc.nodeAt(tablePos);
  if (!$cell || !table || $cell.node(-1) !== table) return false;
  // Inside a word, it is still being changed: it is measured once the caret is past it.
  if (/\S$/.test($head.nodeBefore?.text ?? '') && /^\S/.test($head.nodeAfter?.text ?? '')) return false;
  const drawn = view.nodeDOM($cell.pos);
  if (!(drawn instanceof HTMLElement) || drawn.dataset.fitCell !== 'words') return false;
  const { left, right } = TableMap.get(table).findCell($cell.pos - tablePos - 1);
  const width = widths.slice(left, right).reduce((sum, each) => sum + each, 0);
  let broken = false;
  $cell.nodeAfter?.descendants((node, offset) => {
    if (broken || !node.isTextblock) return !broken;
    const start = $cell.pos + 2 + offset;
    broken = wideWords(node.textBetween(0, node.content.size, undefined, ' '), width).some(({ from, to }) => overLines(view, start + from, start + to));
    return false;
  });
  return broken;
}

/** Whether the text between two positions is drawn on more than one line. */
function overLines(view: EditorView, from: number, to: number): boolean {
  const range = view.dom.ownerDocument.createRange();
  const start = view.domAtPos(from, 1);
  const end = view.domAtPos(to, -1);
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const boxes = Array.from(range.getClientRects()).filter(box => box.width > 0);
  return boxes.some(box => box.top >= boxes[0]!.bottom);
}
