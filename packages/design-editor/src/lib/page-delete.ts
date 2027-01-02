import { uiFormat, uiText } from '../i18n/locale.ts';

export interface PageContent {
  boards: number;
  objects: number;
}

/** The page to show once `id` is gone: the one before it, else the one after. */
export function neighborPage(pages: readonly { id: string }[], id: string): string | null {
  const at = pages.findIndex((page) => page.id === id);
  if (at < 0) return null;
  return (pages[at - 1] ?? pages[at + 1])?.id ?? null;
}

/** What the confirmation says goes with the page; only asked of a page that holds something. */
export function pageDeleteWarning({ boards, objects }: PageContent, undoKey: string): string {
  if (boards === 0) {
    return objects === 1
      ? uiFormat`Its one object will be deleted too. Undo (${undoKey}) brings it back until the editor reloads.`
      : uiFormat`Its ${objects} objects will be deleted too. Undo (${undoKey}) brings them back until the editor reloads.`;
  }
  if (boards === 1) {
    if (objects === 0) return uiFormat`Its artboard will be deleted too. Undo (${undoKey}) brings it back until the editor reloads.`;
    return objects === 1
      ? uiFormat`Its artboard and one other object will be deleted too. Undo (${undoKey}) brings them back until the editor reloads.`
      : uiFormat`Its artboard and ${objects} other objects will be deleted too. Undo (${undoKey}) brings them back until the editor reloads.`;
  }
  if (objects === 0) return uiFormat`Its ${boards} artboards will be deleted too. Undo (${undoKey}) brings them back until the editor reloads.`;
  return objects === 1
    ? uiFormat`Its ${boards} artboards and one other object will be deleted too. Undo (${undoKey}) brings them back until the editor reloads.`
    : uiFormat`Its ${boards} artboards and ${objects} other objects will be deleted too. Undo (${undoKey}) brings them back until the editor reloads.`;
}

/** What is read out after the page has gone. */
export function pageDeletedMessage(name: string, { boards, objects }: PageContent): string {
  if (boards && objects) {
    if (boards === 1) {
      return objects === 1
        ? uiFormat`Page \u201c${name}\u201d deleted with its ${boards} artboard and ${objects} object`
        : uiFormat`Page \u201c${name}\u201d deleted with its ${boards} artboard and ${objects} objects`;
    }
    return objects === 1
      ? uiFormat`Page \u201c${name}\u201d deleted with its ${boards} artboards and ${objects} object`
      : uiFormat`Page \u201c${name}\u201d deleted with its ${boards} artboards and ${objects} objects`;
  }
  if (boards) {
    return boards === 1
      ? uiFormat`Page \u201c${name}\u201d deleted with its ${boards} artboard`
      : uiFormat`Page \u201c${name}\u201d deleted with its ${boards} artboards`;
  }
  if (objects) {
    return objects === 1
      ? uiFormat`Page \u201c${name}\u201d deleted with its ${objects} object`
      : uiFormat`Page \u201c${name}\u201d deleted with its ${objects} objects`;
  }
  return uiFormat`Page \u201c${name}\u201d deleted`;
}
