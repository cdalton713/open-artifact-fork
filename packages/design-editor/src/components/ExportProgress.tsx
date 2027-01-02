import { uiText } from '../i18n/locale.ts';
import { useRef } from 'react';
import { Loader2 } from 'lucide-react';
import { ChromeButton } from '@openartifactsai/editor-kit/react';
import { Button, DialogPanel } from '@openartifactsai/ui';
import { cancelExport, useExportProgress } from '../state/export-progress.ts';

/** Every page's export: the editor waits behind it, and Cancel (or Escape) is the one way out. */
function PagesExportDialog() {
  const job = useExportProgress(s => s.job);
  const popup = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const open = Boolean(job?.pages);
  if (job?.pages) opener.current = job.opener;
  const title = !job ? '' : job.saving ? uiText('Saving\u2026') : job.title;
  return (
    <DialogPanel ref={popup} open={open} onClose={(reason) => { if (reason === 'escape-key') cancelExport(); }} label={title} initialFocus={popup} data-pages-export=""
      finalFocus={() => document.hasFocus() && (opener.current?.isConnected ? opener.current : true)}>
      <div className="flex flex-col gap-3 p-5">
        <div role="status" className="text-[15px] font-semibold">{title}</div>
        <p className="text-fg-muted">{uiText('Export pauses while this tab is in the background.')}</p>
        <progress className="block h-1.5 w-full accent-chrome-accent" aria-label={uiText('Export progress')} aria-valuetext={title} {...(job?.total ? { value: job.completed, max: job.total } : {})} />
        <div className="flex justify-end">
          <Button data-testid="cancel-export" disabled={job?.saving} onClick={cancelExport}>{uiText('Cancel')}</Button>
        </div>
      </div>
    </DialogPanel>
  );
}

export function ExportProgress() {
  const job = useExportProgress(s => s.job);
  if (!job || job.pages) return <PagesExportDialog />;
  const title = job.saving ? uiText('Saving\u2026') : job.title;
  return (
    <div data-export-progress="" className="pointer-events-auto absolute top-16 left-1/2 z-50 flex max-w-[95%] -translate-x-1/2 items-center gap-3 rounded-[12px] bg-chrome py-2 pr-2 pl-3 text-[13px] text-chrome-fg shadow-chrome-popup"
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        cancelExport();
      }}>
      <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
      <div className="min-w-0">
        <div role="status" className="truncate font-medium">{title}{job.total > 1 && !job.saving ? ` \u00b7 ${Math.min(job.completed + 1, job.total)} / ${job.total}` : ''}</div>
        {job.total > 1 && <progress className="mt-1 block h-1 w-full accent-chrome-accent" aria-label={title} value={job.completed} max={job.total} />}
      </div>
      <ChromeButton disabled={job.saving} onClick={cancelExport} aria-label={uiText("Cancel export")} className="bg-chrome-hover">{uiText("Cancel")}</ChromeButton>
    </div>
  );
}
