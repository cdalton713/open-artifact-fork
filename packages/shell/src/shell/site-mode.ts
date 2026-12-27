/**
 * The way from a live artifact's page on its site back to a local copy on this computer: what the daemon put on the
 * address (`lib/work-here.ts`), and the switch, which the daemon's own page does (`workLocalAddress`).
 */
import { withoutWorkHere, workHereOf, workLocalAddress, type WorkHere } from '@openartifactsai/protocol';
import { errorToast } from '@openartifactsai/ui';
import { ownsOnSite } from '../lib/cloud.ts';
import { t } from '../lib/i18n.ts';
import { hereFor, keepHere } from '../lib/work-here.ts';
import { untilSaved } from './saved.ts';
import { useShell } from './store.ts';

/** How long after leaving the page may still be here. */
const LEAVE_MS = 8_000;

/** Reads the way back and takes it off the address, before anything can copy it. Only the owner's own page keeps it. */
export function takeHere(): void {
  const { boot } = useShell.getState();
  if (!boot) return;
  const sent = workHereOf(location.search);
  const clean = withoutWorkHere(location.href);
  if (clean !== location.href) history.replaceState(history.state, '', clean);
  const user = boot.cloud?.user?.id;
  // In a frame the page cannot leave for this computer.
  if (!user || !ownsOnSite(boot) || window.top !== window) return;
  let here: WorkHere | null = sent;
  try {
    if (sent) keepHere(localStorage, user, boot.id, sent);
    else here = hereFor(localStorage, user, boot.id);
  } catch {
    // No storage: what the address said, if it did.
  }
  useShell.setState({ here });
}

/** Goes to the computer the page came from, which makes the artifact a local copy and shows it at the same place. */
export async function workLocalHere(): Promise<void> {
  const { boot, here, leaving } = useShell.getState();
  if (!boot || !here || leaving) return;
  useShell.setState({ leaving: true });
  if (!(await untilSaved())) {
    useShell.setState({ leaving: false });
    errorToast(t('siteModeUnsaved'));
    return;
  }
  location.assign(workLocalAddress(boot.id, here, location.hash));
  // Back on this page (the browser's Back, or an app that took the address): it can be pressed again.
  setTimeout(() => useShell.setState({ leaving: false }), LEAVE_MS);
}
