/** The keyboard shortcuts sheet: ⌘/ (or ?) and the More menu open it. */
import { isApplePlatform } from '@openartifactsai/editor-kit';
import { ShortcutsSheet } from '@openartifactsai/editor-kit/react';
import type { ReactNode } from 'react';
import { setDocs, useDocs } from '../app/store.ts';
import { useZoom } from '../page/zoom.ts';
import { keyLabel, shortcutGroups } from './shortcuts.ts';
import { uiText } from '@openartifactsai/ui/language';

export function ShortcutsDialog(): ReactNode {
  const open = useDocs(state => state.shortcuts);
  const apple = isApplePlatform();
  const zoomKeys = !useZoom(state => state.keysLeft) && globalThis.matchMedia?.('(pointer: coarse)').matches !== true;
  const groups = shortcutGroups(zoomKeys, apple).map(group => ({
    title: group.title,
    rows: group.rows.map(row => ({ ...row, keys: row.typed ? row.keys : row.keys.map(key => keyLabel(key, apple)) })),
  }));
  return <ShortcutsSheet open={open} onOpenChange={next => setDocs({ shortcuts: next })} title={uiText('Keyboard shortcuts')} groups={groups} joiners={{ or: uiText('or'), to: uiText('to') }} />;
}

/** ⌘/ shows or hides the sheet. */
export function toggleShortcuts(): boolean {
  setDocs(state => ({ shortcuts: !state.shortcuts }));
  return true;
}
