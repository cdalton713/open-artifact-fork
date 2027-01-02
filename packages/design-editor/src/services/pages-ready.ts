/** What the editor settles before an export of every page reads the canvas. */

import { exportBlocker } from '../lib/export-notices.ts';
import { useView } from '../state/view.ts';
import { commitNoteTyping } from './note-typing.ts';
import { usePathEdit } from './path-edit.ts';
import { usePictureEdit } from './picture-edit.ts';
import { useScale } from './scale.ts';
import { commitTextEdit } from './text-commit.ts';

export { flush } from './sync.ts';

/**
 * Why the export cannot start; `null` once the text being typed is in the canvas and it can. `false` when that text
 * could not be saved, which has been said by then.
 */
export function readyForPagesExport(): string | false | null {
  const view = useView.getState();
  const blocked = exportBlocker({
    cropping: Boolean(view.crop || view.noteCrop),
    editing: Boolean(usePictureEdit.getState().brush || useScale.getState().session || usePathEdit.getState().edit),
  });
  if (blocked) return blocked;
  if (!commitTextEdit()) return false;
  commitNoteTyping();
  return null;
}
