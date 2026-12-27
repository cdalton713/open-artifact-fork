/** Viewing: the open tab as its text stands, read-only, with no suggestion or comment over it; it follows new writes. */
import { committed, type DocState } from '@openartifactsai/docs-core';
import { toast } from '@openartifactsai/ui';
import { uiFormat } from '@openartifactsai/ui/language';
import { type ReactNode, useLayoutEffect, useState } from 'react';
import { docClient } from '../app/doc-client.ts';
import { VersionText } from '../history/VersionText.tsx';
import { MODE_WORDS, setViewing } from './mode.ts';
import { useViewedText } from './viewed.ts';

/** How long Viewing waits before opening the tab again after it could not be read. */
const RETRY_MS = 600;
/** Reads in a row that may fail before Viewing gives up. */
const MISSES = 2;

/** The tab's text with every open suggestion left out (an insertion not made, a deletion not done); null until it is open. */
function viewedNow(tab: string): DocState | null {
  const open = docClient().openTabOf(tab);
  return open && committed(open.sync.shadow);
}

function giveUp(): void {
  setViewing(false);
  toast.add({ id: 'viewing', title: MODE_WORDS.viewingFailed, type: 'error' });
}

export function ViewingPane({ tab }: { tab: string }): ReactNode {
  const [doc, setDoc] = useState(() => viewedNow(tab));
  // Before the page paints, so that no write falls between the first drawing and hearing them.
  useLayoutEffect(() => {
    let live = true;
    let misses = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Open as the editor opens it: only an open tab hears what is written to it.
    const open = () =>
      docClient().tab(tab).then(
        () => live && setDoc(viewedNow(tab)),
        () => {
          misses += 1;
          if (!live) return;
          if (misses > MISSES) giveUp();
          else timer = setTimeout(open, RETRY_MS * misses);
        },
      );
    if (!doc) void open();
    const stop = docClient().onShadow((id, shadow) => {
      if (id === tab && live) setDoc(committed(shadow));
    });
    return () => {
      live = false;
      clearTimeout(timer);
      stop();
    };
  }, [tab]);
  return (
    <div role="region" aria-label={uiFormat`${MODE_WORDS.viewing}, read-only`} data-testid="viewing-pane">
      {doc ? <VersionText doc={doc} followsDoc onDraw={view => useViewedText.setState({ text: view && { tab, view, doc: view.state.doc } })} /> : <div className="h-40" aria-busy="true" />}
    </div>
  );
}
