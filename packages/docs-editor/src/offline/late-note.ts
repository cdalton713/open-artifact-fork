/** The note on others' offline edits that came late: whose they are, from when, and the version that holds them. */
import type { DocVersion } from '@openartifactsai/runtime/doc-api';
import { toast } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { getDocs } from '../app/store.ts';
import { openVersion } from '../history/data.ts';
import { dateLocale } from '../i18n/dates.ts';
import { lateVersion, useLateEdits, worthTelling } from './late-edits.ts';

/** Edits made offline come in several calls: the versions are read once they had time to. */
const SETTLE_MS = 2000;
const AGAIN_MS = 30_000;
const NOTE_MS = 15_000;

const told = new Set<string>();

async function tell(tab: string, madeAt: number, versions: (tab: string) => Promise<readonly DocVersion[]>, again: boolean): Promise<void> {
  const late = lateVersion(await versions(tab).catch(() => []), madeAt, getDocs().me?.id);
  if (!late) {
    if (again) setTimeout(() => void tell(tab, madeAt, versions, false), AGAIN_MS);
    return;
  }
  const { version, name } = late;
  if (!name) return;
  useLateEdits.setState(({ by }) => ({ by: { ...by, [version.user!]: { madeAt, savedAt: Date.parse(version.at) } } }));
  const when = new Date(madeAt).toLocaleString(dateLocale(), { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  toast.add({
    id: `late ${tab} ${version.user!}`,
    type: 'info',
    title: uiFormat`${name}’s offline edits from ${when} are now in this doc. Some may be older than yours.`,
    timeout: NOTE_MS,
    actionProps: { children: uiText('Show'), onClick: () => openVersion(tab, version.rev) },
  });
}

/** Someone's edits made offline from `madeAt` on were saved to `tab`, which the person last wrote in at `wroteAt`. */
export function heardLate(tab: string, madeAt: number, wroteAt: number, versions: (tab: string) => Promise<readonly DocVersion[]>): void {
  const key = `${tab} ${madeAt}`;
  if (told.has(key) || !worthTelling(madeAt, wroteAt, Date.now())) return;
  told.add(key);
  setTimeout(() => void tell(tab, madeAt, versions, true), SETTLE_MS);
}
