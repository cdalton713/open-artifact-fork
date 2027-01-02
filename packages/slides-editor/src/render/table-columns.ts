/**
 * Keeps a table's columns inside its box. Px widths that add up to more than
 * the box has room for become shares of it.
 *
 * `--beside-wrap` tells the cells what a picture beside their words does when
 * the two do not fit side by side: `wrap` where columns do not give way.
 */

import { useEffect, useLayoutEffect, type RefObject } from 'react';
import { drawnWidths, hasFixedGrid, squeezedColumns, type TableNode } from '@openartifactsai/slides-core';

const BESIDE_WRAP = '--beside-wrap';

function fitColumns(box: HTMLElement, table: TableNode): void {
  const holders = [...box.querySelectorAll<HTMLElement>(table.colWidths?.length ? 'col' : 'tr:first-child > *')];
  const lay = (widths: readonly (string | undefined)[]): void => holders.forEach((holder, i) => void (holder.style.width = widths[i] ?? ''));
  lay(drawnWidths(table));
  box.style.removeProperty(BESIDE_WRAP);
  const { paddingLeft, paddingRight } = getComputedStyle(box);
  const squeezed = squeezedColumns(table, box.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight));
  if (squeezed) lay(squeezed);
  if (squeezed || hasFixedGrid(table) || box.scrollWidth > box.clientWidth + 1) box.style.setProperty(BESIDE_WRAP, 'wrap');
}

/** Lays out the columns of the table drawn in `ref` when it changes and when its box gets wider or narrower. Goes before `useTextFit`, which measures the rows. `typedCell` is the cell being typed in: going to another one draws both anew. */
export function useColumnFit(ref: RefObject<HTMLElement | null>, table: TableNode, typedCell?: string): void {
  useLayoutEffect(() => {
    if (ref.current) fitColumns(ref.current, table);
  }, [ref, table, typedCell]);
  useEffect(() => {
    const box = ref.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    let width = box.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (box.offsetWidth === width) return;
      fitColumns(box, table);
      width = box.offsetWidth;
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [ref, table]);
}
