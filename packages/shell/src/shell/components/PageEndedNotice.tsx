/**
 * The page in the frame hears no more changes, and saves none, until it is loaded again. This line at the top says so
 * and loads it when the person asks, so what they are doing is not cut off:
 *
 * - `pageEnded`: a site signs the page's address for some hours. A page that stays open longer goes on while its event
 *   stream does, but not once that is cut. The browser asks first when a change was not saved yet (`leaveLosesWork`).
 * - `pageMoved`: the service on this computer started again while the page had changes that were not saved. Without
 *   such changes the page opens again by itself (`moved-page.ts`).
 *
 * `signedOut` comes first: the browser's sign-in over HTTPS from another device ended. Signing in again, in a tab beside
 * this one, is all it takes: the page goes on by itself (`signed-out.ts`).
 */

import { LogIn, RefreshCw } from 'lucide-react';
import { Button } from '@openartifactsai/ui';
import { t } from '../../lib/i18n.ts';
import { openMovedPage } from '../actions.ts';
import { useShell } from '../store.ts';
import { openTab } from './share/parts.tsx';

/** Docs says it in the page itself: its banner knows whether the edits are kept, and brings them back. */
const SAYS_ITSELF: ReadonlySet<string> = new Set(['docs']);

const LINE = 'm-0 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-surface-2 px-4 py-2 text-xs text-fg-muted';

export function PageEndedNotice() {
  const ended = useShell((state) => state.pageEnded);
  const moved = useShell((state) => state.pageMoved !== null && !SAYS_ITSELF.has(state.boot?.type ?? ''));
  const signedOut = useShell((state) => state.signedOut);
  if (signedOut) {
    return (
      <div role="status" data-page-ended="signed-out" className={LINE}>
        <LogIn className="size-3.5 shrink-0 text-warning" />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t('pageSignedOut')}</span>
        <Button size="md" data-page-sign-in="" onClick={() => openTab(`${location.origin}/`)}>
          {t('signIn')}
        </Button>
      </div>
    );
  }
  if (!ended && !moved) return null;
  return (
    <div role="status" data-page-ended={moved ? 'moved' : ''} className={LINE}>
      <RefreshCw className="size-3.5 shrink-0 text-warning" />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t(moved ? 'pageMoved' : 'pageEnded')}</span>
      <Button size="md" data-page-ended-reload="" onClick={() => (moved ? openMovedPage() : location.reload())}>
        {t('pageEndedReload')}
      </Button>
    </div>
  );
}
