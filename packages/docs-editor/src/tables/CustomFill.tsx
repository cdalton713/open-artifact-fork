/** The Custom tab of the cell colour menus: a fill of one's own, and whether the cell's text still reads on it. */
import { ChromePopover } from '@openartifactsai/editor-kit/react';
import { uiText } from '@openartifactsai/ui/language';
import type { EditorView } from 'prosemirror-view';
import type { ReactNode } from 'react';
import { CustomColor } from '../selbar/CustomColor.tsx';
import { askCustomFill, cellInkOn, closeCustomFill, useCustomFill } from './custom-fill.ts';

/** Where a fill starts when the cells have none of their own. */
export const FILL_SEED = '#338ced';

const TAB = 'rounded-md px-2.5 py-1 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-chrome-accent';

/** Opens the Custom tab beside the cell at `cellPos` (the selection's cell when null). */
export function openCustomFill(view: EditorView, cellPos: number | null, current: string | null | undefined, pick: (value: string) => void): void {
  const pos = cellPos ?? view.state.selection.from;
  const find = (): Element | null => {
    if (cellPos !== null) {
      const dom = view.nodeDOM(cellPos);
      return dom instanceof Element ? dom : null;
    }
    const { node } = view.domAtPos(pos);
    return (node instanceof Element ? node : node.parentElement)?.closest('td, th') ?? null;
  };
  const cell = find();
  if (!cell) return;
  let last: Element = cell;
  const anchor = () => {
    if (!last.isConnected) last = find() ?? last;
    return last;
  };
  askCustomFill({ anchor, current: current ?? null, pick });
}

export function CustomFillPanel(): ReactNode {
  const { ask, serial } = useCustomFill();
  if (!ask) return null;
  return (
    <ChromePopover
      open
      onOpenChange={next => {
        if (!next) closeCustomFill();
      }}
      trigger={<span hidden />}
      anchor={ask.anchor}
      side="bottom"
      align="start"
      label={uiText('Fill color')}
      mark="data-custom-fill"
      className="w-64 p-3"
    >
      <div role="tablist" aria-label={uiText('Color source')} className="mb-2 flex gap-1">
        <button type="button" role="tab" aria-selected="false" className={`${TAB} text-chrome-muted hover:bg-chrome-hover`} onClick={closeCustomFill}>
          {uiText('Colors')}
        </button>
        <button type="button" role="tab" aria-selected="true" className={`${TAB} bg-chrome-hover`}>
          {uiText('Custom')}
        </button>
      </div>
      <CustomColor key={serial} of="fill" current={ask.current} seed={FILL_SEED} against={cellInkOn} onPick={ask.pick} />
    </ChromePopover>
  );
}
