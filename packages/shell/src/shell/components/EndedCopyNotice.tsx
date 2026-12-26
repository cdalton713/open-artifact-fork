/**
 * A copy of somebody else's artifact ended (`ArtifactView.endedCopy`): it is not shared with the person any more, or was
 * deleted on its site. This line at the top says so, and that everything stays here, until the person has read it.
 */

import { CloudOff } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@openartifactsai/ui';
import { t } from '../../lib/i18n.ts';
import { endedRead, said } from '../copy-actions.ts';
import { useRole } from '../hooks.ts';
import { useBoot, useShell } from '../store.ts';

export function EndedCopyNotice() {
  const boot = useBoot();
  const role = useRole();
  const ended = useShell((state) => (state.artifact?.id === state.boot?.id ? state.artifact?.endedCopy : undefined));
  const [closing, setClosing] = useState(false);
  if (!ended || boot.cloud || boot.typeServer || role !== 'owner') return null;
  return (
    <div role="status" data-copy-ended={ended.url} className="m-0 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-surface-2 px-4 py-2 text-xs text-fg-muted">
      <CloudOff className="size-3.5 shrink-0 text-warning" />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{said({ key: 'localCopyEnded', vars: { owner: ended.owner, site: ended.siteName } })}</span>
      <Button
        size="md"
        disabled={closing}
        data-copy-ended-read=""
        onClick={() => {
          setClosing(true);
          void endedRead().finally(() => setClosing(false));
        }}
      >
        {t('localCopyEndedClose')}
      </Button>
    </div>
  );
}
