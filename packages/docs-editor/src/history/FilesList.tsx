/** The panel's Files: the pictures and other files added to the document's tabs; picking one opens its tab. */
import { committed, type DiskDoc, docFromDisk } from '@openartifactsai/docs-core';
import { Button } from '@openartifactsai/ui';
import { FileIcon } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { docClient } from '../app/doc-client.ts';
import { session } from '../app/session.ts';
import { orderedTabs, useDocs } from '../app/store.ts';
import { mediaSrc } from '../editor/node-views.ts';
import { openTab } from '../tabs/actions.ts';
import { type AddedFile, filesIn } from './files.ts';

/** How long the list waits after a write before reading the tabs again. */
const REFRESH_MS = 1200;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function FilesList(): ReactNode {
  const tabs = useDocs(state => state.project?.files ?? null);
  const order = tabs ? orderedTabs(tabs).map(tab => tab.id).join(' ') : '';
  const [files, setFiles] = useState<AddedFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reads = useRef(0);

  const read = useCallback(async () => {
    const call = ++reads.current;
    const ids = order ? order.split(' ') : [];
    try {
      const found = await Promise.all(ids.map(async id => filesIn(committed(docFromDisk((await session().doc.read(id)).doc as unknown as DiskDoc)), id)));
      if (call !== reads.current) return;
      setFiles(found.flat());
      setError(null);
    } catch (failure) {
      if (call !== reads.current) return;
      setError(messageOf(failure));
    }
  }, [order]);

  useEffect(() => {
    void read();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = docClient().onShadow(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void read(), REFRESH_MS);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [read]);

  let body: ReactNode;
  if (!files && error) {
    body = (
      <div role="alert" className="flex flex-col items-center gap-2 px-4 py-8 text-center">
        <div className="text-[13px] font-medium">Couldn’t load files</div>
        <div className="text-xs text-chrome-muted">{error}</div>
        <Button size="sm" onClick={() => void read()}>
          Try again
        </Button>
      </div>
    );
  } else if (!files) {
    body = (
      <div role="status" aria-label="Loading files" className="flex flex-col gap-3 px-2 py-2">
        {[0, 1].map(index => (
          <div key={index} className="flex items-center gap-2">
            <div className="size-9 animate-pulse rounded bg-chrome-hover" />
            <div className="h-3 w-1/2 animate-pulse rounded bg-chrome-hover" />
          </div>
        ))}
      </div>
    );
  } else if (files.length === 0) {
    body = <div className="px-4 py-8 text-center text-xs text-chrome-muted">Images, video, and other files added to this document will appear here.</div>;
  } else {
    body = files.map(file => <FileRow key={`${file.tab}:${file.key}`} file={file} tabName={tabs?.find(tab => tab.id === file.tab)?.name ?? ''} />);
  }
  return (
    <div role="group" aria-label="Files" className="min-h-0 flex-1 overflow-y-auto px-2 py-2" data-testid="files-list">
      {body}
    </div>
  );
}

function FileRow({ file, tabName }: { file: AddedFile; tabName: string }): ReactNode {
  const src = file.mime.startsWith('image/') || !file.mime ? mediaSrc(file.attrs) : '';
  return (
    <button
      type="button"
      data-testid="files-row"
      onClick={() => openTab(file.tab)}
      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-chrome-hover focus-visible:outline-2 focus-visible:outline-chrome-focus"
    >
      <span className="grid size-9 flex-none place-items-center overflow-hidden rounded bg-chrome-hover text-chrome-muted">
        {src ? <img src={src} alt="" className="size-full object-cover" /> : <FileIcon className="size-4" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-chrome-fg">{file.name}</span>
        {tabName ? <span className="block truncate text-[11px] text-chrome-muted">{tabName}</span> : null}
      </span>
    </button>
  );
}
