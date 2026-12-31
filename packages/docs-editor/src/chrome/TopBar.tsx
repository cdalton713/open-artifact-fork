/**
 * The bar over the doc: its name and whether everything is saved.
 *
 * The save state is only shown when something needs the person's attention: edits that aren't saved, a connection
 * being retried, or a page that may no longer save. Opening, saving, syncing and saved are said to screen readers only.
 * Words the server would not take are named in a notice.
 */
import { blockTrackpadZoom } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { useDocShell } from '../app/shell.ts';
import { session } from '../app/session.ts';
import { getDocs, useDocs } from '../app/store.ts';
import { type SyncStatus, onUnsavedWords } from '../sync/tab-sync.ts';
import { droppedNotice, restoredBy } from '../saving/words.ts';
import { keepWords } from '../saving/kept-words.ts';
import { offerKeptText } from '../saving/kept-offer.ts';
import { onTakenText } from '../app/doc-client.ts';
import { useConnection } from '../offline/connection.ts';
import { usePillFacts } from '../offline/OfflinePill.tsx';
import { pillWords } from '../offline/words.ts';
import { DocTitle } from '../topbar/DocTitle.tsx';
import { Slot } from './Slot.tsx';
import { uiText } from '@openartifactsai/ui/language';

type SaveChip = SyncStatus | 'opening' | 'readOnly';

/** What the chip says on screen; the states left out are not shown. */
const SHOWN: Partial<Record<SaveChip, string>> = {
  unsaved: uiText('Unsaved changes'),
  reconnecting: uiText('Reconnecting…'),
  stopped: uiText('Changes can’t be saved'),
};

/** What screen readers are told. */
const SPOKEN: Record<SaveChip, string> = {
  opening: uiText('Opening…'),
  saving: uiText('Saving…'),
  syncing: uiText('Syncing…'),
  saved: uiText('All changes saved'),
  unsaved: uiText('Unsaved changes'),
  reconnecting: uiText('Reconnecting…'),
  stopped: uiText('Changes can’t be saved'),
  readOnly: uiText('Read only'),
};

/** How long a quiet state has to last before it is read out, so typing doesn't set off "Saving…, saved" each time. */
const QUIET_SPEAK_MS = 1000;

function useSaveChip(): SaveChip {
  const phase = useDocs(state => state.phase.kind);
  const writable = useDocs(state => state.writable);
  const status = useDocs(state => (state.activeTab ? state.saving[state.activeTab] : undefined));
  if (phase !== 'ready') return 'opening';
  if (status === 'stopped') return 'stopped';
  // The title's access badge already shows "View only" or "Can comment" on screen.
  if (!writable) return 'readOnly';
  return status ?? 'saved';
}

/** Whether the person restored an earlier version of the tab after its rev `since`; no when that can't be read. */
const restoredHere = (tab: string, since: number): Promise<boolean> =>
  session().doc.history(tab).then(
    ({ versions }) => restoredBy(versions, getDocs().me?.id, since),
    () => false,
  );

export function TopBar(): ReactNode {
  const framed = useDocShell(state => state.draws.has('formats'));
  const chip = useSaveChip();
  const offline = usePillFacts();
  const kept = useConnection(state => state.kept);
  // Edits kept in this browser are the offline mark's to tell.
  const shown = (kept && chip !== 'stopped' ? null : SHOWN[chip]) ?? null;
  const says = offline ? pillWords(offline) : SPOKEN[chip];
  const [spoken, setSpoken] = useState(says);

  useEffect(() => {
    if (shown || offline) {
      setSpoken(says);
      return;
    }
    const timer = setTimeout(() => setSpoken(says), QUIET_SPEAK_MS);
    return () => clearTimeout(timer);
  }, [says, !!shown, !!offline]);

  useEffect(
    () =>
      onUnsavedWords((words, tab, reason, since) => {
        const kept = !!words.trim();
        if (kept) keepWords(tab, words);
        const told = kept || reason ? toast.add(droppedNotice(words, reason, kept)) : undefined;
        if (!reason) void restoredHere(tab, since).then(restored => restored && toast.add({ id: told, ...droppedNotice(words, 'restored', kept) }));
      }),
    [],
  );

  useEffect(() => onTakenText(offerKeptText), []);

  if (framed) return <span className="sr-only" role="status">{spoken}</span>;
  return (
    <header ref={blockTrackpadZoom} data-doc-top-bar="" className="flex h-12 flex-none items-center gap-3 border-b border-chrome-line bg-chrome px-3">
      <DocTitle />
      <div className="flex-1" />
      <div className="text-xs text-chrome-muted" data-save-status={chip}>
        <span className="sr-only" role="status" aria-live="polite">
          {spoken}
        </span>
        {shown ? (
          <span aria-hidden className="inline-flex items-center gap-1.5">
            <span className={`size-1.5 rounded-full ${chip === 'reconnecting' ? 'bg-chrome-muted' : 'bg-amber-500'}`} />
            {shown}
          </span>
        ) : null}
      </div>
      <Slot name="topBar" />
    </header>
  );
}
