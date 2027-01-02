import { useEffect, useRef, type ReactElement } from 'react';
import { LoaderCircle } from 'lucide-react';
import { announce } from '@openartifactsai/editor-kit';
import { uiText } from '../i18n/locale.ts';
import { useDocument } from '../state/document.ts';
import { useSyncRetry } from './useSyncRetry.ts';
import { RETRYING_LABEL } from './words.ts';

const LOAD_FAILED_TEXT = uiText('The latest content failed to load');

/** In place of the content when none of it loaded. It stays while the content loads again, so Retry keeps its focus. */
export function LoadFailedNotice(): ReactElement {
  const { reloading, busy, press } = useSyncRetry();
  // Said when it first fails and after each press that fails too, not after the tries it makes by itself.
  const say = useRef(true);
  useEffect(() => {
    if (reloading || !say.current) return;
    say.current = false;
    announce(LOAD_FAILED_TEXT);
  }, [reloading]);
  return (
    <div className="flex justify-center px-6 pt-10" data-uncommentable="">
      <div className="relative inline-flex items-center gap-2 rounded-control border border-line bg-surface px-3 py-1.5 text-xs text-fg-muted" data-dash-load-failed="">
        {reloading ? <LoaderCircle className="absolute end-full top-1/2 me-2 -mt-2 size-4 animate-spin" aria-hidden /> : null}
        {LOAD_FAILED_TEXT}
        <button
          type="button"
          className="text-fg underline underline-offset-2 hover:text-accent aria-busy:text-fg-muted"
          aria-busy={busy || undefined}
          aria-label={busy ? RETRYING_LABEL : undefined}
          onClick={(event) => {
            say.current = true;
            press(event);
          }}
        >
          {uiText('Retry')}
        </button>
      </div>
    </div>
  );
}
