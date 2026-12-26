/**
 * Doctor's check of local copies (`local-copies`): for each site, how many syncs had something to do since the counting
 * began, how many of them found changes on both sides, and how many of those a person had to settle. The daemon counts
 * them in `replicas/counts.json`; they say whether syncing more often by itself (`sharing.syncEvery`) is worth it here.
 * They are read from this computer and sent nowhere.
 */

import { join } from 'node:path';
import type { DoctorCheck } from './doctor.ts';
import { ReplicaStore, type SyncCounts } from './replica/store.ts';

const times = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

function countsLine(site: string, { since, syncs, both, joined, asked }: SyncCounts): string {
  const line = `Local copies on ${site}: ${times(syncs, 'sync')} with changes since ${since.slice(0, 10)}`;
  if (!both) return `${line}, none with changes on both sides`;
  return `${line}, ${both} with changes on both sides (${joined} joined them in one file, ${asked} asked you to choose)`;
}

const localCopies: DoctorCheck = {
  id: 'local-copies',
  title: 'Local copies',
  run: ({ home }) => {
    const counts = [...new ReplicaStore(join(home, 'replicas')).counts()].sort(([a], [b]) => (a < b ? -1 : 1));
    if (!counts.length) return { status: 'ok', message: 'Local copies: nothing synced yet' };
    return counts.map(([site, counted]) => ({ status: 'ok' as const, message: countsLine(site, counted) }));
  },
};

export const SYNC_CHECKS: readonly DoctorCheck[] = [localCopies];
