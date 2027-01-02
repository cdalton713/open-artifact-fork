import type { ReactElement } from 'react';
import { cn } from '@openartifactsai/ui';
import { useSyncRetry } from './app/useSyncRetry.ts';
import { RETRYING_LABEL, SYNC_FAILED_LABEL } from './app/words.ts';
import { useDocument } from './state/document.ts';

/** A small embed has no toolbar to say a sync failed, so a corner of the page does. */
export function EmbedSyncDot(): ReactElement | null {
  const status = useDocument((state) => state.status);
  const retryable = useDocument((state) => state.retryable);
  const loadFailed = useDocument((state) => state.loadFailed);
  const { reloading, busy, press } = useSyncRetry();
  if (!loadFailed && (status === 'connecting' || !retryable)) return null;
  return (
    <button
      type="button"
      data-uncommentable=""
      className="fixed end-2 top-2 z-50 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-full bg-chrome px-2 py-1 text-[12px] text-chrome-muted shadow-chrome focus-visible:outline-2 focus-visible:outline-chrome-focus print:hidden"
      aria-busy={busy || undefined}
      onClick={press}
    >
      <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full bg-danger', reloading && 'animate-pulse')} />
      <span className="truncate">{busy ? RETRYING_LABEL : SYNC_FAILED_LABEL}</span>
    </button>
  );
}
