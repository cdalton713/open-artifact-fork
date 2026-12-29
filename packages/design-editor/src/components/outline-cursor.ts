import { useLayoutEffect, useRef, type RefObject } from 'react';
import { attributeValue } from '@openartifactsai/dc';
import { carryTids } from '../lib/outline.ts';
import { afterRemoval, elementRow, type VisibleLayer } from '../lib/outline-return.ts';
import { templateOf } from '../services/agent.ts';
import { focusHome } from '../services/focus-regions.ts';
import { useDocument, type HistoryEntry } from '../state/document.ts';

interface ReturnPoint {
  before: string;
  after: string;
}

function rows(tree: HTMLElement): HTMLElement[] {
  return [...tree.querySelectorAll<HTMLElement>('[role="treeitem"][data-row-key]')];
}

function visible(nodes: readonly HTMLElement[]): VisibleLayer[] {
  return nodes.map(node => ({ key: node.dataset.rowKey!, depth: Number(node.getAttribute('aria-level')) }));
}

/** Follow a keyboard cursor through document steps without taking focus from a field or another region. */
export function useOutlineCursor(root: RefObject<HTMLDivElement | null>, focus: (row: HTMLElement) => void): void {
  const memory = useRef(new Map<HistoryEntry, ReturnPoint>());
  useLayoutEffect(() => {
    const tree = root.current;
    if (!tree) return;
    const history = memory.current;
    let frame = 0;
    let menuKey: string | undefined;
    const remember = (event: MouseEvent): void => {
      const row = event.target instanceof Element && event.target.closest<HTMLElement>('[data-row-key]');
      menuKey = row ? row.dataset.rowKey : undefined;
    };
    const forget = (event: Event): void => {
      if (event.target instanceof Element && !event.target.closest('[role="menu"]')) menuKey = undefined;
    };
    tree.addEventListener('contextmenu', remember, true);
    window.addEventListener('pointerdown', forget, true);
    window.addEventListener('keydown', forget, true);
    const unsubscribe = useDocument.subscribe((next, previous) => {
      if (next.undo === previous.undo && next.redo === previous.redo) return;
      const active = tree.ownerDocument.activeElement;
      const inMenu = menuKey && active?.closest('[role="menu"]');
      const key = inMenu ? menuKey : active instanceof HTMLElement && tree.contains(active) ? active.dataset.rowKey : undefined;
      if (!key) return;
      const before = visible(rows(tree));
      const taken = previous.undo.at(-1);
      const step = next.undo.at(-1);
      const back = !!taken && next.redo.at(-1) === taken;
      const entry = back ? taken : step;
      if (!entry) return;
      const point = history.get(entry);
      const recalled = back ? (point?.after === key ? point.before : null) : (point?.before === key ? point.after : null);
      const item = elementRow(key);
      const from = item && previous.boards[item.path]?.source;
      const to = item && next.boards[item.path]?.source;
      let moved: string | undefined = key;
      if (item && from && to && from !== to) {
        const original = templateOf(from);
        const updated = templateOf(to);
        const tid = carryTids(original, updated).get(item.tid);
        const was = original.elements[item.tid];
        const now = tid === undefined ? null : updated.elements[tid];
        const name = was && attributeValue(was, 'id');
        // A sibling with the same tag can be renumbered into the exact slot of a deletion.
        const replaced = name && now && attributeValue(now, 'id') !== name;
        moved = !now || replaced ? undefined : `${item.path}:${tid}`;
      }
      cancelAnimationFrame(frame);
      const restore = (): void => {
        const current = tree.ownerDocument.activeElement;
        if (current !== active && current !== tree.ownerDocument.body &&
            (!(current instanceof HTMLElement) || current.dataset.rowKey !== key || !tree.contains(current))) return;
        const nodes = rows(tree);
        if (!nodes.length) {
          focusHome();
          return;
        }
        const added = nodes.length > before.length && !point && !back;
        const picked = added ? nodes.find(row => row.dataset.outlineSelected) : null;
        const byKey = (value?: string | null) => value ? nodes.find(row => row.dataset.rowKey === value) : undefined;
        const row = byKey(recalled) ?? picked ?? byKey(moved) ?? byKey(afterRemoval(before, visible(nodes), key)) ?? nodes[0]!;
        const destination = row.dataset.rowKey!;
        if (!back && !point) {
          if (history.size === 20) history.delete(history.keys().next().value!);
          history.set(entry, { before: key, after: destination });
        }
        if (row !== current) focus(row);
      };
      frame = requestAnimationFrame(restore);
    });
    return () => {
      unsubscribe();
      tree.removeEventListener('contextmenu', remember, true);
      window.removeEventListener('pointerdown', forget, true);
      window.removeEventListener('keydown', forget, true);
      cancelAnimationFrame(frame);
    };
  }, [root, focus]);
}
