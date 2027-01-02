/**
 * Whether what was typed in the page is saved: a switch between a local copy and live leaves the page only then, and so
 * does a page that opens again at its new address (`moved-page.ts`).
 */
import { useShell } from './store.ts';

const SAVE_MS = 15_000;

/** Whether the page has nothing that would be lost if it went away now. */
export const nothingUnsaved = (): boolean => {
  const { report } = useShell.getState();
  return !report.leaveLosesWork && report.saved !== 'saving' && report.saved !== 'waiting' && report.saved !== 'unsaved';
};

/** Resolves once it is, or after `ms`: whether it is then. */
export function untilSaved(ms = SAVE_MS): Promise<boolean> {
  if (nothingUnsaved()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const end = (): void => {
      clearTimeout(timer);
      stop();
      resolve(nothingUnsaved());
    };
    const timer = setTimeout(end, ms);
    const stop = useShell.subscribe(() => nothingUnsaved() && end());
  });
}
