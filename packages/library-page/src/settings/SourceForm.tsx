/**
 * The add-a-model-source form: type, name, endpoint, key, the tier models (pickers once the endpoint lists its models),
 * the effort, Test connection and Save. The key leaves only in the bodies of `models.test` and `models.set`, through
 * the host's settings routes, and is dropped from the form once saved.
 */
import { SAMPLE_EFFORTS, type KeyStorageView, type ModelProviderView, type ModelsListResponse, type ModelsTestResult, type SampleEffort } from '@openartifactsai/protocol';
import { useId, useState, type ReactNode } from 'react';
import { KeyHint } from './KeyWords.tsx';
import { keyKeptWords, sentences } from './logic/key-storage.ts';
import { EFFORT_LABELS } from './logic/model-picker.ts';
import {
  draftOfView,
  draftProblem,
  emptyDraft,
  hostOf,
  keyStays,
  modelOptions,
  saveSource,
  savedKeyText,
  SOURCE_KIND_LABELS,
  SOURCE_KINDS,
  testRequestOf,
  withKind,
  type SourceDraft,
} from './logic/model-sources.ts';
import { ModelPicker } from './ModelPicker.tsx';
import { SettingsButton, SettingsNote, SettingsSelect } from './primitives.tsx';
import { errorText, useSettings } from './shared.tsx';

type Busy = 'fetch' | 'test' | 'save' | null;
type Tier = keyof SourceDraft['models'];

const ENV_EXAMPLE = '${OPENAI_API_KEY}';

/** A labelled field: the label above, the control, a hint below (`<id>-hint`, for the control's `aria-describedby`). */
export function Field({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="oa-set-field">
      <label htmlFor={id} className="oa-set-field-label">
        {label}
      </label>
      {children}
      {hint && (
        <span id={`${id}-hint`} className="oa-set-hint">
          {hint}
        </span>
      )}
    </div>
  );
}

/** Props of {@link SourceForm}. */
export interface SourceFormProps {
  /** Where the computer keeps keys (`models.list`'s `keys`); none on a site. */
  keys?: KeyStorageView;
  /** The keys of the sources there are (a new one may not take one). */
  taken: readonly string[];
  onSaved(): void;
  onCancel(): void;
  /** A saved source to change instead of adding one: it keeps its key unless a new one is typed. */
  initial?: ModelProviderView | null;
}

/** The form. Enter in a field saves. */
export function SourceForm({ keys, taken, onSaved, onCancel, initial = null }: SourceFormProps) {
  const { api, t } = useSettings();
  // Kept in this browser (a site's page): the key goes only to the endpoint, with no environment to read it from.
  const browser = api.browserKeys;
  const [tabOnly, setTabOnly] = useState(initial ? (initial as { tabOnly?: boolean }).tabOnly === true : false);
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
  const keyHost = hostOf(draft.baseUrl) || draft.baseUrl;
  const keyHint = keyLost
    ? t('sourceKeyReenter', { host: keyHost })
    : browser
      ? savedKey
        ? t('browserKeyKeepHint', { key: savedKey, host: keyHost })
        : t('browserKeyHint', { host: keyHost })
      : savedKey
      ? t('sourceKeyKeepHint', { key: savedKey, example: ENV_EXAMPLE })
      : sentences(t(keyKeptWords(keys)), t('sourceKeyHint', { example: ENV_EXAMPLE }));
  const endpointHint = browser
    ? browser.endpoints?.length
      ? t('browserEndpointHintAllowed', { allowed: browser.endpoints.join(', ') })
      : t('browserEndpointHint')
    : t('sourceEndpointHint');

  const problem = draftProblem(draft, taken, initial);
  const patch = (next: Partial<SourceDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
    setSaveError('');
  };
  const setTier = (tier: Tier, value: string) => setDraft((current) => ({ ...current, models: { ...current.models, [tier]: value } }));
  const connectionChanged = (next: Partial<SourceDraft>) => {
    patch(next);
    setListed(null);
    setOutcome(null);
  };

  const test = async (what: 'fetch' | 'test') => {
    if (busy) return;
    setBusy(what);
    setOutcome(null);
    let result: ModelsTestResult;
    try {
      result = await api.call<ModelsTestResult>('models.test', { body: testRequestOf(draft, initial) });
    } catch (error) {
      // From a browser the call's own words say it (it never reached a computer to fail on).
      result = { ok: false, message: browser ? errorText(error) : t('sourceCouldNotReach', { error: errorText(error) }) };
    }
    setBusy(null);
    const models = Array.isArray(result.models) ? result.models.filter((m): m is string => typeof m === 'string') : [];
    if (what === 'fetch') {
      if (models.length) {
        setListed(models);
        setOutcome({ ok: true, message: t('sourceModelsFound', { count: String(models.length) }) });
      } else setOutcome(result.ok ? { ok: true, message: t('sourceNoModelList') } : { ok: false, message: result.message });
      return;
    }
    if (models.length && !listed) setListed(models);
    setOutcome({ ok: result.ok, message: result.message || (result.ok ? t('sourceTestOk') : `HTTP ${result.status ?? '?'}`) });
  };

  const save = async () => {
    setTried(true);
    if (busy || problem) return;
    setBusy('save');
    setSaveError('');
    try {
      await saveSource(
        {
          modelsList: () => api.call<ModelsListResponse>('models.list'),
          modelsSet: (request) => api.call('models.set', { body: request }),
        },
        draft,
        taken,
        initial,
        browser && tabOnly ? { tabOnly: true } : {},
      );
      // The key is saved: the form no longer holds it.
      setDraft((current) => ({ ...current, apiKey: '' }));
      setBusy(null);
      onSaved();
    } catch (error) {
      setBusy(null);
      setSaveError(t('sourceCouldNotSave', { error: errorText(error) }));
    }
  };

  const modelField = (tier: Tier, label: string, required: boolean) => {
    const value = draft.models[tier];
    const options = listed ? modelOptions(listed, value) : null;
    return (
      <Field id={ids[tier]} label={label}>
        {options && options.length ? (
          <ModelPicker
            id={ids[tier]}
            name={tier}
            label={label}
            value={value}
            models={options.map((id) => ({ id }))}
            {...(required ? {} : { defaultLabel: t('sourceModelSameAsDefault') })}
            onChange={(next) => setTier(tier, next)}
          />
        ) : (
          <input
            id={ids[tier]}
            className="oa-set-input"
            value={value}
            required={required}
            spellCheck={false}
            autoComplete="off"
            placeholder={required ? undefined : t('sourceModelSameAsDefault')}
            onChange={(event) => setTier(tier, event.target.value)}
          />
        )}
      </Field>
    );
  };

  const shownProblem = tried ? problem : null;
  return (
    <form
      className="oa-set-form"
      data-model-source-form=""
      aria-label={title}
      data-editing={initial ? initial.name : undefined}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="oa-set-form-title">{title}</div>
      <Field id={ids.kind} label={t('sourceKind')}>
        <SettingsSelect
          id={ids.kind}
          value={draft.kind}
          options={SOURCE_KINDS.map((kind) => ({ value: kind, label: t(SOURCE_KIND_LABELS[kind]) }))}
          onChange={(kind) => connectionChanged(withKind(draft, kind as SourceDraft['kind']))}
        />
      </Field>
      <Field id={ids.name} label={t('sourceName')}>
        <input
          id={ids.name}
          className="oa-set-input"
          value={draft.name}
          maxLength={80}
          spellCheck={false}
          autoComplete="off"
          placeholder={t('sourceNamePlaceholder')}
          onChange={(event) => patch({ name: event.target.value })}
        />
      </Field>
      <Field id={ids.endpoint} label={t('sourceEndpoint')} hint={endpointHint}>
        <input
          id={ids.endpoint}
          className="oa-set-input"
          aria-describedby={`${ids.endpoint}-hint`}
          value={draft.baseUrl}
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => connectionChanged({ baseUrl: event.target.value })}
        />
      </Field>
      <Field id={ids.key} label={t('sourceKey')} hint={<KeyHint>{keyHint}</KeyHint>}>
        <input
          id={ids.key}
          className="oa-set-input"
          aria-describedby={`${ids.key}-hint`}
          value={draft.apiKey}
          placeholder={savedKey || undefined}
          type="password"
          spellCheck={false}
          autoComplete="off"
          data-1p-ignore=""
          data-lpignore="true"
          onChange={(event) => connectionChanged({ apiKey: event.target.value })}
        />
      </Field>
      {browser && (
        <label className="oa-set-check">
          <input type="checkbox" data-testid="source-tab-only" checked={tabOnly} onChange={(event) => setTabOnly(event.target.checked)} />
          <span>
            <span className="oa-set-field-label">{t('browserTabOnly')}</span>
            <span className="oa-set-hint">{t('browserTabOnlyHint')}</span>
          </span>
        </label>
      )}
      <div className="oa-set-form-head">
        <span className="oa-set-field-label">{t('sourceModels')}</span>
        <SettingsButton disabled={!!busy} onClick={() => void test('fetch')}>
          {busy === 'fetch' && <span className="oa-spinner" aria-hidden="true" />}
          {busy === 'fetch' ? t('sourceFetching') : t('sourceFetchModels')}
        </SettingsButton>
      </div>
      <div className="oa-set-well">
        {modelField('default', t('sourceModelDefault'), true)}
        {modelField('quick', t('sourceModelQuick'), false)}
        {modelField('complex', t('sourceModelComplex'), false)}
        <span className="oa-set-hint">{t('sourceModelsHint')}</span>
      </div>
      <div data-source-effort={draft.effort ?? ''}>
        <Field id={ids.effort} label={t('sourceEffort')} hint={t('effortHint')}>
          <SettingsSelect
            id={ids.effort}
            value={draft.effort ?? ''}
            options={[{ value: '', label: t('sourceEffortDefault') }, ...SAMPLE_EFFORTS.map((effort) => ({ value: effort, label: t(EFFORT_LABELS[effort]) }))]}
            onChange={(effort) => patch({ effort: effort as SampleEffort | '' })}
          />
        </Field>
      </div>
      {outcome && (
        <SettingsNote tone={outcome.ok ? 'success' : 'danger'} {...(outcome.ok ? { role: 'status' } : {})}>
          {outcome.message}
        </SettingsNote>
      )}
      {(shownProblem || saveError) && <SettingsNote tone="danger">{saveError || (shownProblem ? t(shownProblem) : '')}</SettingsNote>}
      <div className="oa-set-form-actions">
        <SettingsButton className="oa-set-push" disabled={!!busy} onClick={() => void test('test')}>
          {busy === 'test' && <span className="oa-spinner" aria-hidden="true" />}
          {busy === 'test' ? t('sourceTesting') : t('sourceTest')}
        </SettingsButton>
        <SettingsButton disabled={busy === 'save'} onClick={onCancel}>
          {t('dialog.cancel')}
        </SettingsButton>
        <SettingsButton type="submit" variant="primary" disabled={!!busy}>
          {busy === 'save' ? t('sourceSaving') : t('sourceSave')}
        </SettingsButton>
      </div>
    </form>
  );
}
