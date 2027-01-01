import type { SettingsSectionEntry } from '@openartifactsai/library-page';
import type { SitesView } from '@openartifactsai/protocol';
import { updatesWithApp, type AppUpdateView } from '../../src/app-update.ts';
import type { ServerArguments, ServerResults, SettingsSnapshot } from '../../src/contracts.ts';
import { errorInfo } from '../../src/errors.ts';
import type { RuntimeView } from '../../src/runtime.ts';
import type { ServersView } from '../../src/servers.ts';
import type { ServiceView } from '../../src/service.ts';
import type { SettingsValues } from '../../src/settings.ts';
import type { WordsProps } from './types.ts';
// This app's own sections of the home page's settings view, drawn with the page's building blocks, around the shared
// ones: General (the look, at once; the language, when the app opens again), Artifacts (where new ones go, the default
// site, whether agents' artifacts open in this app), Service & updates (the shared service and its panel, and the
// updates: one group where this app updates itself, the runtime a part of it, else the runtime's and the app's) and Advanced (the profile folder, the
// versions). The sites are the shared Settings → Sharing; the service panel and the update window stay dialogs:
// buttons here open them.
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSegmented, SettingsSelect, SettingsSwitch } from '@openartifactsai/library-page';
import { siteHost } from '@openartifactsai/library-page/settings';
import { useEffect, useState } from 'react';
import { AppUpdateSettings } from './AppUpdate.tsx';
import { AdvancedIcon, FolderIcon, GeneralIcon, ServiceIcon } from './icons.tsx';
import { runtimeDo, runtimeLine, runtimeVersion, unwrap } from './service.ts';
import { defaultSiteOf } from './site-switcher.ts';

/** "Open agents' artifacts in this app", the daemon's setting, through the main process. */
const serversDo = <K extends keyof ServerResults>(act: K, arg?: ServerArguments[K]) => unwrap(window.desktop.servers.do(act, arg));

/** The main process's view of the daemon's Desktop settings (`openInDesktop`), kept current. */
export function useServers() {
  const [view, setView] = useState<ServersView | null>(null);
  useEffect(() => {
    let live = true;
    const stop = window.desktop.servers.onChange((next) => live && setView(next));
    void window.desktop.servers.get(false).then((next) => live && setView((was) => was ?? next));
    return () => {
      live = false;
      stop();
    };
  }, []);
  return view;
}

/** The sections in the order the view lists them: this app's own, with the shared ones (by id) in between. */
export const SETTINGS_SECTION_IDS = ['general', 'artifacts', 'sharing', 'send', 'models', 'access', 'usage', 'types', 'statistics', 'service', 'advanced'] as const;
export type DesktopSettingsSection = (typeof SETTINGS_SECTION_IDS)[number];

/** What this app's sections show and open. `settings`: the app's settings (`desktop.settings.get()`, kept current). */
export interface DesktopSettingsData extends WordsProps {
  settings: SettingsSnapshot;
  service: ServiceView | null;
  runtime: RuntimeView | null;
  appUpdates: AppUpdateView | null;
  servers: ServersView | null;
  /** The daemon's sites (`GET sites`), for the default site. */
  sites: SitesView | null;
  /** The service panel. */
  onService(): void;
  /** Settings → Sharing (the sites: adding, removing, signing in, the default). */
  onSharing(): void;
}

const LOOKS = ['system', 'light', 'dark'] as const;
const LANGUAGES = ['system', 'zh-CN', 'en'] as const;

/** A failure's words, without what Electron puts before a main-process throw. */
const failureText = (failure: unknown) => String(errorInfo(failure).message ?? failure).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** A section's own error line, and a way to run a change that says so when it fails. */
function useFailure(t: WordsProps['t']) {
  const [error, setError] = useState('');
  const attempt = async (change: () => Promise<unknown>) => {
    setError('');
    try {
      await change();
    } catch (failure) {
      setError(t('settings.failed', { message: failureText(failure) }));
    }
  };
  const line = error ? (
    <SettingsNote tone="danger" data-testid="settings-error">
      {error}
    </SettingsNote>
  ) : null;
  return { attempt, line };
}

function GeneralSection({ t, settings }: DesktopSettingsData) {
  const { attempt, line } = useFailure(t);
  const set = <K extends 'theme' | 'locale'>(name: K, value: SettingsValues[K]) => attempt(() => window.desktop.settings.set(name, value));
  const forcedTheme = !!settings.forced?.theme;
  const forcedLocale = !!settings.forced?.locale;
  return (
    <div className="oa-set-stack" data-testid="settings-general">
      <SettingsGroup>
        <SettingsRow
          label={t('settings.look')}
          labelId="settings-look-label"
          detail={forcedTheme && <SettingsNote data-testid="forced-theme">{t('settings.forced.theme')}</SettingsNote>}
        >
          <SettingsSegmented
            aria-labelledby="settings-look-label"
            data-testid="look"
            value={settings.theme}
            disabled={forcedTheme}
            options={LOOKS.map((look) => ({ value: look, label: t(`settings.look.${look}`) }))}
            onChange={(look) => void set('theme', look)}
          />
        </SettingsRow>
        <SettingsRow
          label={t('settings.language')}
          labelFor="settings-language"
          detail={
            <>
              {forcedLocale && <SettingsNote data-testid="forced-locale">{t('settings.forced.locale')}</SettingsNote>}
              {settings.restartNeeded && (
                <SettingsNote tone="warning" data-testid="relaunch-note">
                  {t('settings.relaunchNote')}
                </SettingsNote>
              )}
            </>
          }
        >
          {settings.restartNeeded && (
            <SettingsButton data-testid="relaunch" onClick={() => void window.desktop.relaunch()}>
              {t('settings.relaunch')}
            </SettingsButton>
          )}
          <SettingsSelect
            id="settings-language"
            data-testid="language"
            value={settings.locale}
            disabled={forcedLocale}
            options={LANGUAGES.map((locale) => ({ value: locale, label: t(`settings.language.${locale}`) }))}
            onChange={(locale) => void set('locale', locale as SettingsValues['locale'])}
          />
        </SettingsRow>
      </SettingsGroup>
      {line}
    </div>
  );
}

function ArtifactsSection({ t, settings, servers, sites, onSharing }: DesktopSettingsData) {
  const { attempt, line } = useFailure(t);
  const folder = settings.artifactsFolder;
  // The default site, as Settings → Sharing and the site switcher name it; automatic sharing goes only to one with live.
  const target = defaultSiteOf(sites);
  const serverLine = target
    ? t(sites?.autoShare === 'auto' && target.caps.live ? 'settings.serverAuto' : 'settings.serverManual', { name: target.name, host: siteHost(target) })
    : t('settings.serverNone');
  // "Open agents' artifacts in this app": the daemon's setting (null: this daemon has none, not offered).
  const openInDesktop = servers?.openInDesktop ?? null;
  return (
    <div className="oa-set-stack" data-testid="settings-artifacts">
      <SettingsGroup>
        <SettingsRow
          label={t('settings.folder')}
          hint={
            <span data-testid="folder" title={folder || settings.libraryFolder}>
              {folder || t('settings.folderDefault', { path: settings.libraryFolder })}
            </span>
          }
          detail={<span className="oa-set-hint">{t('settings.folderHint')}</span>}
        >
          {folder && (
            <SettingsButton variant="quiet" data-testid="folder-reset" onClick={() => void attempt(() => window.desktop.settings.set('artifactsFolder', ''))}>
              {t('settings.folderReset')}
            </SettingsButton>
          )}
          <SettingsButton data-testid="folder-change" onClick={() => void attempt(() => window.desktop.settings.chooseFolder())}>
            {t('settings.folderChange')}
          </SettingsButton>
        </SettingsRow>
        <SettingsRow label={t('settings.server')} hint={<span data-testid="server-line">{serverLine}</span>} data-testid="settings-server">
          <SettingsButton data-testid="settings-servers" onClick={onSharing}>
            {t('settings.serversManage')}
          </SettingsButton>
        </SettingsRow>
        {openInDesktop !== null && (
          <SettingsRow label={t('settings.openInDesktop')} labelId="settings-open-in-desktop-label" hint={t('settings.openInDesktopHint')} data-testid="open-in-desktop-row">
            <SettingsSwitch
              checked={openInDesktop}
              aria-labelledby="settings-open-in-desktop-label"
              data-testid="open-in-desktop"
              onChange={(on) => void attempt(() => serversDo('open-in-desktop', { on }))}
            />
          </SettingsRow>
        )}
      </SettingsGroup>
      {line}
    </div>
  );
}

/**
 * The "check for updates" setting of the runtime: a switch when this app may change it, else what is in effect and
 * where from. `withApp`: the app's one update stands above it, and the setting is whether the service may be updated alone.
 */
function RuntimePolicyRow({ t, runtime, withApp = false }: Pick<DesktopSettingsData, 't' | 'runtime'> & { withApp?: boolean }) {
  const [policyError, setPolicyError] = useState('');
  const flip = async (on: boolean) => {
    setPolicyError('');
    try {
      await runtimeDo('checking', on);
    } catch (failure) {
      setPolicyError(t('runtime.failed.policy', { message: errorInfo(failure).message }));
    }
  };
  const policy = runtime?.policy ?? null;
  if (!policy) return null;
  const source = t(`settings.policy.source.${policy.source}`);
  const label = t(withApp ? 'settings.offerElsewhere' : 'settings.autoCheck');
  if (runtime?.toggle === 'fixed')
    return (
      <SettingsRow
        label={label}
        hint={policy.update === 'auto' ? t('settings.policy.auto', { source }) : t('settings.policy.off', { source })}
        data-testid="auto-check"
        data-fixed="true"
      />
    );
  return (
    <SettingsRow
      label={label}
      labelId="settings-auto-check-label"
      hint={t(withApp ? 'settings.offerElsewhereHint' : 'settings.autoCheckHint')}
      detail={
        policyError && (
          <SettingsNote tone="danger" data-testid="auto-check-error">
            {policyError}
          </SettingsNote>
        )
      }
      data-testid="auto-check"
    >
      <SettingsSwitch
        checked={runtime?.toggle === 'on'}
        aria-labelledby="settings-auto-check-label"
        data-testid="auto-check-switch"
        disabled={runtime?.busy === 'policy'}
        onChange={(on) => void flip(on)}
      />
    </SettingsRow>
  );
}

/** The runtime where the app does not update itself: its version, where its updates stand and Check; then its setting. */
function RuntimeGroup({ t, runtime }: Pick<DesktopSettingsData, 't' | 'runtime'>) {
  const [checkError, setCheckError] = useState('');
  const check = async () => {
    setCheckError('');
    try {
      await runtimeDo('check');
    } catch (failure) {
      setCheckError(t('runtime.failed.checking', { message: errorInfo(failure).message }));
    }
  };
  const allowed = runtime?.policy && !runtime.unreadable && runtime.policy.update !== 'off' && runtime.policy.update !== 'bundled';
  const failed = checkError || (runtime?.failure && runtime.failure.act !== 'updating' ? t(`runtime.failed.${runtime.failure.act}`, { message: runtime.failure.message ?? '' }) : '');
  return (
    <SettingsGroup title={t('runtime.title')} data-testid="settings-runtime">
      <SettingsRow
        label={runtimeVersion(t, runtime)}
        hint={<span data-testid="settings-runtime-line">{runtimeLine(t, runtime)}</span>}
        detail={
          failed && (
            <SettingsNote tone="danger" data-testid="settings-runtime-error">
              {failed}
            </SettingsNote>
          )
        }
      >
        {allowed && (
          <SettingsButton data-testid="settings-runtime-check" disabled={!runtime.canCheck} onClick={() => void check()}>
            {runtime.busy === 'checking' && <span className="oa-spinner" aria-hidden="true" />}
            {runtime.busy === 'checking' ? t('runtime.checking') : t('runtime.check')}
          </SettingsButton>
        )}
      </SettingsRow>
      <RuntimePolicyRow t={t} runtime={runtime} />
    </SettingsGroup>
  );
}

function ServiceSection({ t, settings, service, runtime, appUpdates, onService }: DesktopSettingsData) {
  // What the runtime says now (a check's time, a policy changed elsewhere), as the dialog read it when it opened.
  useEffect(() => {
    void window.desktop.runtime.get(true);
  }, []);
  const withApp = updatesWithApp(appUpdates);
  const state = service?.state ?? 'reconnecting';
  const stateWord = t(`service.${state}`);
  const version = runtime?.running ?? service?.daemon?.version ?? settings.versions?.runtime ?? '';
  const serviceLine =
    state === 'running'
      ? (service?.apps?.length ?? 0) === 1
        ? t('settings.serviceLineOne', { state: stateWord, version })
        : t('settings.serviceLine', { state: stateWord, version, count: String(service?.apps?.length ?? 0) })
      : t('settings.serviceLineOff', { state: stateWord });
  return (
    <div className="oa-set-stack" data-testid="settings-service">
      <SettingsGroup title={t('settings.service')}>
        <SettingsRow
          label={
            <span className="settings-service-state">
              <span className="service-dot" data-state={state} aria-hidden="true" />
              <span data-testid="service-line">{serviceLine}</span>
            </span>
          }
          hint={t('settings.homeHint')}
        >
          <SettingsButton data-testid="settings-manage" onClick={onService}>
            {t('settings.manage')}
          </SettingsButton>
        </SettingsRow>
      </SettingsGroup>
      {withApp ? (
        <AppUpdateSettings t={t} view={appUpdates}>
          <RuntimePolicyRow t={t} runtime={runtime} withApp />
        </AppUpdateSettings>
      ) : (
        <>
          <RuntimeGroup t={t} runtime={runtime} />
          <AppUpdateSettings t={t} view={appUpdates} />
        </>
      )}
    </div>
  );
}

function AdvancedSection({ t, settings, runtime }: DesktopSettingsData) {
  const versions = settings.versions ?? {};
  return (
    <div className="oa-set-stack" data-testid="settings-advanced">
      <SettingsGroup>
        <SettingsRow
          label={t('settings.home')}
          hint={
            <span data-testid="home-path" title={settings.home}>
              {settings.home}
            </span>
          }
          detail={<span className="oa-set-hint">{t('settings.homeHint')}</span>}
        >
          <SettingsButton data-testid="reveal-home" onClick={() => void window.desktop.settings.revealHome()}>
            {t('settings.reveal')}
          </SettingsButton>
        </SettingsRow>
        <SettingsRow
          label={t('settings.versions')}
          hint={
            <span data-testid="versions">
              {t('settings.versionsLine', { app: versions.app ?? '', runtime: runtime?.running ?? versions.runtime ?? '', electron: versions.electron ?? '' })}
            </span>
          }
        />
      </SettingsGroup>
    </div>
  );
}

/** The view's sections, in {@link SETTINGS_SECTION_IDS}' order; `data` is read again each time the app draws. */
export function settingsSections(data: DesktopSettingsData): SettingsSectionEntry[] {
  const { t } = data;
  const own: Record<'general' | 'artifacts' | 'service' | 'advanced', SettingsSectionEntry> = {
    general: { id: 'general', label: t('settings.general'), description: t('settings.generalSub'), icon: <GeneralIcon />, render: () => <GeneralSection {...data} /> },
    artifacts: { id: 'artifacts', label: t('settings.artifacts'), description: t('settings.artifactsSub'), icon: <FolderIcon />, render: () => <ArtifactsSection {...data} /> },
    service: { id: 'service', label: t('settings.serviceUpdates'), description: t('settings.serviceSub'), icon: <ServiceIcon />, render: () => <ServiceSection {...data} /> },
    advanced: { id: 'advanced', label: t('settings.advanced'), description: t('settings.advancedSub'), icon: <AdvancedIcon />, render: () => <AdvancedSection {...data} /> },
  };
  return SETTINGS_SECTION_IDS.map((id) => (id === 'sharing' || id === 'send' || id === 'models' || id === 'access' || id === 'usage' || id === 'types' || id === 'statistics' ? id : own[id]));
}
