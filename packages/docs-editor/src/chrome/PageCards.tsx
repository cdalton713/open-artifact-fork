/**
 * The cards at the top of the page, over the text: the tabs at the left, and at the right how the page shows (the mode,
 * the zoom). On a phone the mode sits at the foot of the page instead, and the tabs are in PageBar.tsx. Inside another
 * artifact the cards show only while the keyboard is on them; a page that names the tab to show has the doc leave its tab
 * list out, and one that asks for the writing tools keeps the mode in sight, with whether the words are saved.
 */
import { Card, ChromeDivider } from '@openartifactsai/editor-kit/react';
import { cn } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import { type ReactNode } from 'react';
import { inCard } from '../app/embedded.ts';
import { type SavedState, savedState, useHost } from '../app/host.ts';
import { PHONE_QUERY, useMedia } from '../app/media.ts';
import { useDocShell } from '../app/shell.ts';
import { slotViews } from '../app/slots.ts';
import { useDocs } from '../app/store.ts';
import { docComments } from '../comments/store.ts';
import { useVersionPreviewing } from '../history/store.ts';
import { useSelbarSignals } from '../selbar/watch.ts';
import { DocTitle } from '../topbar/DocTitle.tsx';
import { useTopBar } from '../topbar/store.ts';
import { Slot } from './Slot.tsx';

const TABS = ['tabs-picker', 'offline'];
const MODE = 'suggest-mode';
const AWAY = 'pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 has-[[data-popup-open]]:opacity-100';

/** Over the page's top left corner, above the tabs when they show beside the text; beside it, that the page is offline. */
export function TabsCard(): ReactNode {
  const phone = useMedia(PHONE_QUERY);
  // The page that shows this doc in itself names the tab: the list of tabs is that page's to show.
  const theirs = useHost(state => inCard && state.tab !== null);
  if (phone) return null;
  return (
    <div className={cn('absolute left-2 top-[3px] z-30 flex max-w-[calc(100%-12rem)] empty:hidden', inCard && AWAY)} data-doc-page-card="tabs">
      <Slot name="pageBar" only={theirs ? TABS.filter(key => key !== 'tabs-picker') : TABS} />
    </div>
  );
}

const SAVED_WORDS: Record<SavedState, string | null> = {
  saved: uiText('All changes saved'),
  saving: uiText('Saving…'),
  unsaved: uiText('Unsaved changes'),
  reconnecting: uiText('Reconnecting…'),
  stopped: uiText('Changes can’t be saved'),
  readonly: null,
};

/** Whether the words are saved, for a doc written in inside another artifact's page: no Shell bar says it there. */
function SavedMark(): ReactNode {
  const state = useDocs(docs => savedState(docs.saving, docs.writable));
  const words = SAVED_WORDS[state];
  if (!words) return null;
  return (
    <span className={cn('select-none whitespace-nowrap px-1.5 text-xs', state === 'saved' || state === 'saving' ? 'text-chrome-muted' : 'text-danger')} data-doc-saved={state}>
      {words}
    </span>
  );
}

/** Over the page's top right corner, left of the panels beside it: Editing or Suggesting, then the zoom. */
export function ViewCard(): ReactNode {
  const framed = useDocShell(state => state.draws.has('formats'));
  const renaming = useTopBar(state => state.renaming);
  const phone = useMedia(PHONE_QUERY);
  const writing = useHost(state => inCard && state.writing);
  if (phone) return null;
  const keys = slotViews('pageBar')
    .map(({ key }) => key)
    .filter(key => !TABS.includes(key) && key !== MODE);
  return (
    <div className={cn('absolute right-2 top-[3px] z-30 flex items-center gap-0.5 empty:hidden', inCard && !writing && AWAY)} data-doc-page-card="view">
      {/* Rename from the Shell's menu edits the name here; the rest of the doc's bar is the Shell's. */}
      {framed && renaming ? <DocTitle /> : null}
      {writing ? <SavedMark /> : null}
      <Slot name="pageBar" only={[MODE]} />
      <ChromeDivider className="first:hidden" />
      <Slot name="pageBar" only={keys} />
    </div>
  );
}

/** Whether a phone's page has the mode at its foot: for someone who may edit, while nothing else takes that place. */
export function usePhoneModeShown(): boolean {
  const phone = useMedia(PHONE_QUERY);
  const writable = useDocs(state => state.writable);
  const ready = useDocs(state => state.phase.kind === 'ready');
  const previewing = useVersionPreviewing();
  const marking = docComments.store(state => state.on);
  return phone && !inCard && writable && ready && !previewing && !marking;
}

/** On a phone, over the page's bottom right corner, in reach of the thumb: Editing, Suggesting or Viewing. */
export function PhoneModeCard(): ReactNode {
  const shown = usePhoneModeShown();
  // The toolbar for selected words takes its place.
  const docked = useSelbarSignals(state => state.docked > 0);
  if (!shown || docked) return null;
  return (
    <div className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] right-3 z-30" data-doc-page-card="mode">
      <Card role="toolbar" aria-label={uiText('Mode')} className="p-1 [&_button]:h-9">
        <Slot name="pageBar" only={[MODE]} />
      </Card>
    </div>
  );
}
