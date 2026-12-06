import { useEffect, useRef, useState } from 'react';
import type { AppUpdateAction, AppUpdateView } from '../../src/app-update.ts';
import { hasAppUpdate } from '../../src/app-update.ts';
import { errorInfo } from '../../src/errors.ts';
import type { WordsProps } from './types.ts';
import { timeOf, unwrap } from './service.ts';
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSwitch } from '@openartifactsai/library-page';

export function useAppUpdates() {
  const [view, setView] = useState<AppUpdateView | null>(null);
  useEffect(() => {
    let live = true;
    const stop = window.desktop.updates.onChange(next => { if (live) setView(next); });
    void window.desktop.updates.get().then(next => { if (live) setView(was => was ?? next); });
    return () => { live = false; stop(); };
  }, []);
  return view;
}

const percentOf = (view: AppUpdateView) => view.progress ? Math.min(100, Math.floor(100 * view.progress.received / view.progress.total)) : 0;
const bytesOf = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

export function SidebarUpdateButton({ t, view, onOpen }: WordsProps & { view: AppUpdateView | null; onOpen(): void }) {
  if (!hasAppUpdate(view) || !view?.release) return null;
  return (
    <button type="button" className="app-update-button" data-testid="app-update-button" onClick={onOpen} aria-haspopup="dialog"
      title={t(view.phase === 'ready' ? 'appUpdate.notice.ready' : 'appUpdate.notice.available', { version: view.release.version })}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="M8 2v8m-3-3 3 3 3-3M3 10v3h10v-3" />
      </svg>
      {view.phase === 'downloading' ? `${percentOf(view)}%` : t('appUpdate.sidebar')}
    </button>
  );
}

function DownloadProgress({ t, view }: WordsProps & { view: AppUpdateView }) {
  if (view.phase !== 'downloading' || !view.progress) return null;
  const { received, total, stage } = view.progress;
  return (
    <div className="app-update-progress" data-testid="app-update-progress" aria-live="polite">
      <div className="app-update-progress-text">
        <span>{t(stage === 'verify' ? 'appUpdate.verifying' : 'appUpdate.progress', { percent: String(percentOf(view)) })}</span>
        <span>{bytesOf(received)} / {bytesOf(total)}</span>
      </div>
      <progress max={total} value={received} aria-label={t('appUpdate.progressLabel')} />
    </div>
  );
}

/** A sidebar click starts the download and opens this window; closing it keeps a download running. */
export function AppUpdateDialog({ t, view, onClose }: WordsProps & { view: AppUpdateView | null; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  useEffect(() => { box.current?.focus(); }, []);
  const act = async (action: AppUpdateAction) => {
    setError('');
    try { await unwrap(window.desktop.updates.do(action)); }
    catch (failure) { setError(errorInfo(failure).message ?? String(failure)); }
  };
  if (!view) return null;
  return (
    <div className="scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="app-update-dialog settings-dialog" role="dialog" aria-modal="true" aria-labelledby="update-title"
        data-testid="app-update-dialog" tabIndex={-1} ref={box} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } }}>
        <div className="settings-head">
          <h2 id="update-title">{view.release ? t('appUpdate.available', { version: view.release.version }) : t('appUpdate.title')}</h2>
          <button type="button" className="button-quiet" aria-label={t('appUpdate.close')} onClick={onClose}>×</button>
        </div>
        <p className="row-hint">{t(`appUpdate.phase.${view.phase}`, { version: view.release?.version ?? '' })}</p>
        {view.release?.notes && <div className="app-update-notes">{view.release.notes}</div>}
        <DownloadProgress t={t} view={view} />
        {(error || view.error) && <p className="row-error" role="alert">{error || view.error}</p>}
        <div className="app-update-actions">
          <button type="button" className="button-quiet" data-testid="app-update-later" onClick={onClose}>{t('appUpdate.later')}</button>
          {view.phase === 'downloading' && view.progress?.stage === 'download' && (
            <button type="button" className="button-outline" data-testid="app-update-cancel" onClick={() => void act('cancel')}>{t('appUpdate.cancel')}</button>
          )}
          {view.release && ['available', 'error'].includes(view.phase) && (
            <button type="button" className="button-primary" data-testid="app-update-dialog-download" onClick={() => void act('download')}>{t('appUpdate.download')}</button>
          )}
          {view.phase === 'ready' && (
            <button type="button" className="button-primary" data-testid="app-update-dialog-install" onClick={() => void act('install')}>{t('appUpdate.install')}</button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Settings → Service & updates → Desktop application updates: this app's own version, where its updates stand, Check,
 * Download and Install, and its two preferences (separate from the runtime's policy, which the daemon keeps).
 */
export function AppUpdateSettings({ t, view }: WordsProps & { view: AppUpdateView | null }) {
  const [error, setError] = useState('');
  if (!view) return null;
  const { phase, release, unavailable } = view;
  const busy = ['checking', 'downloading', 'installing'].includes(phase);
  const act = async (action: AppUpdateAction, on?: boolean) => {
    setError('');
    try { await unwrap(window.desktop.updates.do(action, on)); }
    catch (failure) { setError(errorInfo(failure).message ?? String(failure)); }
  };
  return (
    <SettingsGroup title={t('appUpdate.title')} data-testid="app-update-settings" data-phase={phase}>
      <SettingsRow
        label={t('appUpdate.version', { version: view.current })}
        hint={<span data-testid="app-update-line" role="status">
          {t(unavailable ? `appUpdate.unavailable.${unavailable}` : `appUpdate.phase.${phase}`, { version: release?.version ?? '' })}
        </span>}
        detail={<>
          {view.checkedAt && <span className="oa-set-hint">{t('appUpdate.checked', { time: timeOf(t, view.checkedAt) })}</span>}
          <DownloadProgress t={t} view={view} />
          {(error || view.error) && <SettingsNote tone="danger" data-testid="app-update-error">{error || view.error}</SettingsNote>}
        </>}
      >
        <SettingsButton data-testid="app-update-check" disabled={!!unavailable || busy || phase === 'ready'}
          onClick={() => void act('check')}>{t('appUpdate.check')}</SettingsButton>
        {release && (phase === 'available' || phase === 'error') && (
          <SettingsButton variant="primary" data-testid="app-update-download" onClick={() => void act('download')}>{t('appUpdate.download')}</SettingsButton>
        )}
        {phase === 'ready' && (
          <SettingsButton variant="primary" data-testid="app-update-install" onClick={() => void act('install')}>{t('appUpdate.install')}</SettingsButton>
        )}
      </SettingsRow>
      {/* No updates for this system at all (Windows, Linux, an Intel Mac): nothing to check or download by itself. */}
      {unavailable !== 'platform' && (<>
        <SettingsRow label={t('appUpdate.autoCheck')} labelId="app-update-auto-check-label" hint={t('appUpdate.autoCheckHint')}>
          <SettingsSwitch checked={view.autoCheck} aria-labelledby="app-update-auto-check-label" data-testid="app-update-auto-check"
            onChange={(on) => void act('checking', on)} />
        </SettingsRow>
        <SettingsRow label={t('appUpdate.autoDownload')} labelId="app-update-auto-download-label" hint={t('appUpdate.autoDownloadHint')}>
          <SettingsSwitch checked={view.autoDownload} aria-labelledby="app-update-auto-download-label" data-testid="app-update-auto-download"
            onChange={(on) => void act('auto-download', on)} />
        </SettingsRow>
      </>)}
      {release && (
        <SettingsRow
          label={t('appUpdate.available', { version: release.version })}
          detail={release.notes && <details><summary>{t('appUpdate.notes')}</summary><p className="app-update-notes">{release.notes}</p></details>}
        >
          <SettingsButton variant="quiet" data-testid="app-update-notes" onClick={() => void act('notes')}>{t('appUpdate.github')}</SettingsButton>
        </SettingsRow>
      )}
    </SettingsGroup>
  );
}
