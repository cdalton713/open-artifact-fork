/**
 * The page's frame while one of the Shell's own dialogs is open (the consent dialogs, the AI models panel, Permissions).
 *
 * A press in the page that makes it ask (a button that calls `use("sample")`) gives the page's frame the focus, and
 * across processes that focus can land after the dialog opened and took it: the frame then holds the focus behind the
 * dialog (Escape goes to the page, not the dialog), and the dialog's first press is spent taking it back (the menu of
 * "More ways to allow" opened on that press shuts again). So while a dialog is open the page's frame is inert (the
 * Stage reads {@link pageBehindDialog}), and a focus that went to a frame all the same is brought back into the dialog
 * ({@link useDialogFocus}).
 */

import { useEffect } from 'react';
import { shownAsk } from './grant.ts';
import type { ShellState } from './store.ts';

/** Whether a dialog of the Shell's own covers the page now: the page's frame is inert meanwhile. */
export function pageBehindDialog(state: Pick<ShellState, 'grantAsks' | 'usagePanelOpen'> & Partial<Pick<ShellState, 'deviceQuestion' | 'devicePanel'>>): boolean {
  return !!shownAsk(state.grantAsks) || state.usagePanelOpen || !!state.deviceQuestion || !!state.devicePanel;
}

const DIALOG = '[role="dialog"], [role="alertdialog"]';

/** The element of the open dialog to give the focus back to: its checked radio, else its first control. */
function dialogTarget(doc: Document): HTMLElement | null {
  const dialog = [...doc.querySelectorAll<HTMLElement>(DIALOG)].at(-1);
  if (!dialog) return null;
  return (
    dialog.querySelector<HTMLElement>('input:checked:not(:disabled)') ??
    dialog.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled), [tabindex]:not([tabindex="-1"])') ??
    dialog
  );
}

/** While `open`: a focus left on (or arriving late at) a frame outside the dialog goes back into the dialog. */
export function useDialogFocus(open: boolean): void {
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const doc = document;
    const reclaim = (): void => {
      const active = doc.activeElement;
      if (!(active instanceof HTMLIFrameElement) || active.closest(DIALOG)) return;
      dialogTarget(doc)?.focus({ preventScroll: true });
    };
    // The dialog takes the focus as it opens; a frame's focus can still come after that.
    const timers = [50, 250, 600].map((ms) => setTimeout(reclaim, ms));
    const onBlur = (): void => void setTimeout(reclaim);
    window.addEventListener('blur', onBlur);
    return () => {
      for (const timer of timers) clearTimeout(timer);
      window.removeEventListener('blur', onBlur);
    };
  }, [open]);
}
