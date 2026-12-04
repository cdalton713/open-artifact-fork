/**
 * Settings → Models on the home page: the model sources (add, edit, test, remove, the default), the limits, "Always allow"
 * and the per-type allowances, and every artifact's usage (sortable, exportable as JSON or CSV, built here from the
 * usage summary). A source's key is never shown: its last four characters at most.
 */

import type { GrantsListResponse, ModelProviderView, ModelsListResponse, ModelsTestResult, UsageSummaryResponse } from '@open-artifact/protocol';
import { Button, ConfirmDialog, INPUT_CLASS, Segmented, SelectInput, SwitchInput, cn } from '@open-artifact/ui';
import { ArrowDown, CircleCheck, Download, KeyRound, LoaderCircle, Plus, RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ModelSourceForm } from '../../components/ModelSourceForm.tsx';
import { harnessChoiceSummary } from '../../lib/model-picker.ts';
import { HarnessChoiceEditor } from './HarnessChoiceEditor.tsx';
import { errorText } from '../../lib/api.ts';
import { models as modelRoutes, siteModels } from '../../lib/models-backend.ts';
import { locale, t } from '../../lib/i18n.ts';
import { savedKeyText } from '../../lib/model-sources.ts';
import {
  DEFAULT_USAGE_SORT,
  compactNumber,
  harnessDetailOf,
  sortUsageRows,
  sourceLabelOf,
  sourceOptions,
  tokensText,
  usageCsv,
  usageFileName,
  usageJson,
  usageRows,
  typeNameOf,
  type UsageRow,
  type UsageSort,
} from '../../lib/usage.ts';
import { shellHref } from '../actions.ts';
import { alwaysAllowOf, alwaysAllowRequest, alwaysSourceOf, limitsRequestOf, typeAllowancesOf, type LimitsDraft } from '../settings.ts';
import { useHome } from '../store.ts';

interface Loaded {
  models: ModelsListResponse | null;
  grants: GrantsListResponse | null;
  usage: UsageSummaryResponse | null;
}

function Card({ title, actions, children, id }: { title: string; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="rounded-xl border border-line bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 text-[13px] font-semibold">{title}</h3>
        {actions ? <div className="flex flex-wrap items-center gap-1.5">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="mb-0 mt-2 flex items-start gap-1.5 text-xs text-danger">
      <TriangleAlert className="mt-px size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** One key source: its name, host, key hint and models; Default, Edit, Test, Remove. */
function SourceRow({ source, isDefault, onChanged, onEdit, onRemove }: { source: ModelProviderView; isDefault: boolean; onChanged(): void; onEdit(): void; onRemove(): void }) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ModelsTestResult | null>(null);
  const [error, setError] = useState('');
  const key = savedKeyText(source);
  const test = async (): Promise<void> => {
    setTesting(true);
    setResult(null);
    setError('');
    try {
      setResult(await modelRoutes.modelsTest({ name: source.name }));
    } catch (failure) {
      setError(errorText(failure));
    }
    setTesting(false);
  };
  const makeDefault = async (): Promise<void> => {
    try {
      await modelRoutes.modelsSet({ name: source.name, makeDefault: true });
      onChanged();
    } catch (failure) {
      setError(t('usageCouldNotChange', { error: errorText(failure) }));
    }
  };
  const unsetEnv = source.keyEnv && !source.keyEnv.set ? source.keyEnv.name : '';
  return (
    <li data-model-source={source.name} className="flex flex-col gap-1 border-t border-line py-2.5 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium">{source.label || source.name}</span>
        <span className="text-xs text-fg-muted">{source.host}</span>
        {isDefault ? <span className="rounded-full bg-accent-soft px-2 py-px text-[11px] font-medium text-accent">{t('modelsDefault')}</span> : null}
        {(source as { tabOnly?: boolean }).tabOnly ? <span data-tab-only="" className="rounded-full bg-surface-2 px-2 py-px text-[11px] font-medium text-fg-muted">{t('siteTabOnlyBadge')}</span> : null}
        <span className="ml-auto flex flex-wrap items-center gap-1">
          {isDefault ? null : (
            <Button size="sm" variant="ghost" onClick={() => void makeDefault()}>
              {t('modelsMakeDefault')}
            </Button>
          )}
          <Button size="sm" variant="ghost" data-model-source-edit="" onClick={onEdit}>
            {t('modelsEdit')}
          </Button>
          <Button size="sm" variant="ghost" disabled={testing} icon={testing ? <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" /> : undefined} onClick={() => void test()}>
            {testing ? t('sourceTesting') : t('modelsTest')}
          </Button>
          <Button size="sm" variant="ghost" className="text-danger" data-model-source-remove="" onClick={onRemove}>
            {siteModels() ? t('siteForget') : t('modelsRemove')}
          </Button>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-muted">
        <span className="inline-flex items-center gap-1">
          <KeyRound className="size-3" />
          {unsetEnv ? <span className="text-warning">{t('modelsKeyEnvUnset', { name: unsetEnv })}</span> : key || t('modelsNoKey')}
        </span>
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {t('modelsTierModels', { default: source.models.default, quick: source.models.quick || source.models.default, complex: source.models.complex || source.models.default })}
        </span>
      </div>
      {result ? (
        <p role="status" className={cn('m-0 flex items-start gap-1.5 text-xs', result.ok ? 'text-success' : 'text-danger')}>
          {result.ok ? <CircleCheck className="mt-px size-3.5 shrink-0" /> : <TriangleAlert className="mt-px size-3.5 shrink-0" />}
          <span className="break-words">{result.ok ? `${t('sourceTestOk')} ${result.message}` : result.message}</span>
        </p>
      ) : null}
      {error ? <Problem>{error}</Problem> : null}
    </li>
  );
}

/** The sources, the add-a-source form, and the default. */
function Sources({ models, reload }: { models: ModelsListResponse; reload(): void }) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ModelProviderView | null>(null);
  const [error, setError] = useState('');
  const remove = async (source: ModelProviderView): Promise<void> => {
    try {
      await modelRoutes.modelsRemove(source.name);
      reload();
    } catch (failure) {
      setError(t('usageCouldNotChange', { error: errorText(failure) }));
    }
  };
  const keyOptions = models.providers.map((p) => ({ value: p.name, label: p.label || p.name }));
  return (
    <Card
      title={t('modelsSources')}
      actions={
        adding ? null : (
          <Button
            size="sm"
            icon={<Plus className="size-3" />}
            data-testid="models-add-source"
            onClick={() => {
              setEditing(null);
              setAdding(true);
            }}
          >
            {t('modelsAddSource')}
          </Button>
        )
      }
    >
      {models.providers.length || models.harnesses?.length ? (
        <ul className="m-0 list-none p-0">
          {models.providers.map((source) =>
            editing === source.name ? (
              <li key={source.name} data-model-source={source.name} className="border-t border-line py-2.5 first:border-t-0 first:pt-0">
                <ModelSourceForm
                  initial={source}
                  taken={models.providers.map((p) => p.name)}
                  onSaved={() => {
                    setEditing(null);
                    reload();
                  }}
                  onCancel={() => setEditing(null)}
                />
              </li>
            ) : (
              <SourceRow
                key={source.name}
                source={source}
                isDefault={models.default === source.name}
                onChanged={reload}
                onEdit={() => {
                  setAdding(false);
                  setEditing(source.name);
                }}
                onRemove={() => setRemoving(source)}
              />
            ),
          )}
          {(models.harnesses ?? []).map((harness) => (
            <li
              key={harness.provider}
              data-model-source={harness.provider}
              data-unavailable={harness.available ? undefined : ''}
              aria-disabled={harness.available ? undefined : true}
              className="flex flex-col gap-0.5 border-t border-line py-2.5 first:border-t-0 first:pt-0"
            >
              <div className="flex flex-wrap items-center gap-x-2">
                <span className={cn('font-medium', !harness.available && 'text-fg-muted')}>{harness.title}</span>
                <span className="text-xs text-fg-muted">{t('modelsAgentApp')}</span>
                {harness.cli && editing !== harness.provider ? (
                  <span className="ml-auto">
                    <Button
                      size="sm"
                      variant="ghost"
                      data-harness-change=""
                      onClick={() => {
                        setAdding(false);
                        setEditing(harness.provider);
                      }}
                    >
                      {t('harnessChange')}
                    </Button>
                  </span>
                ) : null}
              </div>
              <div className="text-xs text-fg-muted">
                {harnessDetailOf(harness, t).map((line, i) => (
                  <span key={line} className={cn(i > 0 && "before:mx-1 before:content-['·']", !harness.available && line === (harness.reason || t('grantUnavailable')) && 'text-warning')}>
                    {line}
                  </span>
                ))}
              </div>
              {harness.cli ? (
                <div data-harness-summary="" className={cn('text-xs', harness.cli.applies ? 'text-fg-muted' : 'text-fg-subtle')}>
                  {harnessChoiceSummary(harness.cli, t)}
                </div>
              ) : null}
              {harness.cli && editing === harness.provider ? (
                <HarnessChoiceEditor
                  harness={harness}
                  onSaved={() => {
                    setEditing(null);
                    reload();
                  }}
                  onCancel={() => setEditing(null)}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : adding ? null : (
        <p className="m-0 text-fg-muted">{t('modelsNoSources')}</p>
      )}
      {adding ? (
        <div className="mt-3">
          <ModelSourceForm
            taken={models.providers.map((p) => p.name)}
            onSaved={() => {
              setAdding(false);
              reload();
            }}
            onCancel={() => setAdding(false)}
          />
        </div>
      ) : null}
      {models.providers.length ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-3">
          <span className="text-xs font-medium">{t('modelsDefaultSource')}</span>
          <SelectInput
            aria-label={t('modelsDefaultSource')}
            value={models.default && models.providers.some((p) => p.name === models.default) ? models.default : null}
            options={keyOptions}
            placeholder={t('modelsNone')}
            className="w-56"
            onChange={(name) => {
              void modelRoutes.modelsSet({ name, makeDefault: true }).then(reload, (failure: unknown) => setError(t('usageCouldNotChange', { error: errorText(failure) })));
            }}
          />
          <span className="text-xs text-fg-muted">{t('modelsDefaultHint')}</span>
        </div>
      ) : null}
      {error ? <Problem>{error}</Problem> : null}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t(siteModels() ? 'siteForgetConfirm' : 'modelsRemoveConfirm', { source: removing?.label || removing?.name || '' })}
        description={siteModels() ? t('siteForgetBody') : t('modelsRemoveBody')}
        confirmLabel={siteModels() ? t('siteForget') : t('modelsRemove')}
        cancelLabel={t('cancel')}
        danger
        onConfirm={() => {
          if (removing) void remove(removing);
          setRemoving(null);
        }}
      />
    </Card>
  );
}

/** The hourly calls per artifact and the output cap of each answer. */
function Limits({ models, reload }: { models: ModelsListResponse; reload(): void }) {
  const initial: LimitsDraft = { perArtifactPerHour: String(models.limits.perArtifactPerHour), maxOutputTokens: String(models.limits.maxOutputTokens) };
  const [draft, setDraft] = useState<LimitsDraft>(initial);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState('');
  useEffect(() => setDraft({ perArtifactPerHour: String(models.limits.perArtifactPerHour), maxOutputTokens: String(models.limits.maxOutputTokens) }), [models.limits.perArtifactPerHour, models.limits.maxOutputTokens]);
  const checked = limitsRequestOf(draft);
  const save = async (): Promise<void> => {
    if (!('request' in checked)) return;
    setState('saving');
    setError('');
    try {
      await modelRoutes.modelsSet(checked.request);
      setState('saved');
      reload();
    } catch (failure) {
      setState('idle');
      setError(t('usageCouldNotChange', { error: errorText(failure) }));
    }
  };
  const field = (name: keyof LimitsDraft, label: string, hint: string | null, min: number) => (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-xs font-medium">{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        step={1}
        data-limit={name}
        value={draft[name]}
        aria-invalid={'problem' in checked && checked.problem === name ? true : undefined}
        className={cn(INPUT_CLASS, 'w-40 tabular-nums', 'problem' in checked && checked.problem === name && 'border-danger')}
        onChange={(event) => {
          setState('idle');
          setDraft({ ...draft, [name]: event.target.value });
        }}
      />
      {'problem' in checked && checked.problem === name ? (
        <span className="text-xs text-danger">{t(name === 'perArtifactPerHour' ? 'modelsPerHourBad' : 'modelsMaxOutputBad')}</span>
      ) : hint ? (
        <span className="text-xs text-fg-muted">{hint}</span>
      ) : null}
    </label>
  );
  const changed = draft.perArtifactPerHour !== initial.perArtifactPerHour || draft.maxOutputTokens !== initial.maxOutputTokens;
  return (
    <Card title={t('modelsLimits')}>
      <div className="flex flex-wrap items-start gap-4">
        {field('perArtifactPerHour', t('modelsPerHour'), t('modelsPerHourHint'), 0)}
        {field('maxOutputTokens', t('modelsMaxOutput'), null, 1)}
      </div>
      <div className="mt-3 flex items-center gap-2">
        <Button size="sm" variant="primary" disabled={!changed || !('request' in checked) || state === 'saving'} onClick={() => void save()}>
          {t('modelsSaveLimits')}
        </Button>
        {state === 'saved' ? <span role="status" className="text-xs text-success">{t('modelsSaved')}</span> : null}
      </div>
      {error ? <Problem>{error}</Problem> : null}
    </Card>
  );
}

/** "Always allow" and the types allowed as a whole. */
function Permissions({ models, grants, reload }: { models: ModelsListResponse; grants: GrantsListResponse; reload(): void }) {
  const types = useHome((state) => state.types);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const titles = useMemo(() => new Map((types?.types ?? []).map((type) => [type.id, typeNameOf(type.title, type.id)])), [types]);
  const always = alwaysAllowOf(grants.grants);
  const allowances = typeAllowancesOf(grants.grants, titles);
  const fallback = alwaysSourceOf(models);
  const options = sourceOptions(models, t, { broad: true });
  const run = async (request: Parameters<typeof modelRoutes.grantsRevoke>[0] | null): Promise<void> => {
    if (!request || busy) return;
    setBusy(true);
    setError('');
    try {
      await modelRoutes.grantsRevoke(request);
      reload();
    } catch (failure) {
      setError(t('usageCouldNotChange', { error: errorText(failure) }));
    }
    setBusy(false);
  };
  return (
    <Card title={t('modelsPermissions')}>
      <div data-always-allow={always.on ? 'on' : 'off'} className="flex items-start gap-3">
        <div className="pt-0.5">
          <SwitchInput checked={always.on} disabled={busy || (!always.on && !fallback)} aria-label={t('modelsAlwaysAllow')} onChange={(next) => void run(alwaysAllowRequest(next, fallback))} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-medium">{t('modelsAlwaysAllow')}</div>
          <div className={cn('text-xs', always.on ? 'text-fg' : 'text-fg-muted')}>
            {always.on ? t('modelsAlwaysOn', { source: sourceLabelOf(always.provider, models) }) : fallback ? t('modelsAlwaysOff') : `${t('modelsAlwaysOff')} ${t('modelsAlwaysNeedsSource')}`}
          </div>
          {always.on && options.length > 1 ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="text-xs text-fg-muted">{t('modelsAlwaysSource')}</span>
              <SelectInput
                aria-label={t('modelsAlwaysSource')}
                value={options.some((o) => o.value === always.provider) ? always.provider : null}
                options={options}
                className="w-56"
                onChange={(provider) => void run({ scope: 'all', provider })}
              />
            </div>
          ) : null}
        </div>
      </div>
      <div className="mt-4 border-t border-line pt-3">
        <div className="mb-1.5 text-xs font-semibold text-fg-muted">{t('modelsTypeAllowances')}</div>
        {allowances.length ? (
          <ul className="m-0 list-none p-0">
            {allowances.map((allowance) => (
              <li key={allowance.typeId} data-type-allowance={allowance.typeId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1">
                <span className="min-w-0 flex-1">
                  {t('modelsTypeAllowed', { type: allowance.title })}
                  <span className="text-xs text-fg-muted"> · {sourceLabelOf(allowance.provider, models)}</span>
                </span>
                <Button size="sm" variant="ghost" className="text-danger" disabled={busy} onClick={() => void run({ scope: 'type', typeId: allowance.typeId })}>
                  {t('modelsRemove')}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-xs text-fg-muted">{t('modelsNoTypeAllowances')}</p>
        )}
      </div>
      {error ? <Problem>{error}</Problem> : null}
    </Card>
  );
}

/** Saves text as a file in the browser. */
function download(text: string, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const PERIOD_HEADS = [
  ['today', 'usagePeriodToday'],
  ['month', 'usagePeriodMonth'],
  ['total', 'usagePeriodTotal'],
] as const;

/** One usage cell: the calls, and the tokens when there is a true number to show. */
function UsageCell({ totals }: { totals: UsageRow['total'] }) {
  if (!totals.calls) return <span className="text-fg-subtle">—</span>;
  const tokens = tokensText(totals, t, locale);
  return (
    <span className="flex flex-col">
      <span>{t('modelsCellCalls', { count: compactNumber(totals.calls, locale) })}</span>
      {tokens ? <span className="text-xs text-fg-muted">{tokens}</span> : <span className="text-xs text-fg-subtle">{t('usageNotReported')}</span>}
    </span>
  );
}

/** Every artifact's usage: sortable by tokens or calls of a period, exportable. */
function Usage({ usage, models }: { usage: UsageSummaryResponse; models: ModelsListResponse | null }) {
  const artifacts = useHome((state) => state.artifacts);
  const [sort, setSort] = useState<UsageSort>({ ...DEFAULT_USAGE_SORT });
  const titles = useMemo(() => new Map((artifacts ?? []).map((a) => [a.id, a.title])), [artifacts]);
  const rows = useMemo(() => sortUsageRows(usageRows(usage.artifacts, titles, models), sort), [usage, titles, models, sort]);
  const exportAs = (format: 'json' | 'csv'): void => {
    const now = new Date();
    if (format === 'json') download(usageJson(rows, now.toISOString()), usageFileName('json', now), 'application/json');
    else download(usageCsv(rows), usageFileName('csv', now), 'text/csv');
  };
  return (
    <Card
      id="models-usage"
      title={t('modelsUsage')}
      actions={
        rows.length ? (
          <>
            <span className="text-xs text-fg-muted">{t('modelsSortBy')}</span>
            <Segmented<UsageSort['by']>
              aria-label={t('modelsSortBy')}
              value={sort.by}
              options={[
                { value: 'tokens', label: t('modelsSortTokens') },
                { value: 'calls', label: t('modelsSortCalls') },
              ]}
              className="text-xs"
              onChange={(by) => setSort({ ...sort, by })}
            />
            <Button size="sm" icon={<Download className="size-3" />} data-testid="usage-export-json" onClick={() => exportAs('json')}>
              {t('modelsExportJson')}
            </Button>
            <Button size="sm" icon={<Download className="size-3" />} data-testid="usage-export-csv" onClick={() => exportAs('csv')}>
              {t('modelsExportCsv')}
            </Button>
          </>
        ) : null
      }
    >
      {rows.length ? (
        <div className="overflow-x-auto">
          <table data-usage-table="" className="w-full min-w-[36rem] border-collapse text-left text-[13px] tabular-nums">
            <thead>
              <tr className="text-xs text-fg-muted">
                <th className="py-1.5 pr-3 font-medium">{t('modelsColArtifact')}</th>
                <th className="py-1.5 pr-3 font-medium">{t('usageSource')}</th>
                {PERIOD_HEADS.map(([period, label]) => (
                  <th key={period} className="py-1.5 pr-3 font-medium" aria-sort={sort.period === period ? 'descending' : undefined}>
                    <button
                      type="button"
                      className={cn('inline-flex items-center gap-1 rounded px-1 -mx-1 hover:bg-hover hover:text-fg', sort.period === period && 'text-fg')}
                      onClick={() => setSort({ ...sort, period })}
                    >
                      {t(label)}
                      {sort.period === period ? <ArrowDown className="size-3" /> : null}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.artifactId} data-usage-row={row.artifactId} className="border-t border-line align-top">
                  <td className="max-w-64 py-2 pr-3">
                    {row.title ? (
                      <a href={shellHref(row.artifactId)} className="block truncate font-medium text-fg hover:text-accent hover:underline" title={row.title}>
                        {row.title}
                      </a>
                    ) : (
                      <span className="block truncate text-fg-muted" title={row.artifactId}>{t('modelsDeletedArtifact')}</span>
                    )}
                  </td>
                  <td className="py-2 pr-3 text-fg-muted">{row.source || '—'}</td>
                  <td className="py-2 pr-3"><UsageCell totals={row.today} /></td>
                  <td className="py-2 pr-3"><UsageCell totals={row.month} /></td>
                  <td className="py-2 pr-3"><UsageCell totals={row.total} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="m-0 text-fg-muted">{t('modelsNoUsage')}</p>
      )}
    </Card>
  );
}

/** The Settings tab: the Models section (more settings would join it here). */
export function ModelSettings() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const load = async (): Promise<void> => {
    setLoading(true);
    const [models, grants, usage] = await Promise.allSettled([modelRoutes.modelsList(), modelRoutes.grantsList(), modelRoutes.usageSummary()]);
    setLoaded({
      models: models.status === 'fulfilled' ? models.value : null,
      grants: grants.status === 'fulfilled' ? grants.value : null,
      usage: usage.status === 'fulfilled' ? usage.value : null,
    });
    const failed = [models, grants, usage].find((r) => r.status === 'rejected');
    setError(failed ? t('modelsCouldNotLoad', { error: errorText(failed.reason) }) : '');
    setLoading(false);
  };
  useEffect(() => {
    void load();
  }, []);
  const reload = (): void => void load();
  return (
    <div data-testid="model-settings" className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="models" className="m-0 text-base font-semibold">{t('modelsHeading')}</h2>
          <p className="mb-0 mt-0.5 text-fg-muted">{siteModels() ? t('siteModelsSub') : t('modelsSub')}</p>
        </div>
        <Button size="sm" variant="ghost" disabled={loading} icon={<RefreshCw className={cn('size-3', loading && 'animate-spin motion-reduce:animate-none')} />} onClick={reload}>
          {t('refresh')}
        </Button>
      </div>
      {error ? <Problem>{error}</Problem> : null}
      {!loaded ? (
        <p className="m-0 flex items-center gap-1.5 text-fg-muted">
          <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" />
          {t('loading')}
        </p>
      ) : (
        <>
          {loaded.models ? <Sources models={loaded.models} reload={reload} /> : null}
          {loaded.models && loaded.grants ? <Permissions models={loaded.models} grants={loaded.grants} reload={reload} /> : null}
          {loaded.models ? <Limits models={loaded.models} reload={reload} /> : null}
          {loaded.usage ? <Usage usage={loaded.usage} models={loaded.models} /> : null}
        </>
      )}
    </div>
  );
}
