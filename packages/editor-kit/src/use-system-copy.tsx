/**
 * How an installed design system's copy compares with the system it came from (Design, Slides): asked of the host
 * when the copy is shown, again whenever the window comes back to the front or the copy's files change, and refreshed
 * by `sync`. Anyone who can open the artifact sees the answer; only its owner and editors sync, or have the host sync
 * it from now on (`setAutomatic`); the host refuses the others.
 */

import { useCallback, useEffect, useState } from 'react';
import type { ArtifactCapability, SystemCopyAction, SystemCopyStatus } from '@openartifactsai/runtime';

export interface SystemCopy {
  /** Null while the first answer is on its way. */
  status: SystemCopyStatus | null;
  /** The last ask or sync failed. */
  failed: 'status' | 'sync' | null;
  busy: boolean;
  /** Copies the changed files again (after `beforeSync`, e.g. saving what the page holds). */
  sync(): Promise<void>;
  /** Turns automatic sync on (which syncs the copy too, so also after `beforeSync`) or off. */
  setAutomatic(on: boolean): Promise<void>;
}

/** The copies shown on this page: what one of them is answered after an action is the answer for the others too. */
const shown = new Set<(namespace: string, status: SystemCopyStatus) => void>();

/**
 * The copy status of system `namespace`, or null where the host compares no copies. `copiedAt` re-asks after a new
 * copy was made.
 */
export function useSystemCopy(artifact: Pick<ArtifactCapability, 'systemCopy'> & Partial<Pick<ArtifactCapability, 'onChange'>>, namespace: string, copiedAt?: string, beforeSync?: () => Promise<unknown>): SystemCopy | null {
  const copy = artifact.systemCopy;
  const onChange = artifact.onChange;
  const [status, setStatus] = useState<SystemCopyStatus | null>(null);
  const [failed, setFailed] = useState<SystemCopy['failed']>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!copy) return;
    let active = true;
    const refresh = (): void => {
      copy(namespace, 'status').then(
        (value) => {
          if (!active) return;
          setStatus(value);
          setFailed(null);
        },
        () => active && setFailed('status'),
      );
    };
    refresh();
    window.addEventListener('focus', refresh);
    const answered = (of: string, value: SystemCopyStatus): void => {
      if (of !== namespace) return;
      setStatus(value);
      setFailed(null);
    };
    shown.add(answered);
    // Synced from another page, automatically, or changed by an agent.
    const folder = `project/ds/${namespace}/`;
    const unsubscribe = onChange?.(({ changes }) => {
      if (Object.keys(changes).some((path) => path.startsWith(folder))) refresh();
    });
    return () => {
      active = false;
      shown.delete(answered);
      unsubscribe?.();
      window.removeEventListener('focus', refresh);
    };
  }, [copy, onChange, namespace, copiedAt]);
  const ask = useCallback(async (action: SystemCopyAction) => {
    if (!copy) return;
    setBusy(true);
    try {
      if (action !== 'auto-off') await beforeSync?.();
      const value = await copy(namespace, action);
      for (const answered of shown) answered(namespace, value);
    } catch {
      setFailed('sync');
    } finally {
      setBusy(false);
    }
  }, [copy, namespace, beforeSync]);
  const sync = useCallback(() => ask('sync'), [ask]);
  const setAutomatic = useCallback((on: boolean) => ask(on ? 'auto-on' : 'auto-off'), [ask]);
  return copy ? { status, failed, busy, sync, setAutomatic } : null;
}
