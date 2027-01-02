import { useEffect, useState, type MouseEvent } from 'react';
import { useDocument } from '../state/document.ts';
import { retrySync } from '../sync/index.ts';
import { noteLoadRetry } from './load-retry.ts';

/** The words that offer to sync again, and what a press on them does. */
export interface SyncRetry {
  /** Content that didn't load is loading again: the words stay, with a spinner. */
  reloading: boolean;
  /** It is loading again and the viewer pressed: the button is busy. */
  busy: boolean;
  press: (event: MouseEvent<HTMLButtonElement>) => void;
}

/** A press while the content is already loading again only marks the button busy; it starts no second load. */
export function useSyncRetry(): SyncRetry {
  const status = useDocument((state) => state.status);
  const loadFailed = useDocument((state) => state.loadFailed);
  const [pressed, setPressed] = useState(false);
  const reloading = loadFailed && status === 'connecting';
  useEffect(() => {
    if (!reloading) setPressed(false);
  }, [reloading]);
  return {
    reloading,
    busy: reloading && pressed,
    press: (event) => {
      if (status !== 'ready') noteLoadRetry(event.currentTarget === document.activeElement);
      if (loadFailed) setPressed(true);
      if (!reloading) retrySync();
    },
  };
}
