/**
 * The model and effort an agent app's command line is given (`models.set` `harness`). Its models come from the app's
 * own list (`models.catalog`, read on opening, kept a day by the daemon) and its suggested names; a model the list
 * lacks can be typed. Each field left as it is keeps the app's own default.
 */
import type { HarnessSourceView, ModelCatalogEntry, ModelEffort, ModelsCatalogResponse, ModelTier } from '@openartifactsai/protocol';
import { useEffect, useMemo, useState } from 'react';
import { EFFORT_LABELS, harnessChoiceOf, harnessDraftOf, pickerModels, type HarnessChoiceDraft } from './logic/model-picker.ts';
import { ModelPicker } from './ModelPicker.tsx';
import { SettingsButton, SettingsNote, SettingsSelect } from './primitives.tsx';
import { errorText, useSettings } from './shared.tsx';

const TIERS = [
  { tier: 'default', label: 'sourceModelDefault' },
  { tier: 'quick', label: 'sourceModelQuick' },
  { tier: 'complex', label: 'sourceModelComplex' },
] as const satisfies readonly { tier: ModelTier; label: string }[];

/** The harness name of `harness:<name>`. */
export function harnessNameOf(provider: string): string {
  return provider.startsWith('harness:') ? provider.slice('harness:'.length) : provider;
}

/** The app's list, read once the editor opens; `refresh` reads it again. */
function useCatalog(provider: string, lists: boolean): { models: ModelCatalogEntry[]; loading: boolean; error: string; refresh(): void } {
  const { api } = useSettings();
  const [state, setState] = useState<{ models: ModelCatalogEntry[]; loading: boolean; error: string }>({ models: [], loading: lists, error: '' });
  const read = (refresh: boolean): (() => void) => {
    let live = true;
    setState((current) => ({ ...current, loading: true, error: '' }));
    api.call<ModelsCatalogResponse>('models.catalog', { query: refresh ? { provider, refresh: '1' } : { provider } }).then(
      (answer) => live && setState({ models: Array.isArray(answer.models) ? answer.models : [], loading: false, error: answer.error ?? '' }),
      (failure: unknown) => live && setState((current) => ({ ...current, loading: false, error: errorText(failure) })),
    );
    return () => {
      live = false;
    };
  };
  useEffect(() => (lists ? read(false) : undefined), [provider, lists]);
  return { ...state, refresh: () => void read(true) };
}

/** The editor of one app's choice. */
export function HarnessEditor({ harness, onSaved, onCancel }: { harness: HarnessSourceView; onSaved(): void; onCancel(): void }) {
  const { api, t } = useSettings();
  const cli = harness.cli!;
  const [draft, setDraft] = useState<HarnessChoiceDraft>(() => harnessDraftOf(cli.choice));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const catalog = useCatalog(harness.provider, cli.model && cli.lists);
  const models = useMemo(() => pickerModels(catalog.models, cli.known), [catalog.models, cli.known]);
  const chosen = Object.keys(harnessChoiceOf(harnessDraftOf(cli.choice))).length > 0;

  const save = async (choice = harnessChoiceOf(draft)) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.call('models.set', { body: { harness: { name: harnessNameOf(harness.provider), choice } } });
      setBusy(false);
      onSaved();
    } catch (failure) {
      setBusy(false);
      setError(t('usageCouldNotChange', { error: errorText(failure) }));
    }
  };

  const defaultLabelOf = (tier: ModelTier): string => {
    const own = cli.defaults[tier];
    if (own) return t('harnessAppDefaultNamed', { model: own });
    return tier === 'default' ? t('harnessAppDefaultOption') : t('sourceModelSameAsDefault');
  };
  const way = harness.way === 'adapter' ? t('harnessWayAdapter') : t('harnessWayMcp');
  const title = t('harnessChoiceTitle', { app: harness.title });

  return (
    <form
      className="oa-set-form"
      data-harness-choice={harnessNameOf(harness.provider)}
      aria-label={title}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="oa-set-form-title">{title}</div>
      {!cli.applies && <SettingsNote data-harness-not-applied="">{t('harnessNotApplied', { app: harness.title, way })}</SettingsNote>}
      {cli.model && (
        <div className="oa-set-well">
          {TIERS.map(({ tier, label }) => (
            <div key={tier} className="oa-set-field">
              <span className="oa-set-field-label" aria-hidden="true">
                {t(label)}
              </span>
              <ModelPicker
                name={tier}
                label={t(label)}
                value={draft[tier]}
                models={models}
                defaultLabel={defaultLabelOf(tier)}
                loading={catalog.loading}
                error={catalog.error}
                {...(cli.lists ? { onRefresh: catalog.refresh } : {})}
                onChange={(value) => setDraft((current) => ({ ...current, [tier]: value }))}
              />
            </div>
          ))}
          <span className="oa-set-hint">{t('harnessModelsHint')}</span>
        </div>
      )}
      {cli.efforts.length > 0 && (
        <div className="oa-set-field" data-harness-effort={draft.effort}>
          <span className="oa-set-field-label" aria-hidden="true">
            {t('sourceEffort')}
          </span>
          <SettingsSelect
            aria-label={t('sourceEffort')}
            value={draft.effort}
            options={[{ value: '', label: t('harnessAppDefaultOption') }, ...cli.efforts.map((effort) => ({ value: effort, label: t(EFFORT_LABELS[effort]) }))]}
            onChange={(effort) => setDraft((current) => ({ ...current, effort: effort as ModelEffort | '' }))}
          />
          <span className="oa-set-hint">{t('effortHint')}</span>
        </div>
      )}
      {error && <SettingsNote tone="danger">{error}</SettingsNote>}
      <div className="oa-set-form-actions">
        {chosen && (
          <SettingsButton variant="quiet" className="oa-set-push" disabled={busy} data-harness-reset="" onClick={() => void save({})}>
            {t('harnessReset')}
          </SettingsButton>
        )}
        <SettingsButton disabled={busy} onClick={onCancel}>
          {t('dialog.cancel')}
        </SettingsButton>
        <SettingsButton type="submit" variant="primary" disabled={busy} data-harness-save="">
          {t('sourceSave')}
        </SettingsButton>
      </div>
    </form>
  );
}
