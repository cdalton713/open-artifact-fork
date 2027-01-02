/**
 * Settings → Statistics: the anonymous statistics of this computer (`docs/statistics.md`; not Usage, which is what the
 * pages asked of models). The switch, with why they are off when the environment turned them off; what is sent, and what
 * never is; the counts waiting to be sent, word for word; and the last requests sent, word for word, with their answers.
 */
import { STATISTICS_LOG_MAX, STATISTICS_PAGE, STATISTICS_USAGE_PATH, type StatisticsReason } from '@openartifactsai/protocol';
import { useEffect, useState } from 'react';
import type { Key } from '../i18n.ts';
import { Icon, ICON } from '../look.tsx';
import { statisticsDocs, statisticsOf } from '../statistics-view.ts';
import { usePage } from '../store.ts';
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSwitch } from './primitives.tsx';
import { errorText, Loading, useRead, useSettings, whenText } from './shared.tsx';

/** Why they are off whatever the switch says. */
const ENVIRONMENT: Partial<Record<StatisticsReason, Key>> = {
  do_not_track: 'statisticsOffDoNotTrack',
  environment: 'statisticsOffEnvironment',
  ci: 'statisticsOffCi',
  redirected: 'statisticsOffRedirected',
};

function timeText(iso: string, lang: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
}

/** The section. */
export function StatisticsSection() {
  const { api, t, lang } = useSettings();
  const read = useRead<unknown>('statistics');
  const set = usePage((s) => s.setStatistics);
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const view = statisticsOf(read.data);
  // The home page's notice and the install dialogs go by the same state.
  useEffect(() => {
    if (view) set(view);
  }, [read.data, set]);

  const act = async (route: 'statistics.set' | 'statistics.clear', body: unknown) => {
    if (busy) return;
    setBusy(true);
    setFailure('');
    try {
      await api.call(route, { body });
      read.again();
    } catch (failed) {
      setFailure(t('statisticsNotSaved', { error: errorText(failed) }));
    }
    setBusy(false);
  };

  if (!view) return read.error ? <SettingsNote tone="danger">{read.error}</SettingsNote> : <Loading t={t} />;
  const environment = ENVIRONMENT[view.reason];
  const starts = view.startsAt && Date.parse(view.startsAt) > Date.now() ? view.startsAt : null;
  return (
    <div className="oa-set-stack" data-testid="settings-statistics" data-reason={view.reason}>
      <SettingsGroup>
        <SettingsRow
          label={t('statisticsSwitch')}
          labelId="oa-statistics-switch"
          hint={t('statisticsSwitchHint')}
          detail={
            environment ? (
              <SettingsNote tone="warning" data-testid="statistics-environment">
                {t(environment)}
              </SettingsNote>
            ) : view.reason === 'notice' ? (
              <SettingsNote data-testid="statistics-not-started">{t('statisticsStateNotice')}</SettingsNote>
            ) : view.on && starts ? (
              <SettingsNote data-testid="statistics-starts">{t('statisticsStateStarts', { time: timeText(starts, lang) })}</SettingsNote>
            ) : null
          }
        >
          <SettingsSwitch
            checked={!environment && view.setting !== false}
            disabled={busy || environment !== undefined}
            aria-labelledby="oa-statistics-switch"
            data-testid="statistics-switch"
            onChange={(on) => void act('statistics.set', { on })}
          />
        </SettingsRow>
      </SettingsGroup>
      {failure && <SettingsNote tone="danger">{failure}</SettingsNote>}

      <SettingsGroup
        title={t('statisticsWhat')}
        action={
          <>
            <a className="oa-set-ext" href={statisticsDocs(lang)} target="_blank" rel="noopener noreferrer" data-testid="statistics-docs">
              <Icon d={ICON.external} size={12} />
              {t('statisticsDocs')}
            </a>
            <a className="oa-set-ext" href={STATISTICS_PAGE} target="_blank" rel="noopener noreferrer" data-testid="statistics-public">
              <Icon d={ICON.external} size={12} />
              {t('statisticsPublic')}
            </a>
          </>
        }
      >
        <SettingsRow label={t('statisticsDaily')} hint={t('statisticsDailyHint')} />
        <SettingsRow label={t('statisticsInstall')} hint={t('statisticsInstallHint')} />
        <SettingsRow label={t('statisticsNever')} hint={t('statisticsNeverHint')} />
      </SettingsGroup>

      <SettingsGroup title={t('statisticsNext')} data-testid="statistics-next">
        {view.pending.length ? (
          <SettingsRow
            hint={t('statisticsNextHint')}
            detail={view.pending.map((report) => (
              <pre key={report.day} className="oa-set-pre" data-testid="statistics-pending" tabIndex={0}>
                {JSON.stringify(report)}
              </pre>
            ))}
          />
        ) : (
          <SettingsRow hint={t('statisticsNextNone')} />
        )}
      </SettingsGroup>

      <SettingsGroup
        title={t('statisticsLog')}
        data-testid="statistics-log"
        action={
          view.sent.length > 0 && (
            <SettingsButton variant="quiet" data-testid="statistics-clear" disabled={busy} onClick={() => void act('statistics.clear', {})}>
              {t('statisticsClear')}
            </SettingsButton>
          )
        }
      >
        <SettingsRow hint={view.sent.length ? t('statisticsLogHint', { count: String(STATISTICS_LOG_MAX) }) : t('statisticsLogNone')} />
        {view.sent.map((one, i) => (
          <SettingsRow
            key={`${one.at}-${i}`}
            data-testid="statistics-sent"
            data-status={one.status ?? 'none'}
            label={t(one.url.endsWith(STATISTICS_USAGE_PATH) ? 'statisticsLogDaily' : 'statisticsLogInstall')}
            hint={
              <span title={one.answer || undefined}>
                <time dateTime={one.at} title={timeText(one.at, lang)}>
                  {whenText(one.at, lang, t)}
                </time>
                {' · '}
                {one.status === null ? t('statisticsUnanswered') : t('statisticsAnswered', { status: String(one.status) })}
              </span>
            }
            detail={
              <pre className="oa-set-pre" tabIndex={0}>
                {one.body}
              </pre>
            }
          />
        ))}
      </SettingsGroup>
    </div>
  );
}
