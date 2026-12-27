/** Whether what was typed in the page is saved: a switch between a local copy and live leaves the page only then. */
import { useShell } from './store.ts';

const SAVE_MS = 15_000;

const saved = (): boolean => {
  const { report } = useShell.getState();
  return !report.leaveLosesWork && report.saved !== 'saving' && report.saved !== 'waiting' && report.saved !== 'unsaved';
};

/** Resolves once it is, or after `ms`: whether it is then. */
export function untilSaved(ms = SAVE_MS): Promise<boolean> {
  if (saved()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const end = (): void => {
      clearTimeout(timer);
      stop();
      resolve(saved());
    };
    const timer = setTimeout(end, ms);
    const stop = useShell.subscribe(() => saved() && end());
  });
}
