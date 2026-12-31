/** What the page does while it can't reach its server, and once it does again. */
import { docFromDisk, type DiskDoc, walk } from '@openartifactsai/docs-core';
import { toast } from '@openartifactsai/ui';
import { onLateEdits } from '../app/doc-client.ts';
import { inCard } from '../app/embedded.ts';
import { session } from '../app/session.ts';
import { fillSlot } from '../app/slots.ts';
import { getDocs, useDocs } from '../app/store.ts';
import { addEditorExtension } from '../editor/DocEditor.tsx';
import { type CaughtUp, onCaughtUp, onRejoined, type Rejoin } from '../sync/tab-sync.ts';
import { onTooOld } from '../sync/wal.ts';
import { keepCaughtUp } from './caught-up.ts';
import { anyChange, changesSince } from './changes.ts';
import { rememberClashes } from './clashes.ts';
import { watchConnection, wasCutOff } from './connection.ts';
import { watchDeletedTabs } from './deleted-tab.ts';
import { heardLate } from './late-note.ts';
import type { MergeNotice } from './merge-words.ts';
import { CHOICE_NOT_APPLIED, sayLost, sayMerged } from './notices.ts';
import { watchOtherPages } from './other-pages.ts';
import { watchReturnedTabs } from './returned-tabs.ts';
import { type Sought, type Writer, writersOf } from './writers.ts';
import { FloatingOfflinePill, OfflinePill } from './OfflinePill.tsx';
import { othersWordsPlugin } from './others-words.ts';
import './others-words.css';

fillSlot('pageBar', 'offline', OfflinePill, 5);
fillSlot('float', 'offline', FloatingOfflinePill, 4);
addEditorExtension({ plugins: () => [othersWordsPlugin()] });

const stopWaiting = useDocs.subscribe(state => {
  if (state.phase.kind !== 'ready') return;
  stopWaiting();
  watchConnection();
  watchDeletedTabs();
  watchReturnedTabs();
  watchOtherPages();
});

/** How long the names of the other writers may hold up what is said. */
const NAMES_MS = 3000;

async function writers(sought: readonly Sought[], since: number, tab: string): Promise<Writer[]> {
  const none = sought.map((): Writer => ({}));
  const { doc } = session();
  const read = writersOf(sought, since, {
    versions: async () => (await doc.history(tab)).versions,
    read: async rev => docFromDisk((await doc.version(tab, rev)).doc as unknown as DiskDoc),
    ...(getDocs().me ? { me: getDocs().me!.id } : {}),
  }).catch(() => none);
  return Promise.race([read, new Promise<Writer[]>(done => setTimeout(done, NAMES_MS, none))]);
}

/** Edits the page made apart met others' in one place: the cards say so at once, a note once it knows whose they are. */
async function tellRejoined({ from, clashes, kept, aside, toCheck, undecided }: Rejoin, tab: string): Promise<void> {
  if (undecided.length) toast.add({ title: CHOICE_NOT_APPLIED, type: 'info' });
  rememberClashes(Object.fromEntries(clashes.map(({ suggestion, kind, mine, theirs }) => [suggestion, { kind, mine, theirs }])));
  const met: Array<{ sought?: Sought; notice: MergeNotice }> = [
    ...aside.map(({ block, gone }) => ({ sought: gone ? { kind: 'line' as const, block: gone, theirs: '' } : { kind: 'words' as const, block, theirs: '' }, notice: { tab, block, kind: 'aside' as const } })),
    ...clashes.map(({ suggestion, block, kind, theirs }) => ({ sought: { kind, block, theirs }, notice: { tab, block, kind, suggestion } })),
    ...kept.map(({ block, text }) => ({ sought: { kind: 'words' as const, block, theirs: text }, notice: { tab, block, kind: 'kept' as const, text } })),
    ...toCheck.map((one): { sought?: Sought; notice: MergeNotice } => {
      const { block, text } = one;
      if (one.kind === 'rejected') return { sought: { kind: 'decided', block, theirs: one.rejected }, notice: { tab, block, text, kind: one.kind, suggestion: one.suggestion } };
      if (one.kind === 'suggested') return { sought: { kind: 'suggestion', block, theirs: one.suggestion }, notice: { tab, block, text, kind: one.kind, suggestion: one.suggestion } };
      return { notice: { tab, block, text, kind: one.kind } };
    }),
  ];
  const sought = met.flatMap(one => (one.sought ? [one.sought] : []));
  const names = await writers(sought, from, tab);
  rememberClashes(Object.fromEntries(clashes.map(({ suggestion, kind, mine, theirs }, index) => [suggestion, { kind, mine, theirs, ...names[aside.length + index] }])));
  sayMerged(met.map(one => ({ ...one.notice, ...(one.sought ? names[sought.indexOf(one.sought)] : {}) })));
}

onRejoined((found, tab) => void tellRejoined(found, tab));
onTooOld(sayLost);

/** Others wrote while the page said it was cut off: it lists what, and whose. */
async function tellCaughtUp({ before, shown, after, from }: CaughtUp, tab: string): Promise<void> {
  if (!wasCutOff()) return;
  const changes = changesSince({ before, shown, after });
  if (!anyChange(changes)) return;
  const { removed, added, words } = changes;
  const lines = new Set([...walk(after.blocks)].map(({ block }) => block.id));
  const sought = [
    ...words.map(({ block, text }): Sought => ({ kind: 'words', block, theirs: text })),
    ...removed.map(({ block, was, line }): Sought => (line && !lines.has(line) ? { kind: 'line', block: line, theirs: was } : { kind: 'words', block: block ?? '', theirs: '' })),
    ...added.map(({ block, text }): Sought => ({ kind: 'words', block: block ?? '', theirs: text })),
  ];
  const by = await writers(sought, from, tab);
  const names = [...new Set(by.flatMap(({ by }) => (by ? [by] : [])))];
  keepCaughtUp(tab, changes, words.map((one, index) => ({ ...one, ...(by[index]?.by ? { by: by[index].by } : {}) })), names);
}

onCaughtUp((found, tab) => void tellCaughtUp(found, tab));

if (!inCard) onLateEdits((tab, madeAt, wroteAt) => heardLate(tab, madeAt, wroteAt, async tab => (await session().doc.history(tab)).versions));
