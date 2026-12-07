/** After an edit retires one option, a toast says so and offers to bring it back. */
import type { DocEnum } from '@openartifactsai/runtime/doc-api';
import { toast } from '@openartifactsai/ui';
import { getDocs } from '../app/store.ts';
import { saveDropdown } from './dropdown-calls.ts';
import { retiredByEdit, toastOptionName } from './dropdown-model.ts';

/** Enables the option again in the list as the page knows it now; true when it is (or already was) back. */
async function bringBack(id: string, index: number): Promise<boolean> {
  const list = getDocs().project?.enums.find(entry => entry.id === id);
  const option = list?.options[index];
  if (!list || !option) return false;
  if (!option.disabled) return true;
  await saveDropdown(id, { name: list.name, options: list.options.map((entry, at) => (at === index ? { ...entry, disabled: false } : entry)) });
  return true;
}

export function offerRetireUndo(before: DocEnum, after: DocEnum): void {
  const index = retiredByEdit(before.options, after.options);
  if (index === null) return;
  const name = toastOptionName(after.options[index]!.name);
  let pressed = false;
  const undo = () => {
    if (pressed) return;
    pressed = true;
    bringBack(after.id, index)
      .catch(() => false)
      .then(back => {
        if (!back) toast.add({ title: `“${name}” wasn’t brought back. Add it again from the dropdown’s menu.`, type: 'error' });
      });
  };
  toast.add({ title: `Deleted “${name}”`, description: 'Chips that have it are now crossed out.', actionProps: { children: 'Undo', onClick: undo } });
}
