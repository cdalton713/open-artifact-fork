import { type NodePath, type TableScope } from '@openartifactsai/slides-core';
import { usePickedLines } from './started.ts';
import { useView } from './view.ts';

/** The part of the table at `path` that is picked: rows or columns, or the cell typed in. */
export function tableScopeAt(path: NodePath): TableScope {
  const key = path.join('.');
  const { picked } = usePickedLines.getState();
  if (picked?.path === key) return picked;
  const edit = useView.getState().textEdit;
  return edit?.cell && edit.path.join('.') === key ? { cell: edit.cell } : null;
}

export function useTableScope(path: NodePath): TableScope {
  const picked = usePickedLines(s => s.picked);
  const edit = useView(s => s.textEdit);
  const key = path.join('.');
  if (picked?.path === key) return picked;
  return edit?.cell && edit.path.join('.') === key ? { cell: edit.cell } : null;
}
