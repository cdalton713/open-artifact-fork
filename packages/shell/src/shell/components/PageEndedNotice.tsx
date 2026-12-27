/**
 * A site signs the page's address for some hours. A page that stays open longer goes on while its event stream does, but
 * once that is cut it hears no more changes (`pageEnded`). This line at the top says so and loads the page again, with a
 * new address, when the person asks: what they are doing is not cut off, and the browser asks first when a change was
 * not saved yet (`leaveLosesWork`).
 */

import { RefreshCw } from 'lucide-react';
import { Button } from '@openartifactsai/ui';
import { t } from '../../lib/i18n.ts';
import { useShell } from '../store.ts';

export function PageEndedNotice() {
  const ended = useShell((state) => state.pageEnded);
  if (!ended) return null;
  return (
    <div role="status" data-page-ended="" className="m-0 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-surface-2 px-4 py-2 text-xs text-fg-muted">
      <RefreshCw className="size-3.5 shrink-0 text-warning" />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t('pageEnded')}</span>
      <Button size="md" data-page-ended-reload="" onClick={() => location.reload()}>
        {t('pageEndedReload')}
      </Button>
    </div>
  );
}
