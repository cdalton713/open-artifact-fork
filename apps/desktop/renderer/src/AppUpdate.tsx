import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AppUpdateAction, AppUpdateView } from '../../src/app-update.ts';
import { hasAppUpdate, newestStaged, updatesWithApp } from '../../src/app-update.ts';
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

const percentOf = (view: AppUpdateView) => view.progress?.total ? Math.min(100, Math.floor(100 * view.progress.received / view.progress.total)) : 0;
const bytesOf = (bytes: number) => `${(Math.max(bytes, 0.1 * 1024 * 1024) / (1024 * 1024)).toFixed(1)} MB`;
/** Where the update stands, in a sentence: what there is to download, and what finishes one that is in place. */
function phaseLine(t: WordsProps['t'], view: AppUpdateView) {
  const { phase, release } = view;
  const version = release?.version ?? '';
  if (phase === 'available' && release?.size) return t('appUpdate.phase.availableSize', { version, size: bytesOf(release.size) });
  if ((phase === 'ready' || phase === 'installing') && release?.restart === 'service') return t(`appUpdate.phase.${phase}Service`, { version });
  return t(`appUpdate.phase.${phase}`, { version });
}
/** Why the last check or download failed. With a release staged, a failed check takes nothing away: it says only that. */
const problemOf = (t: WordsProps['t'], view: AppUpdateView) =>
  view.error && view.phase !== 'error' ? t('appUpdate.recheckFailed', { error: view.error }) : view.error;
/** What finishes the update in place: the app starts again, or only the service does. Named when a newer one is offered beside it. */
function installLabel(t: WordsProps['t'], view: AppUpdateView) {
  const service = view.staged?.restart === 'service';
  if (newestStaged(view)) return t(service ? 'appUpdate.finish' : 'appUpdate.install');
  return t(service ? 'appUpdate.finishStaged' : 'appUpdate.installStaged', { version: view.staged?.version ?? '' });
}

export function SidebarUpdateButton({ t, view, onOpen }: WordsProps & { view: AppUpdateView | null; onOpen(): void }) {
  if (!hasAppUpdate(view) || !view?.release) return null;
  const ready = newestStaged(view);
  const service = view.release.restart === 'service';
  return (
    <button type="button" className="app-update-button" data-testid="app-update-button" onClick={onOpen} aria-haspopup="dialog"
      title={t(!ready ? 'appUpdate.notice.available' : service ? 'appUpdate.notice.readyService' : 'appUpdate.notice.ready', { version: view.release.version })}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="M8 2v8m-3-3 3 3 3-3M3 10v3h10v-3" />
      </svg>
      {view.phase === 'downloading' ? `${percentOf(view)}%` : t(!ready ? 'appUpdate.sidebar' : service ? 'appUpdate.sidebarReadyService' : 'appUpdate.sidebarReady')}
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
        {total > 0 && <span>{bytesOf(received)} / {bytesOf(total)}</span>}
      </div>
      <progress max={total || 1} value={received} aria-label={t('appUpdate.progressLabel')} />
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
        <p className="row-hint" data-testid="app-update-dialog-line">{phaseLine(t, view)}</p>
        {view.staged && !newestStaged(view) && <p className="row-hint" data-testid="app-update-dialog-staged">{t('appUpdate.staged', { version: view.staged.version })}</p>}
        {view.release?.notes && <div className="app-update-notes">{view.release.notes}</div>}
        <DownloadProgress t={t} view={view} />
        {(error || view.error) && <p className="row-error" role="alert">{error || problemOf(t, view)}</p>}
        <div className="app-update-actions">
          <button type="button" className="button-quiet" data-testid="app-update-later" onClick={onClose}>{t('appUpdate.later')}</button>
          {view.phase === 'downloading' && view.progress?.cancel && (
            <button type="button" className="button-outline" data-testid="app-update-cancel" onClick={() => void act('cancel')}>{t('appUpdate.cancel')}</button>
          )}
          {view.release && ['available', 'error'].includes(view.phase) && (
            <button type="button" className="button-primary" data-testid="app-update-dialog-download" onClick={() => void act('download')}>{t('appUpdate.download')}</button>
          )}
          {view.staged && view.phase !== 'installing' && !(view.phase === 'downloading' && !view.progress?.cancel) && (
            <button type="button" className={newestStaged(view) ? 'button-primary' : 'button-outline'} data-testid="app-update-dialog-install" onClick={() => void act('install')}>{installLabel(t, view)}</button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Settings → Service & updates → Updates: this app's version, where its updates stand, Check, Download and Install, and
 * its two preferences. Where the app updates itself this is the only group of updates (the runtime is a part of each):
 * `children`, the runtime's own setting, is its last row. Elsewhere it stands beside the runtime's group. An update that
 * waits for its day's notice (`quiet`) is said here all the same.
 */
export function AppUpdateSettings({ t, view, children }: WordsProps & { view: AppUpdateView | null; children?: ReactNode }) {
  const [error, setError] = useState('');
  if (!view) return null;
  const { phase, release, unavailable } = view;
  const withApp = updatesWithApp(view);
  const busy = ['checking', 'downloading', 'installing'].includes(phase);
  const act = async (action: AppUpdateAction, on?: boolean) => {
    setError('');
    try { await unwrap(window.desktop.updates.do(action, on)); }
    catch (failure) { setError(errorInfo(failure).message ?? String(failure)); }
  };
  return (
    <SettingsGroup title={t(withApp ? 'appUpdate.titleAll' : 'appUpdate.title')} data-testid="app-update-settings" data-phase={phase}>
      <SettingsRow
        label={t(withApp ? 'appUpdate.versionAll' : 'appUpdate.version', { version: view.current })}
        hint={<span data-testid="app-update-line" role="status">
          {unavailable ? t(`appUpdate.unavailable.${unavailable}`) : phaseLine(t, view)}
        </span>}
        detail={<>
          {withApp && <span className="oa-set-hint" data-testid="app-update-with-service">{t('appUpdate.withService')}</span>}
          {view.checkedAt && <span className="oa-set-hint">{t('appUpdate.checked', { time: timeOf(t, view.checkedAt) })}</span>}
          <DownloadProgress t={t} view={view} />
          {view.staged && !newestStaged(view) && <span className="oa-set-hint" data-testid="app-update-staged">{t('appUpdate.staged', { version: view.staged.version })}</span>}
          {(error || view.error) && <SettingsNote tone="danger" data-testid="app-update-error">{error || problemOf(t, view)}</SettingsNote>}
        </>}
      >
        <SettingsButton data-testid="app-update-check" disabled={!!unavailable || busy}
          onClick={() => void act('check')}>{t('appUpdate.check')}</SettingsButton>
        {release && (phase === 'available' || phase === 'error') && (
          <SettingsButton variant="primary" data-testid="app-update-download" onClick={() => void act('download')}>{t('appUpdate.download')}</SettingsButton>
        )}
        {view.staged && phase !== 'installing' && !(phase === 'downloading' && !view.progress?.cancel) && (
          <SettingsButton variant={newestStaged(view) ? 'primary' : undefined} data-testid="app-update-install" onClick={() => void act('install')}>{installLabel(t, view)}</SettingsButton>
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
      {children}
      {release && (
        <SettingsRow
          label={t('appUpdate.available', { version: release.version })}
          detail={release.notes && <details><summary>{t('appUpdate.notes')}</summary><p className="app-update-notes">{release.notes}</p></details>}
        >
          {release.page && <SettingsButton variant="quiet" data-testid="app-update-notes" onClick={() => void act('notes')}>{t('appUpdate.github')}</SettingsButton>}
        </SettingsRow>
      )}
    </SettingsGroup>
  );
}
