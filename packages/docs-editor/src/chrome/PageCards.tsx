/**
 * The cards at the top of the page, over the text: the tabs at the left, and at the right how the page shows (Editing
 * or Suggesting, the zoom) with, inside the Shell, what the doc's own top bar would hold. On a phone, PageBar.tsx.
 */
import { Card } from '@openartifactsai/editor-kit/react';
import { type ReactNode } from 'react';
import { PHONE_QUERY, useMedia } from '../app/media.ts';
import { useDocShell } from '../app/shell.ts';
import { slotViews } from '../app/slots.ts';
import { AccessBadge, DocTitle } from '../topbar/DocTitle.tsx';
import { useTopBar } from '../topbar/store.ts';
import { Slot } from './Slot.tsx';

const TABS = ['tabs-picker'];

/** Over the page's top left corner, above the tabs when they show beside the text. */
export function TabsCard(): ReactNode {
  const phone = useMedia(PHONE_QUERY);
  if (phone) return null;
  return (
    <Card className="absolute left-3 top-3 z-30 p-0.5 empty:hidden" data-doc-page-card="tabs">
      <Slot name="pageBar" only={TABS} />
    </Card>
  );
}

/** Over the page's top right corner, left of the panels beside it. */
export function ViewCard(): ReactNode {
  const framed = useDocShell(state => state.draws.has('formats'));
  const renaming = useTopBar(state => state.renaming);
  const phone = useMedia(PHONE_QUERY);
  if (phone) return null;
  const keys = slotViews('pageBar')
    .map(({ key }) => key)
    .filter(key => !TABS.includes(key));
  return (
    <Card className="absolute right-3 top-3 z-30 gap-0.5 p-0.5 empty:hidden" data-doc-page-card="view">
      <Slot name="pageBar" only={keys} />
      {framed && (
        <>
          {renaming ? <DocTitle /> : <AccessBadge />}
          <Slot name="topBar" only={['presence', 'more']} />
        </>
      )}
    </Card>
  );
}
