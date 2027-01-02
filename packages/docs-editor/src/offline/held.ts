/** What can't be done while the server is out of reach: its reason, and the note a press on it gets. */
import { toast } from '@openartifactsai/ui';
import { isCutOff, useCutOff } from './connection.ts';
import { NEEDS_CONNECTION } from './words.ts';

/** True, with a note saying why, while the server is out of reach. */
export function heldOffline(): boolean {
  if (!isCutOff()) return false;
  toast.add({ id: 'needs-connection', title: NEEDS_CONNECTION, type: 'info' });
  return true;
}

/** Why a control that needs the server is off now; undefined while it isn't. */
export const useHeldReason = (): string | undefined => (useCutOff() ? NEEDS_CONNECTION : undefined);
