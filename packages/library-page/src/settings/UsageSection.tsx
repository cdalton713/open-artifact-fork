/**
 * Settings → Usage: every artifact's calls and tokens today, this month and in all (and under them its media calls:
 * speech, transcripts, pictures, music, sound effects, video), sortable by tokens or calls of a period, exportable as JSON or CSV. A title opens its
 * artifact the way the library does.
 */
import type { ModelsListResponse, UsageSummaryResponse } from '@openartifactsai/protocol';
import { useMemo, useState } from 'react';
import { Icon, ICON } from '../look.tsx';
import { usePage } from '../store.ts';
import {
  compactNumber,
  DEFAULT_USAGE_SORT,
  mediaUsageText,
  searchesText,
  sortUsageRows,
  tokensText,
  usageCsv,
  usageFileName,
  usageJson,
  usageRows,
  type UsageRow,
  type UsageSort,
} from './logic/usage.ts';
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSegmented } from './primitives.tsx';
import { download, Loading, useRead, useSettings } from './shared.tsx';

const PERIOD_HEADS = [
  ['today', 'usagePeriodToday'],
  ['month', 'usagePeriodMonth'],
  ['total', 'usagePeriodTotal'],
] as const;

/** One usage cell: the model calls, and the tokens when there is a true number to show; then the media calls of the period. */
function UsageCell({ totals, media }: { totals: UsageRow['total']; media?: Parameters<typeof mediaUsageText>[0] }) {
  const { t, lang } = useSettings();
  const made = mediaUsageText(media, t, lang);
  if (!totals.calls && !made) return <span className="oa-set-faint">—</span>;
  const tokens = totals.calls ? tokensText(totals, t, lang) : null;
  const searches = searchesText(totals.searches, t, lang);
  return (
    <span className="oa-set-cell">
      {totals.calls > 0 && (
        <>
          <span>{t('modelsCellCalls', { count: compactNumber(totals.calls, lang) })}</span>
          <span className={tokens ? 'oa-set-muted' : 'oa-set-faint'}>{tokens ?? t('usageNotReported')}</span>
          {searches && <span className="oa-set-muted">{searches}</span>}
        </>
      )}
      {made && (
        <span className="oa-set-muted oa-set-cell-media" data-usage-media="">
          {made}
        </span>
      )}
    </span>
  );
}

/** The section. */
export function UsageSection() {
  const { t } = useSettings();
  const usage = useRead<UsageSummaryResponse>('usage.summary');
  const models = useRead<ModelsListResponse>('models.list');
  const artifacts = usePage((s) => s.artifacts);
  const open = usePage((s) => s.open);
  const [sort, setSort] = useState<UsageSort>({ ...DEFAULT_USAGE_SORT });
  const titles = useMemo(() => new Map(artifacts.map((a) => [a.id, a.title])), [artifacts]);
  const rows = useMemo(() => sortUsageRows(usageRows(usage.data?.artifacts ?? [], titles, models.data), sort), [usage.data, titles, models.data, sort]);
  if (!usage.data) return usage.error ? <SettingsNote tone="danger">{t('modelsCouldNotLoad', { error: usage.error })}</SettingsNote> : <Loading t={t} />;

  const exportAs = (format: 'json' | 'csv') => {
    const now = new Date();
    if (format === 'json') download(usageJson(rows, now.toISOString()), usageFileName('json', now), 'application/json');
    else download(usageCsv(rows), usageFileName('csv', now), 'text/csv');
  };
  return (
    <div className="oa-set-stack">
      {usage.error && <SettingsNote tone="danger">{t('modelsCouldNotLoad', { error: usage.error })}</SettingsNote>}
      <SettingsGroup
        id="models-usage"
        title={t('settingsUsageByArtifact')}
        action={
          rows.length > 0 && (
            <>
              <SettingsSegmented<UsageSort['by']>
                aria-label={t('modelsSortBy')}
                value={sort.by}
                options={[
                  { value: 'tokens', label: t('modelsSortTokens') },
                  { value: 'calls', label: t('modelsSortCalls') },
                ]}
                onChange={(by) => setSort({ ...sort, by })}
              />
              <SettingsButton data-testid="usage-export-json" onClick={() => exportAs('json')}>
                <Icon d={ICON.download} size={12} />
                {t('modelsExportJson')}
              </SettingsButton>
              <SettingsButton data-testid="usage-export-csv" onClick={() => exportAs('csv')}>
                <Icon d={ICON.download} size={12} />
                {t('modelsExportCsv')}
              </SettingsButton>
            </>
          )
        }
      >
        {rows.length ? (
          <div className="oa-set-table-wrap">
            <table data-usage-table="" className="oa-set-table">
              <thead>
                <tr>
                  <th>{t('modelsColArtifact')}</th>
                  <th>{t('usageTextSource')}</th>
                  {PERIOD_HEADS.map(([period, label]) => (
                    <th key={period} aria-sort={sort.period === period ? 'descending' : undefined}>
                      <button type="button" className="oa-set-sort" data-on={sort.period === period} onClick={() => setSort({ ...sort, period })}>
                        {t(label)}
                        {sort.period === period && <Icon d="M8 3.5v9M4.5 9 8 12.5 11.5 9" size={12} />}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const artifact = artifacts.find((a) => a.id === row.artifactId);
                  return (
                    <tr key={row.artifactId} data-usage-row={row.artifactId}>
                      <td className="oa-set-table-title">
                        {artifact ? (
                          <button type="button" className="oa-set-link" title={row.title} onClick={() => void open(artifact)}>
                            {row.title}
                          </button>
                        ) : (
                          <span className="oa-set-muted" title={row.artifactId}>
                            {row.title || t('modelsDeletedArtifact')}
                          </span>
                        )}
                      </td>
                      <td className="oa-set-muted">{row.source || '—'}</td>
                      <td>
                        <UsageCell totals={row.today} media={row.media?.today} />
                      </td>
                      <td>
                        <UsageCell totals={row.month} media={row.media?.month} />
                      </td>
                      <td>
                        <UsageCell totals={row.total} media={row.media?.total} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <SettingsRow hint={t('modelsNoUsage')} />
        )}
      </SettingsGroup>
    </div>
  );
}
