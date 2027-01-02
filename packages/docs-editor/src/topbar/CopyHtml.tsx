/**
 * Copy HTML where the page offers it itself: a row of its Export menu, and on a shared snapshot, whose Shell has no
 * Export page, a button among the cards over the page.
 */
import { ChromeMenuItem, TipButton } from '@openartifactsai/editor-kit/react';
import { ClipboardCopy } from 'lucide-react';
import type { ReactNode } from 'react';
import { useDocShell } from '../app/shell.ts';
import { useDocs } from '../app/store.ts';
import { COPYING, copyHtml, useMayCopyHtml, useSnapshot } from './copy-html.ts';
import { COPY_HTML, COPY_HTML_ABOUT, COPYING_HTML } from './html-copy.ts';
import { useTopBar } from './store.ts';

export function CopyHtmlItem(): ReactNode {
  const exporting = useTopBar(state => state.exporting);
  return (
    <ChromeMenuItem disabled={exporting !== null} description={COPY_HTML_ABOUT} onSelect={() => void copyHtml()}>
      {exporting === COPYING ? COPYING_HTML : COPY_HTML}
    </ChromeMenuItem>
  );
}

export function CopyHtmlButton(): ReactNode {
  const framed = useDocShell(state => state.draws.has('formats'));
  const snapshot = useSnapshot(state => state.pictures !== null);
  const ready = useDocs(state => state.phase.kind === 'ready');
  const busy = useTopBar(state => state.exporting !== null);
  if (!useMayCopyHtml() || !framed || !snapshot || !ready) return null;
  return (
    <TipButton square tip={`${COPY_HTML}. ${COPY_HTML_ABOUT}`} aria-label={COPY_HTML} disabled={busy} data-copy-html="" onClick={() => void copyHtml()}>
      <ClipboardCopy className="size-4" strokeWidth={1.5} />
    </TipButton>
  );
}
