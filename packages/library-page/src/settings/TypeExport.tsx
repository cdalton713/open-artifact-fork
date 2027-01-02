/**
 * Export: one of the person's own types (their types folder's, or a project's) zipped to share, as
 * `<id>-<version>.zip` (`types.pack`, answered as JSON). Anyone installs the file from Settings → Types → Install
 * type. One that does not pass the share check is not zipped: a dialog says what it lacks and gives the prompt that
 * has the person's agent fix it. Settings → Types and a template's details in Templates both offer it.
 */
import type { TypesPackJson } from '@openartifactsai/protocol';
import { useState, type ReactNode } from 'react';
import { Dialog } from '../components/Dialog.tsx';
import { CopyBlock, download, errorCode, errorText, useSettings } from './shared.tsx';
import { packBody, zipBytes, type ExportTarget } from './type-export.ts';

export { canExport, type ExportTarget } from './type-export.ts';

/**
 * Export, for a list of types: `run` zips one and downloads it, then says how it went through `onSaid`; `exporting`
 * is the id being zipped; `dialog` is what to render (the not-ready dialog, when one is open).
 */
export function useTypeExport(onSaid: (said: { tone: 'success' | 'danger'; text: string }) => void): {
  run(target: ExportTarget): Promise<void>;
  exporting: string | null;
  dialog: ReactNode;
} {
  const { api, t } = useSettings();
  const [exporting, setExporting] = useState<string | null>(null);
  const [notReady, setNotReady] = useState<{ target: ExportTarget; text: string } | null>(null);

  const run = async (target: ExportTarget) => {
    if (exporting) return;
    setExporting(target.id);
    try {
      const out = await api.call<TypesPackJson>('types.pack', { body: packBody(target) });
      download(zipBytes(out.data), out.name, 'application/zip');
      onSaid({ tone: 'success', text: t('typeExported', { name: out.name }) });
    } catch (failure) {
      if (errorCode(failure) === 'check_failed') setNotReady({ target, text: errorText(failure) });
      else onSaid({ tone: 'danger', text: t('couldNotExport', { error: errorText(failure) }) });
    }
    setExporting(null);
  };

  const dialog = notReady && (
    <Dialog label={t('exportNotReady', { type: notReady.target.title })} onClose={() => setNotReady(null)} testId="type-export-not-ready">
      <h2>{t('exportNotReady', { type: notReady.target.title })}</h2>
      <p>{t('exportNotReadyText')}</p>
      <pre className="oa-set-pre" data-testid="type-export-problems">
        {notReady.text}
      </pre>
      <span className="oa-set-hint">{t('exportFixHint')}</span>
      <CopyBlock text={t('exportFixPrompt', { id: notReady.target.id })} t={t} testId="type-export-fix-prompt" />
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" data-primary="true" onClick={() => setNotReady(null)}>
          {t('dialog.close')}
        </button>
      </div>
    </Dialog>
  );
  return { run, exporting, dialog };
}
