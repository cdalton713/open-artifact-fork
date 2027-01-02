/** ⌘B on selected text that is not being typed in: the Bold button of the selection toolbar. */

import { attributeValue, hasDynamicStyle, resolveElement, styleMap } from '@openartifactsai/dc';
import { isLayoutGroup } from '../lib/layout-group.ts';
import { isLockable } from '../lib/locks.ts';
import { rootElementOf } from '../lib/page-fill.ts';
import { hasTextControls } from '../lib/text-controls.ts';
import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { templateOf } from './agent.ts';
import { toggleBoldSelection } from './card-text.ts';
import { boardApi } from './frames.ts';
import { pageLayout } from './properties.ts';
import { useScale } from './scale.ts';

/** Returns whether the toolbar offers Bold for the selection, having toggled it unless the key is held. */
export function boldSelection(held: boolean): boolean {
  const { selection, textEdit } = useView.getState();
  const doc = useDocument.getState();
  if (selection.kind !== 'elements' || textEdit || doc.readOnly || useScale.getState().session) return false;
  const first = selection.items[0];
  const source = doc.boards[selection.board]?.source;
  if (!first || !source) return false;
  const model = templateOf(source);
  const element = resolveElement(model, first.tid, first.path);
  if (!element) return false;
  const single = selection.items.length === 1;
  const computed = boardApi(selection.board)?.inspect(first.tid)?.computed ?? {};
  const inline = styleMap(attributeValue(element, 'style') ?? '');
  if (hasTextControls(element, computed.display ?? inline.display)) {
    if (hasDynamicStyle(element)) return false;
  } else if (single && isLockable(element)) {
    const page = !doc.canvas.boards[selection.board]?.frameless && element === rootElementOf(model) && pageLayout(selection.board, model).rootCovers;
    if (page || isLayoutGroup({ element, inline, computed })) return false;
  }
  return toggleBoldSelection(held);
}
