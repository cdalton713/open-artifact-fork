/**
 * The add-a-model-source form: type, name, endpoint, key, the tier models (pickers once the endpoint lists its
 * models), Test connection and Save. The consent dialog opens it in place; the settings page shows the same form. The
 * key leaves only in the bodies of `models.test` and `models.set`, to the daemon's own origin, and is dropped from the
 * form once saved. On a site the same calls go to this browser's gateway (`lib/models-backend.ts`): the key is kept in
 * this browser (or, with "This tab only", in this tab's memory) and sent only to the endpoint.
 */

import { SAMPLE_EFFORTS, type KeyStorageView, type ModelProviderKind, type ModelProviderView, type ModelsTestResult, type SampleEffort } from '@openartifactsai/protocol';
import { Button, SelectInput, TextInput } from '@openartifactsai/ui';
import { CircleCheck, LoaderCircle, TriangleAlert } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { errorText } from '../lib/api.ts';
import { models as defaultApi, siteModels, type ModelsApi } from '../lib/models-backend.ts';
import { t } from '../lib/i18n.ts';
import { EFFORT_LABELS } from '../lib/model-picker.ts';
import { ModelPicker } from './ModelPicker.tsx';
import {
  SOURCE_KINDS,
  SOURCE_KIND_LABELS,
  draftOfView,
  draftProblem,
  emptyDraft,
  hostOf,
  keyKeptWords,
  sentences,
  keyStays,
  modelOptions,
  providerConfigOf,
  redactKey,
  saveSource,
  savedKeyText,
  testRequestOf,
  withKind,
  type SourceDraft,
} from '../lib/model-sources.ts';

/** What the form hands back once a source is saved: never the key, at most its last four characters. */
export interface SavedSourceInfo {
  /** Its `models.json` key: the `provider` a grant names. */
  key: string;
  kind: ModelProviderKind;
  label: string;
  host: string;
  /** The key as it may be shown (`••••abcd`, `${ENV}`), or empty. */
  keyText: string;
}

/** Props of {@link ModelSourceForm}. */
export interface ModelSourceFormProps {
  /** The keys of the sources there are (a new one may not take one). */
  taken: readonly string[];
  /** Where the computer keeps keys (`models.list`'s `keys`); not asked of a site, where the browser does. */
  keys?: KeyStorageView;
  onSaved(source: SavedSourceInfo): void;
  onCancel(): void;
  /**
   * A saved source to change instead of adding one: the form starts with what `models.list` shows of it, saves under
   * its key, and keeps its key unless a new one is typed.
   */
  initial?: ModelProviderView | null;
  /** The model routes; the daemon's (or, on a site, this browser's) by default. */
  api?: Pick<ModelsApi, 'modelsSet' | 'modelsList' | 'modelsTest'>;
}

type Busy = 'fetch' | 'test' | 'save' | null;
type Tier = keyof SourceDraft['models'];

const ENV_EXAMPLE = '${OPENAI_API_KEY}';

/**
 * A labelled field: its label above, the control, a hint below. A select (`select`) names itself (`aria-label`), so
 * its label is only shown.
 */
function Field({ id, label, hint, select, children }: { id: string; label: string; hint?: ReactNode; select?: boolean; children: ReactNode }) {
  return (
    <div className="mt-3 first:mt-0">
      {select ? (
        <div aria-hidden="true" className="mb-1 block text-xs font-medium">{label}</div>
      ) : (
        <label htmlFor={id} className="mb-1 block text-xs font-medium">
          {label}
        </label>
      )}
      {children}
      {hint ? <div id={`${id}-hint`} className="mt-1 text-xs text-fg-muted">{hint}</div> : null}
    </div>
  );
}

/** The result of Fetch models or Test connection: success, or the provider's own words as they came. */
function Outcome({ result }: { result: { ok: boolean; message: string } }) {
  return result.ok ? (
    <div role="status" className="mt-2 flex items-start gap-1.5 text-xs text-success">
      <CircleCheck className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{result.message}</span>
    </div>
  ) : (
    <div role="alert" className="mt-2 flex items-start gap-1.5 text-xs text-danger">
      <TriangleAlert className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0 whitespace-pre-wrap break-words">{result.message}</span>
    </div>
  );
}

/** The form. Enter in a field saves. */
export function ModelSourceForm({ taken, keys, onSaved, onCancel, initial = null, api = defaultApi }: ModelSourceFormProps) {
  const [draft, setDraft] = useState<SourceDraft>(() => (initial ? draftOfView(initial) : emptyDraft()));
  // A key saved for this source stays only while the kind and the endpoint's origin do; else it must be typed again.
  const keptKey = initial ? savedKeyText(initial) : '';
  const keyLost = !!keptKey && !!initial && !keyStays(draft, initial);
  const savedKey = keyLost ? '' : keptKey;
  const title = initial ? t('sourceFormEditTitle', { source: initial.label || initial.name }) : t('sourceFormTitle');
  const [listed, setListed] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; message: string } | null>(null);
  const [tried, setTried] = useState(false);
  const [saveError, setSaveError] = useState('');
  const ids = { kind: useId(), name: useId(), endpoint: useId(), key: useId(), default: useId(), quick: useId(), complex: useId(), effort: useId() } as const;
  // On a site the key stays in this browser (or this tab only) and goes only to the endpoint: no environment to read.
  const site = siteModels();
  const [tabOnly, setTabOnly] = useState(initial ? (initial as { tabOnly?: boolean }).tabOnly === true : false);
  const endpointHint = site ? (site.config.endpoints?.length ? t('siteEndpointHintAllowed', { allowed: site.config.endpoints.join(', ') }) : t('siteEndpointHint')) : t('sourceEndpointHint');
  const keyHost = hostOf(draft.baseUrl) || draft.baseUrl;
  const keyHint = keyLost
    ? t('sourceKeyReenter', { host: keyHost })
    : site
    ? savedKey
      ? t('siteKeyKeepHint', { key: savedKey, host: keyHost })
      : t('siteKeyHint', { host: keyHost })
    : savedKey
      ? t('sourceKeyKeepHint', { key: savedKey, example: ENV_EXAMPLE })
      : sentences(t(keyKeptWords(keys)), t('sourceKeyHint', { example: ENV_EXAMPLE }));

  const problem = draftProblem(draft, taken, initial);
  const patch = (next: Partial<SourceDraft>): void => {
    setDraft((current) => ({ ...current, ...next }));
    setSaveError('');
  };
  const setTier = (tier: Tier, value: string): void => setDraft((current) => ({ ...current, models: { ...current.models, [tier]: value } }));
  const connectionChanged = (next: Partial<SourceDraft>): void => {
    patch(next);
    setListed(null);
    setOutcome(null);
  };

  const test = async (what: 'fetch' | 'test'): Promise<void> => {
    if (busy) return;
    setBusy(what);
    setOutcome(null);
    let result: ModelsTestResult;
    try {
      result = await api.modelsTest(testRequestOf(draft, initial));
    } catch (error) {
      result = { ok: false, message: site ? errorText(error) : t('sourceCouldNotReach', { error: errorText(error) }) };
    }
    setBusy(null);
    const models = Array.isArray(result.models) ? result.models.filter((m): m is string => typeof m === 'string') : [];
    if (what === 'fetch') {
      if (models.length) {
        setListed(models);
        setOutcome({ ok: true, message: t('sourceModelsFound', { count: models.length }) });
      } else setOutcome(result.ok ? { ok: true, message: t('sourceNoModelList') } : { ok: false, message: result.message });
      return;
    }
    if (models.length && !listed) setListed(models);
    setOutcome({ ok: result.ok, message: result.message || (result.ok ? t('sourceTestOk') : `HTTP ${result.status ?? '?'}`) });
  };

  const save = async (): Promise<void> => {
    setTried(true);
    if (busy || problem) return;
    setBusy('save');
    setSaveError('');
    const config = providerConfigOf(draft, initial);
    try {
      const saved = await saveSource(api, draft, taken, initial, site && tabOnly ? { tabOnly: true } : {});
      const keyText = saved.view ? savedKeyText(saved.view) : redactKey(config.apiKey ?? '');
      // The key is saved: the form no longer holds it.
      setDraft((current) => ({ ...current, apiKey: '' }));
      setBusy(null);
      onSaved({ key: saved.key, kind: config.kind, label: saved.view?.label || config.label || saved.key, host: saved.view?.host || hostOf(config.baseUrl ?? ''), keyText });
    } catch (error) {
      setBusy(null);
      setSaveError(t('sourceCouldNotSave', { error: errorText(error) }));
    }
  };

  const modelField = (tier: Tier, label: string, required: boolean): ReactNode => {
    const value = draft.models[tier];
    const options = listed ? modelOptions(listed, value) : null;
    return (
      <Field id={ids[tier]} label={label} select={!!options?.length}>
        {options && options.length ? (
          <ModelPicker
            name={tier}
            aria-label={label}
            value={value}
            models={options.map((id) => ({ id }))}
            {...(required ? {} : { defaultLabel: t('sourceModelSameAsDefault') })}
            onChange={(next) => setTier(tier, next)}
          />
        ) : (
          <TextInput
            id={ids[tier]}
            value={value}
            required={required}
            spellCheck={false}
            autoComplete="off"
            placeholder={required ? undefined : t('sourceModelSameAsDefault')}
            className="h-8 text-[13px]"
            onChange={(event) => setTier(tier, event.target.value)}
          />
        )}
      </Field>
    );
  };

  const shownProblem = tried ? problem : null;
  return (
    <form
      data-model-source-form=""
      aria-label={title}
      data-editing={initial ? initial.name : undefined}
      className="mt-2 rounded-xl border border-line p-3"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="mb-3 text-[13px] font-semibold">{title}</div>
      <Field id={ids.kind} label={t('sourceKind')} select>
        <SelectInput
          aria-label={t('sourceKind')}
          value={draft.kind}
          className="h-8 text-[13px]"
          options={SOURCE_KINDS.map((kind) => ({ value: kind, label: t(SOURCE_KIND_LABELS[kind]) }))}
          onChange={(kind) => connectionChanged(withKind(draft, kind))}
        />
      </Field>
      <Field id={ids.name} label={t('sourceName')}>
        <TextInput
          id={ids.name}
          value={draft.name}
          maxLength={80}
          spellCheck={false}
          autoComplete="off"
          placeholder={t('sourceNamePlaceholder')}
          className="h-8 text-[13px]"
          onChange={(event) => patch({ name: event.target.value })}
        />
      </Field>
      <Field id={ids.endpoint} label={t('sourceEndpoint')} hint={endpointHint}>
        <TextInput
          id={ids.endpoint}
          aria-describedby={`${ids.endpoint}-hint`}
          value={draft.baseUrl}
          type="text"
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
          className="h-8 text-[13px]"
          onChange={(event) => connectionChanged({ baseUrl: event.target.value })}
        />
      </Field>
      <Field
        id={ids.key}
        label={t('sourceKey')}
        hint={
          <>
            {keyHint}
            <span className="mt-0.5 block" data-key-advice="">{t('keyOwnHint')}</span>
          </>
        }
      >
        <TextInput
          id={ids.key}
          aria-describedby={`${ids.key}-hint`}
          value={draft.apiKey}
          placeholder={savedKey || undefined}
          type="password"
          spellCheck={false}
          autoComplete="off"
          data-1p-ignore=""
          data-lpignore="true"
          className="h-8 text-[13px]"
          onChange={(event) => connectionChanged({ apiKey: event.target.value })}
        />
      </Field>
      {site ? (
        <label className="mt-2 flex items-start gap-2 text-xs">
          <input type="checkbox" data-testid="source-tab-only" className="mt-0.5" checked={tabOnly} onChange={(event) => setTabOnly(event.target.checked)} />
          <span>
            <span className="font-medium">{t('siteTabOnly')}</span>
            <span className="block text-fg-muted">{t('siteTabOnlyHint')}</span>
          </span>
        </label>
      ) : null}
      <div className="mt-4 flex items-center gap-2">
        <span className="flex-1 text-xs font-medium">{t('sourceModels')}</span>
        <Button size="sm" disabled={!!busy} onClick={() => void test('fetch')}
          icon={busy === 'fetch' ? <LoaderCircle className="size-3.5 animate-spin" /> : undefined}>
          {busy === 'fetch' ? t('sourceFetching') : t('sourceFetchModels')}
        </Button>
      </div>
      <div className="mt-2 rounded-lg bg-surface-2 p-2.5">
        {modelField('default', t('sourceModelDefault'), true)}
        {modelField('quick', t('sourceModelQuick'), false)}
        {modelField('complex', t('sourceModelComplex'), false)}
        <div className="mt-2 text-xs text-fg-muted">{t('sourceModelsHint')}</div>
      </div>
      <div className="mt-3" data-source-effort={draft.effort ?? ''}>
        <Field id={ids.effort} label={t('sourceEffort')} hint={t('effortHint')} select>
          <SelectInput
            aria-label={t('sourceEffort')}
            value={draft.effort ?? ''}
            className="h-8 w-56 text-[13px]"
            options={[{ value: '', label: t('sourceEffortDefault') }, ...SAMPLE_EFFORTS.map((effort) => ({ value: effort, label: t(EFFORT_LABELS[effort]) }))]}
            onChange={(effort) => patch({ effort: effort as SampleEffort | '' })}
          />
        </Field>
      </div>
      {outcome ? <Outcome result={outcome} /> : null}
      {shownProblem || saveError ? (
        <div role="alert" className="mt-2 text-xs text-danger">
          {saveError || (shownProblem ? t(shownProblem) : '')}
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <Button size="lg" className="mr-auto" disabled={!!busy} onClick={() => void test('test')}
          icon={busy === 'test' ? <LoaderCircle className="size-3.5 animate-spin" /> : undefined}>
          {busy === 'test' ? t('sourceTesting') : t('sourceTest')}
        </Button>
        <Button size="lg" disabled={busy === 'save'} onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button type="submit" size="lg" variant="primary" disabled={!!busy}>
          {busy === 'save' ? t('sourceSaving') : t('sourceSave')}
        </Button>
      </div>
    </form>
  );
}
