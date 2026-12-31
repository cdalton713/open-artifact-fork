import { useEditor } from '../editor/format.ts';
import { editSerialOf } from '../suggest/plugin.ts';

/** Calls `edited` on each change the person makes to the open tab, not on those others make. Returns how to stop. */
export const onPersonEdit = (edited: () => void): (() => void) =>
  useEditor.subscribe((now, before) => {
    if (now.view === before.view && now.state && before.state && editSerialOf(now.state) > editSerialOf(before.state)) edited();
  });
