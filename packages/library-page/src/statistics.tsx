/**
 * The anonymous statistics on the page (`docs/statistics.md`): the one-time notice at the top of the home page
 * ({@link StatisticsNotice}), and the line an official template's install says before the person confirms it
 * ({@link InstallCounted}). Settings → Statistics (settings/StatisticsSection.tsx) has the rest.
 *
 *   Anonymous statistics                                      See what is sent  [Turn off] [OK]
 *   From tomorrow, this computer sends a few counts once a day …
 *
 * The daemon counts and sends nothing before the notice was on screen: the page tells it so (`statistics.notice`) once
 * the notice has been drawn on a page that is visible, for a second. It stays until the person answers it, goes to
 * Settings → Statistics from it, or loads the page again, and is not shown a second time. A page that cannot read the
 * statistics (an older daemon, a site's page) shows nothing.
 */
import { useEffect, useRef, useState } from 'react';
import type { SettingsApi } from './api.ts';
import { usePageEnv } from './env.tsx';
import type { Translate } from './i18n.ts';
import { Icon, ICON } from './look.tsx';
import { errorText } from './settings/shared.tsx';
import { installCounts, statisticsDocs, statisticsOf } from './statistics-view.ts';
import { usePage } from './store.ts';
import { Action } from './updates.tsx';

/** How long the notice is on screen before it counts as shown. */
const SEEN_MS = 1_000;

/** The host's routes to this computer's statistics; undefined on a site's page, which has none. */
const localApi = (settings: SettingsApi | undefined): SettingsApi | undefined => (settings && !settings.browserKeys && !settings.browserMedia ? settings : undefined);

/**
 * Reads the statistics when the page is opened, and again when the person comes back to it on another day: both say that
 * Open Artifacts is used (`opened`), which is all a day's report says of a day on which nothing was made.
 */
export function useStatisticsOpened(settings: SettingsApi | undefined): void {
  const set = usePage((s) => s.setStatistics);
  const api = localApi(settings);
  useEffect(() => {
    if (!api) return;
    let live = true;
    let day = '';
    const opened = () => {
      const today = new Date().toISOString().slice(0, 10);
      if (document.visibilityState !== 'visible' || day === today) return;
      day = today;
      api.call<unknown>('statistics', { query: { opened: '1' } }).then(
        (answer) => live && set(statisticsOf(answer)),
        () => live && set(null),
      );
    };
    opened();
    document.addEventListener('visibilitychange', opened);
    addEventListener('focus', opened);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', opened);
      removeEventListener('focus', opened);
    };
  }, [api, set]);
}

/** The notice, on the home page only. */
export function StatisticsNotice() {
  const { t, settings } = usePageEnv();
  const api = localApi(settings);
  const open = usePage((s) => s.statisticsNotice);
  const told = usePage((s) => s.statistics !== null && s.statistics.reason !== 'notice');
  const set = usePage((s) => s.setStatistics);
  const close = usePage((s) => s.closeStatisticsNotice);
  const openSettings = usePage((s) => s.openSettings);
  const showToast = usePage((s) => s.showToast);
  const root = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const shown = open && api !== undefined;

  const tell = () => api!.call<unknown>('statistics.notice', { body: { where: 'home' } }).then((answer) => set(statisticsOf(answer)));
  useEffect(() => {
    if (!shown || told) return;
    let seen = 0;
    const timer = setInterval(() => {
      // Drawn, on a page the person can see: not in a hidden tab, nor in a panel that is folded away.
      seen = document.visibilityState === 'visible' && root.current?.getClientRects().length ? seen + SEEN_MS / 4 : 0;
      if (seen < SEEN_MS) return;
      clearInterval(timer);
      // Refused or unanswered: the daemon was not told, so it counts nothing, and the notice comes again.
      void tell().catch(() => undefined);
    }, SEEN_MS / 4);
    return () => clearInterval(timer);
  }, [shown, told]);

  if (!shown) return null;
  const turnOff = async () => {
    setBusy(true);
    try {
      set(statisticsOf(await api.call<unknown>('statistics.set', { body: { on: false } })));
      close();
      showToast(t('statisticsTurnedOff'));
    } catch (failure) {
      showToast(t('statisticsNotSaved', { error: errorText(failure) }), 'error');
    }
    setBusy(false);
  };
  return (
    <section ref={root} className="oau-panel oa-snotice" role="status" data-testid="statistics-notice">
      <div className="oau-head">
        <div className="oau-head-text">
          <div className="oau-title">{t('statisticsNoticeTitle')}</div>
          <div className="oau-text">
            {t('statisticsNoticeText')}{' '}
            <button
              type="button"
              className="oa-glink"
              data-testid="statistics-notice-what"
              onClick={() => {
                if (!told) void tell().catch(() => undefined);
                close();
                openSettings('statistics');
              }}
            >
              {t('statisticsWhatIsSent')}
            </button>
          </div>
        </div>
        <div className="oau-actions">
          <button type="button" className="oa-btn" data-testid="statistics-notice-off" disabled={busy} onClick={() => void turnOff()}>
            {t('statisticsTurnOff')}
          </button>
          <Action
            disabled={busy}
            onClick={() => {
              if (!told) void tell().catch(() => undefined);
              close();
            }}
          >
            {t('statisticsOk')}
          </Action>
        </div>
      </div>
    </section>
  );
}

/**
 * Whether installing this template now adds one to its public count, asked of the daemon as its dialog opens. A dialog
 * that gets `true` shows {@link InstallCounted} and says so with the install (`counted: true`).
 */
export function useInstallCounted(official: boolean, standing: string): boolean {
  const { settings } = usePageEnv();
  const api = localApi(settings);
  const view = usePage((s) => s.statistics);
  const set = usePage((s) => s.setStatistics);
  const ask = official && (standing === 'new' || standing === 'clash');
  useEffect(() => {
    if (!api || !ask) return;
    let live = true;
    // Another page, or the command line, may have turned them on or off since this page was opened.
    api.call<unknown>('statistics').then(
      (answer) => live && set(statisticsOf(answer)),
      () => live && set(null),
    );
    return () => {
      live = false;
    };
  }, [api, ask, set]);
  return api !== undefined && installCounts(view, official, standing);
}

/** The line of an install that is counted. */
export function InstallCounted({ t }: { t: Translate }) {
  return (
    <p className="oa-gcounted" data-testid="template-counted">
      <Icon d={ICON.statistics} size={13} />
      <span>
        {t('template.counted')}{' '}
        <a className="oa-glink" href={statisticsDocs(t('time.locale'))} target="_blank" rel="noopener noreferrer" data-testid="template-counted-what">
          {t('statisticsWhatIsSent')}
        </a>
      </span>
    </p>
  );
}
