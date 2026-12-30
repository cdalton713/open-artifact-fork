/**
 * This browser's sign-in to the library, on a page open over HTTPS from another device. When it ended, a line at the top
 * says so (`PageEndedNotice.tsx`). Once the person signed in again, in another tab as a rule, the page's address is asked
 * for again, so that what waits to be saved is.
 */
import { stillSignedIn } from '../lib/signed-in.ts';
import { useShell } from './store.ts';

/** `back`: signed in again. */
export async function checkSignedIn(back: () => void, asked: () => Promise<boolean | null> = stillSignedIn): Promise<void> {
  const { boot } = useShell.getState();
  if (!boot || boot.cloud || boot.typeServer) return;
  const signedIn = await asked();
  if (signedIn === null || signedIn === !useShell.getState().signedOut) return;
  useShell.setState({ signedOut: !signedIn });
  if (signedIn) back();
}
