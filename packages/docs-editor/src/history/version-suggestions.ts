/** What the read-only suggestion cards of a past version say and let through. */
import { uiFormat } from '@openartifactsai/ui/language';

export const versionSuggestionsLabel = (count: number): string => (count === 1 ? uiFormat`${count} suggestion in this version` : uiFormat`${count} suggestions in this version`);

/** Undo and redo would act on the tab being edited, not on the version shown. */
export function isUndoKey(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey'>): boolean {
  const key = event.key.toLowerCase();
  return (event.metaKey || event.ctrlKey) && (key === 'z' || key === 'y');
}
