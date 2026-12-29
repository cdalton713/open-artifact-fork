/** Every note of the last export, listed; Done or Escape closes it. */

import { uiText } from '../i18n/locale.ts';
import { Button, Dialog } from '@openartifactsai/ui';
import { useLayoutEffect, type ReactNode } from 'react';
import { useExportProgress } from '../state/export-progress.ts';
import { useExportNotes } from '../state/export-notes.ts';

export function ExportNotesDialog(): ReactNode {
  const notes = useExportNotes((s) => s.notes);
  const close = useExportNotes((s) => s.close);
  useLayoutEffect(() => {
    const sync = () => useExportNotes.getState().hold(document.hidden || Boolean(useExportProgress.getState().job?.pages));
    const unsubscribe = useExportProgress.subscribe(sync);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', sync);
      useExportNotes.getState().close();
    };
  }, []);
  return (
    <Dialog
      open={notes !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={uiText("Export notes")}
      className="w-[min(26rem,calc(100vw-2rem))]"
      footer={
        <Button variant="primary" onClick={close}>
          {uiText("Done")}
        </Button>
      }
    >
      <ul data-export-notes="" className="flex list-disc flex-col gap-1 pl-5 text-[13px]">
        {(notes ?? []).map((text, index) => (
          <li key={index}>{text}</li>
        ))}
      </ul>
    </Dialog>
  );
}
