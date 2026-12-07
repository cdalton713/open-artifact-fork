/**
 * The stage's right-click menu: element commands when something is
 * selected, otherwise paste, select all and the slide's own commands.
 */

import { useEffect, useState, type ReactNode } from 'react';
import {
  BringToFront,
  ClipboardPaste,
  Copy,
  Crop,
  Group,
  ImageUp,
  Lock,
  LockOpen,
  MessageCircle,
  Paintbrush,
  Scissors,
  Scaling,
  SendToBack,
  Trash2,
  Type,
  Ungroup,
} from 'lucide-react';
import { isTextual, nodeAt, rotationOf, samePath, type NodePath, type TableNode } from '@openartifactsai/slides-core';
import { MenuItem, MenuSeparator, toast } from '@openartifactsai/ui';
import { useView } from '../../state/view.ts';
import { tableTarget, type TableTarget } from '../../lib/table-target.ts';
import type { TableChange } from '../../lib/cell-reentry.ts';
import type { MenuCloseReason } from '../ContextMenu.tsx';
import { activeEditor, cellMenuFromKeyboard, focusEditorAtEnd } from '../TextEditor.tsx';
import { lockMenuRow } from '../../lib/locks.ts';
import { hasMemory, pasteFromMemory } from '../../services/clipboard.ts';
import { replaceImage, pickFiles } from '../../services/assets.ts';
import { canComment, elementAnchor, requestAnchoredComment } from '../../services/comments.ts';
import {
  copyStyle,
  currentSlide,
  deleteSelection,
  duplicateSelection,
  editableEntry,
  enterSelection,
  groupSelection,
  pasteStyle,
  reorderSelection,
  selectAll,
  selectAllBlocked,
  selectedPaths,
  selectionLockRefusal,
  toggleSelectionLock,
  ungroupSelection,
  editTable,
  reenterCell,
  tableAddRefusal,
  tableRemoveRefusal,
} from '../../services/commands.ts';
import { SlideMenuItems } from '../SlideMenu.tsx';
import { useStageGesture } from './store.ts';
import { startScale } from '../../services/scale.ts';
import { MOD } from '@openartifactsai/editor-kit';


/** Runs the browser's copy / cut so the document clipboard handlers write the payload. */
function clipboardCommand(command: 'copy' | 'cut'): void {
  // A menu click is a user gesture: the browser fires the copy / cut event.
  if (!document.execCommand(command)) toast.add({ title: `Use ${MOD}${command === 'copy' ? 'C' : 'X'} to ${command}` });
}

/** The cell menu opened from the keyboard while typing in the cell, until the menu closes. */
let keyboardCellMenu: { target: TableTarget; rowChosen: boolean } | null = null;

/**
 * Where the focus goes as the stage menu closes. A cell menu opened from the
 * keyboard hands typing back to its cell: on Escape here, after a row or
 * column command once the table has changed. Otherwise it goes back where it was.
 */
export function stageMenuFocus(reason: MenuCloseReason): HTMLElement | null | undefined {
  const menu = keyboardCellMenu;
  keyboardCellMenu = null;
  if (!menu?.target.cell) return undefined;
  if (menu.rowChosen) return null;
  if (reason !== 'escape') return undefined;
  const { slide, path, cell } = menu.target;
  const edit = useView.getState().textEdit;
  const typing = edit?.slideId === slide && edit.cell && samePath(edit.path, path) && edit.cell[0] === cell[0] && edit.cell[1] === cell[1];
  if (typing && activeEditor()) setTimeout(focusEditorAtEnd, 0);
  else reenterCell(slide, path, cell);
  return null;
}

/** Items of the stage menu. */
export function StageMenuItems(): ReactNode {
  // Opened while typing, Cut, Copy and Duplicate leave their keys to the text.
  const [typingAtOpen] = useState(() => useView.getState().textEdit !== null);
  const view = useView.getState();
  const slide = currentSlide();
  const editable = editableEntry(view.current) !== null;
  const paths = selectedPaths();
  if (!slide || !view.current) return null;

  if (paths.length === 0) {
    const allLocked = selectAllBlocked();
    return (
      <>
        {editable ? (
          <MenuItem icon={<ClipboardPaste className="size-4" />} keys={{ mod: true, key: 'V' }} disabled={!hasMemory()} onSelect={() => pasteFromMemory()}>
            Paste
          </MenuItem>
        ) : null}
        <MenuItem keys={{ mod: true, key: 'A' }} disabled={allLocked !== null} title={allLocked ?? undefined} onSelect={selectAll}>
          Select all
        </MenuItem>
        {canComment() ? (
          <MenuItem icon={<MessageCircle className="size-4" />} onSelect={() => requestAnchoredComment(elementAnchor(slide, null))}>
            Comment on slide
          </MenuItem>
        ) : null}
        <MenuSeparator />
        <SlideMenuItems ids={[view.current]} />
      </>
    );
  }

  const single = paths.length === 1 ? paths[0]! : null;
  const node = single ? nodeAt(slide, single) : undefined;
  const isGroup = node?.kind === 'box' && node.group;
  const locked = selectionLockRefusal();
  const lockedCopy = selectionLockRefusal('duplicate');
  const lockedGroup = selectionLockRefusal('ungroup');
  const lockRow = lockMenuRow(slide, paths);
  const why = (reason: string | null) => ({ disabled: reason !== null, title: reason ?? undefined });
  return (
    <>
      {editable ? (
        <MenuItem icon={<Scissors className="size-4" />} keys={{ mod: true, key: 'X' }} hintOnly={typingAtOpen} {...why(locked)} onSelect={() => clipboardCommand('cut')}>
          Cut
        </MenuItem>
      ) : null}
      <MenuItem icon={<Copy className="size-4" />} keys={{ mod: true, key: 'C' }} hintOnly={typingAtOpen} onSelect={() => clipboardCommand('copy')}>
        Copy
      </MenuItem>
      {editable ? (
        <>
          <MenuItem icon={<ClipboardPaste className="size-4" />} keys={{ mod: true, key: 'V' }} disabled={!hasMemory()} onSelect={() => pasteFromMemory()}>
            Paste
          </MenuItem>
          <MenuItem keys={{ mod: true, key: 'D' }} hintOnly={typingAtOpen} {...why(lockedCopy)} onSelect={duplicateSelection}>
            Duplicate
          </MenuItem>
          <MenuItem
            icon={lockRow.label === 'Lock' ? <Lock className="size-4" /> : <LockOpen className="size-4" />}
            keys={{ mod: true, shift: true, key: 'L' }}
            {...why(lockRow.refusal)}
            onSelect={toggleSelectionLock}
          >
            {lockRow.label}
          </MenuItem>
          <MenuItem icon={<Trash2 className="size-4" />} keys={{ key: 'Backspace' }} danger {...why(locked)} onSelect={deleteSelection}>
            Delete
          </MenuItem>
          <MenuSeparator />
          {node && isTextual(node) ? (
            <MenuItem icon={<Type className="size-4" />} keys={{ key: 'Enter' }} onSelect={enterSelection}>
              Edit text
            </MenuItem>
          ) : null}
          {node?.kind === 'image' && node.src ? (
            <MenuItem
              icon={<Crop className="size-4" />}
              {...why(locked)}
              onSelect={() => {
                if (rotationOf(node)) toast.add({ title: 'Straighten the picture to crop it' });
                else useView.getState().setCropping(single);
              }}
            >
              Crop
            </MenuItem>
          ) : null}
          {node?.kind === 'image' && single ? (
            <MenuItem
              icon={<ImageUp className="size-4" />}
              onSelect={() => {
                void pickFiles('image/png,image/jpeg,image/gif,image/webp,image/svg+xml', false).then((files) => {
                  if (files[0]) void replaceImage(single, files[0]);
                });
              }}
            >
              Replace picture…
            </MenuItem>
          ) : null}
          {node?.kind === 'table' && single ? <TableMenuItems table={node} path={single} /> : null}
          <MenuItem icon={<BringToFront className="size-4" />} keys={{ key: ']' }} {...why(locked)} onSelect={() => reorderSelection('front')}>
            Bring to front
          </MenuItem>
          <MenuItem keys={{ mod: true, key: ']' }} {...why(locked)} onSelect={() => reorderSelection('forward')}>
            Bring forward
          </MenuItem>
          <MenuItem keys={{ mod: true, key: '[' }} {...why(locked)} onSelect={() => reorderSelection('backward')}>
            Send backward
          </MenuItem>
          <MenuItem icon={<SendToBack className="size-4" />} keys={{ key: '[' }} {...why(locked)} onSelect={() => reorderSelection('back')}>
            Send to back
          </MenuItem>
          <MenuSeparator />
          {paths.length > 1 ? (
            <MenuItem icon={<Group className="size-4" />} keys={{ mod: true, key: 'G' }} {...why(locked)} onSelect={groupSelection}>
              Group
            </MenuItem>
          ) : null}
          {isGroup ? (
            <MenuItem icon={<Ungroup className="size-4" />} keys={{ mod: true, shift: true, key: 'G' }} {...why(lockedGroup)} onSelect={ungroupSelection}>
              Ungroup
            </MenuItem>
          ) : null}
          <MenuItem icon={<Scaling className="size-4" />} keys={{ key: 'K' }} {...why(locked)} onSelect={startScale}>
            Scale…
          </MenuItem>
          <MenuItem icon={<Paintbrush className="size-4" />} keys={{ mod: true, alt: true, key: 'C' }} onSelect={copyStyle}>
            Copy style
          </MenuItem>
          <MenuItem keys={{ mod: true, alt: true, key: 'V' }} disabled={!view.styleClipboard} onSelect={pasteStyle}>
            Paste style
          </MenuItem>
        </>
      ) : null}
      {canComment() && single ? (
        <>
          <MenuSeparator />
          <MenuItem icon={<MessageCircle className="size-4" />} onSelect={() => requestAnchoredComment(elementAnchor(slide, single))}>
            Comment
          </MenuItem>
        </>
      ) : null}
    </>
  );
}

/**
 * Rows and columns of a selected table: around the cell being typed in, or
 * at the end (adding) and the last one (removing) otherwise. The table and
 * cell are taken as the menu opens; the commands check them when chosen.
 */
function TableMenuItems({ table, path }: { table: TableNode; path: NodePath }): ReactNode {
  const [opened] = useState(() => {
    const { textEdit: edit, current } = useView.getState();
    return tableTarget(current ?? '', path, table, edit?.cell && samePath(edit.path, path) ? edit.cell : undefined);
  });
  const [keyboard] = useState(() => opened.cell !== undefined && cellMenuFromKeyboard(opened.slide, opened.path, opened.cell));
  const cell = opened.cell ?? null;
  // The cell is outlined on the stage while the menu is open.
  useEffect(() => {
    if (!opened.cell) return;
    useStageGesture.getState().set({ menuCell: opened });
    if (keyboard) keyboardCellMenu = { target: opened, rowChosen: false };
    return () => {
      if (useStageGesture.getState().menuCell === opened) useStageGesture.getState().set({ menuCell: null });
    };
  }, [opened, keyboard]);
  const change = (kind: TableChange, at: number): void => {
    if (keyboardCellMenu?.target === opened) keyboardCellMenu.rowChosen = true;
    editTable(opened.path, kind, at, opened, keyboard);
  };
  const addRow = tableAddRefusal(table, 'row');
  const addColumn = tableAddRefusal(table, 'column');
  const removeRow = tableRemoveRefusal(table, 'row');
  const removeColumn = tableRemoveRefusal(table, 'column');
  return (
    <>
      {cell ? (
        <>
          <MenuItem disabled={addRow !== null} onSelect={() => change('addRow', cell[0])}>
            Insert row above
          </MenuItem>
          <MenuItem disabled={addRow !== null} onSelect={() => change('addRow', cell[0] + 1)}>
            Insert row below
          </MenuItem>
          <MenuItem disabled={addColumn !== null} onSelect={() => change('addColumn', cell[1])}>
            Insert column left
          </MenuItem>
          <MenuItem disabled={addColumn !== null} onSelect={() => change('addColumn', cell[1] + 1)}>
            Insert column right
          </MenuItem>
          <MenuItem disabled={removeRow !== null} onSelect={() => change('removeRow', cell[0])}>
            Delete row
          </MenuItem>
          <MenuItem disabled={removeColumn !== null} onSelect={() => change('removeColumn', cell[1])}>
            Delete column
          </MenuItem>
        </>
      ) : (
        <>
          <MenuItem disabled={addRow !== null} onSelect={() => editTable(opened.path, 'addRow', undefined, opened)}>
            Add a row
          </MenuItem>
          <MenuItem disabled={addColumn !== null} onSelect={() => editTable(opened.path, 'addColumn', undefined, opened)}>
            Add a column
          </MenuItem>
          <MenuItem disabled={removeRow !== null} onSelect={() => editTable(opened.path, 'removeRow', undefined, opened)}>
            Remove the last row
          </MenuItem>
          <MenuItem disabled={removeColumn !== null} onSelect={() => editTable(opened.path, 'removeColumn', undefined, opened)}>
            Remove the last column
          </MenuItem>
        </>
      )}
      <MenuSeparator />
    </>
  );
}
