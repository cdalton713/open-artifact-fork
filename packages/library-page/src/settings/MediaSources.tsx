/**
 * Settings → Models' media part: who makes the speech, transcripts, pictures, music, sound effects and video artifacts
 * ask for. One row per kind (the
 * source that answers it, whether that sends what it is given off this computer, the choice among the saved sources, a
 * test and Add, and who makes it first: the agent app's own tool, or always this source), the keys the environment
 * has for a kind with no source (offered; used only once chosen), the saved sources (Edit, Remove), and the
 * add-a-source steps. Media runs on this computer, so a site's page shows none of it, unless the site's pages make media
 * with sources kept in the browser (`SettingsApi.browserMedia`): then a provider and a pasted key only, a key may stay
 * in this tab only, Remove says Forget, and there is no agent app to prefer.
 * The bodies and checks are logic/media-sources.ts; a key leaves only in a `media.set`, `media.test` or
 * `media.describe` body, and none comes back.
 */
import { MEDIA_KINDS, type MediaKind, type MediaListResponse, type MediaPrefer, type MediaProviderInfo, type MediaSourceView, type MediaSuggestion, type MediaTestResult, type MediaVoice } from '@openartifactsai/protocol';
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { Dialog } from '../components/Dialog.tsx';
import { Icon, ICON } from '../look.tsx';
import { KeyHint, KeysKept } from './KeyWords.tsx';
import { keyIsKept, keyKeptWords, sentences } from './logic/key-storage.ts';
import {
  joinCommandLine,
  MEDIA_KIND_WORDS,
  mediaActions,
  mediaDefaultLabel,
  mediaDefaultName,
  mediaDescribeRequestOf,
  mediaDraftOfView,
  mediaDraftProblem,
  mediaDraftRemote,
  mediaKeyHost,
  mediaKeyStays,
  mediaKeyWords,
  mediaKindRows,
  mediaProvidersFor,
  mediaSaveRequest,
  mediaSavedKeyText,
  mediaShown,
  mediaStepOneProblem,
  mediaTestRequestOf,
  newMediaDraft,
  withMediaCommand,
  withMediaKind,
  withMediaProvider,
  type MediaDraft,
  type MediaKeyMode,
  type MediaKindRow,
} from './logic/media-sources.ts';
import { mediaToolKindsOf, withMediaTool } from './logic/media-tool-sources.ts';
import { MediaToolPicker } from './MediaToolPicker.tsx';
import { ModelPicker } from './ModelPicker.tsx';
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSegmented, SettingsSelect, type SettingsChoice } from './primitives.tsx';
import { errorText, Loading, useRead, useSettings } from './shared.tsx';
import { Field } from './SourceForm.tsx';
import type { SettingsKey } from './words.ts';

/**
 * The media part, under the model sources; nothing on a site's page (it never asks for `media.list` there). `keysSaid`: the
 * model sources above already say where keys are kept.
 */
export function MediaSources({ keysSaid = false }: { keysSaid?: boolean }) {
  const { api } = useSettings();
  return mediaShown(api) ? <MediaLoaded keysSaid={keysSaid} /> : null;
}

/** Reads `media.list`, and again when the library changes. */
function MediaLoaded({ keysSaid }: { keysSaid: boolean }) {
  const { t } = useSettings();
  const media = useRead<MediaListResponse>('media.list');
  if (media.data) return <MediaGroups media={media.data} reload={media.again} loadError={media.error} keysSaid={keysSaid} />;
  if (!media.error) return <Loading t={t} />;
  return (
    <SettingsGroup title={t('mediaHeading')} data-testid="media-settings">
      <SettingsRow detail={<SettingsNote tone="danger">{t('mediaCouldNotLoad', { error: media.error })}</SettingsNote>} />
    </SettingsGroup>
  );
}

/** Props of {@link MediaGroups}. */
export interface MediaGroupsProps {
  media: MediaListResponse;
  /** Reads `media.list` again. */
  reload(): void;
  /** Why the last read again failed ('' when it did not): the list shown is the one before. */
  loadError?: string;
  /** Where keys are kept is already said above. */
  keysSaid?: boolean;
}

/** The kinds (with the offers of the environment's keys and the add-a-source steps) and the saved sources. */
export function MediaGroups({ media, reload, loadError = '', keysSaid = false }: MediaGroupsProps) {
  const { api, t } = useSettings();
  const calls = mediaActions(api);
  const [steps, setSteps] = useState<{ kind: MediaKind | null; editing: MediaSourceView | null } | null>(null);
  const [removing, setRemoving] = useState<MediaSourceView | null>(null);
  const [error, setError] = useState('');
  // A refusal (from inside an agent's session, say) comes back as the daemon's own words.
  const change = (call: () => Promise<unknown>): Promise<void> => {
    setError('');
    return call().then(reload, (failure: unknown) => setError(t('usageCouldNotChange', { error: errorText(failure) })));
  };
  const close = (saved: boolean) => {
    setSteps(null);
    if (saved) reload();
  };
  const editing = steps?.editing ?? null;
  return (
    <>
      <SettingsGroup title={t('mediaHeading')} data-testid="media-settings">
        {loadError && <SettingsRow detail={<SettingsNote tone="danger">{t('mediaCouldNotLoad', { error: loadError })}</SettingsNote>} />}
        {mediaKindRows(media).map((row) => {
          const adding = !!steps && !steps.editing && steps.kind === row.kind;
          return (
            <Fragment key={row.kind}>
              <KindRow
                row={row}
                adding={adding}
                onDefault={(name) => void change(() => calls.setDefault(row.kind, name))}
                onPrefer={(prefer) => void change(() => calls.setPrefer(row.kind, prefer))}
                onAdd={() => setSteps({ kind: row.kind, editing: null })}
              />
              {adding && (
                <div className="oa-set-row" data-media-adding={row.kind}>
                  <MediaSourceForm kind={row.kind} editing={null} media={media} reload={reload} onDone={close} />
                </div>
              )}
              {row.suggestions.map((suggestion) => (
                <SuggestionRow
                  key={`${suggestion.provider}:${suggestion.env}`}
                  suggestion={suggestion}
                  onUse={() => change(() => calls.useSuggestion(suggestion, media.sources))}
                />
              ))}
            </Fragment>
          );
        })}
        {error && <SettingsRow detail={<SettingsNote tone="danger">{error}</SettingsNote>} />}
      </SettingsGroup>
      {media.sources.some((s) => !s.harness) && (
        <SettingsGroup title={t('mediaSources')} data-testid="media-sources">
          {/* An agent app's adapter is not saved here: it comes and goes with the app. */}
          {media.sources.filter((s) => !s.harness).map((source) =>
            editing?.name === source.name ? (
              <div key={source.name} className="oa-set-row" data-media-source={source.name}>
                <MediaSourceForm kind={null} editing={source} media={media} reload={reload} onDone={close} />
              </div>
            ) : (
              <SavedRow
                key={source.name}
                source={source}
                providers={media.providers}
                onEdit={() => setSteps({ kind: null, editing: source })}
                onRemove={() => setRemoving(source)}
              />
            ),
          )}
          {!keysSaid && !api.browserMedia && media.sources.some(keyIsKept) && <KeysKept keys={media.keys} />}
          {removing && (
            <Dialog label={t(api.browserMedia ? 'browserForgetConfirm' : 'modelsRemoveConfirm', { source: removing.label || removing.name })} onClose={() => setRemoving(null)}>
              <h2>{t(api.browserMedia ? 'browserForgetConfirm' : 'modelsRemoveConfirm', { source: removing.label || removing.name })}</h2>
              <p>{t(api.browserMedia ? 'browserForgetBody' : 'mediaRemoveBody')}</p>
              <div className="oa-dialog-actions">
                <button type="button" className="oa-btn" onClick={() => setRemoving(null)}>
                  {t('dialog.cancel')}
                </button>
                <button
                  type="button"
                  className="oa-btn"
                  data-danger="true"
                  onClick={() => {
                    const name = removing.name;
                    if (editing?.name === name) setSteps(null);
                    setRemoving(null);
                    void change(() => calls.remove(name));
                  }}
                >
                  {api.browserMedia ? t('browserForget') : t('modelsRemove')}
                </button>
              </div>
            </Dialog>
          )}
        </SettingsGroup>
      )}
    </>
  );
}

/** A saved source as a choice: its label, with its name when another choice has the same label. */
function choiceText(choice: MediaSourceView, choices: readonly MediaSourceView[]): string {
  return choices.some((other) => other !== choice && other.label === choice.label) ? `${choice.label} (${choice.name})` : choice.label;
}

/**
 * One kind: its source (or Not set up), where what it is given goes, the types that use it, who makes it first, the
 * choice of source, Test and Add.
 */
function KindRow({ row, adding, onDefault, onPrefer, onAdd }: { row: MediaKindRow; adding: boolean; onDefault(name: string): void; onPrefer(prefer: MediaPrefer): void; onAdd(): void }) {
  const { api, t } = useSettings();
  const id = useId();
  const preferId = useId();
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<MediaTestResult | null>(null);
  const [error, setError] = useState('');
  const { source } = row;
  const noun = t(MEDIA_KIND_WORDS[row.kind].noun);
  // Another source now answers (or none): the last test was of the one before.
  useEffect(() => {
    setResult(null);
    setError('');
  }, [source?.name]);
  const test = async () => {
    if (!source || testing) return;
    setTesting(true);
    setResult(null);
    setError('');
    try {
      setResult(await mediaActions(api).test({ name: source.name, kind: row.kind }));
    } catch (failure) {
      setError(errorText(failure));
    }
    setTesting(false);
  };
  const unsetEnv = source?.keyEnv && !source.keyEnv.set ? source.keyEnv.name : '';
  const warning = unsetEnv ? t('modelsKeyEnvUnset', { name: unsetEnv }) : !row.available ? (row.reason ?? '') : '';
  const note = !warning && row.reason ? row.reason : '';
  return (
    <SettingsRow
      data-media-kind={row.kind}
      data-source={source?.name ?? ''}
      label={t(MEDIA_KIND_WORDS[row.kind].label)}
      labelFor={id}
      hint={
        source ? (
          <>
            <span data-remote={source.remote}>{source.remote ? t('mediaSendsTo', { source: source.label }) : t('mediaStaysHere')}</span>
            {warning && <span data-tone="warning"> · {warning}</span>}
            {note && <span> · {note}</span>}
          </>
        ) : row.notOnSite ? (
          <span data-tone="warning" data-media-not-on-site="">
            {row.reason}
          </span>
        ) : (
          t('mediaNotSetUp')
        )
      }
      detail={
        <>
          {row.types.length > 0 && (
            <span className="oa-set-hint" data-media-types="">
              {t('mediaUsedBy', { types: row.types.map((type) => type.name).join(t('sharingListSep')) })}
            </span>
          )}
          {/* Who comes first matters once there is a source; a kind pinned before its source went keeps the choice. */}
          {/* A browser's sources: no agent app makes media there, so nothing to prefer. */}
          {!api.browserMedia && (source || row.prefer === 'source') && (
          <span className="oa-set-hint oa-set-inline" data-media-prefer-row={row.kind} title={t('mediaPreferHint')}>
            <label htmlFor={preferId}>{t('mediaPreferLabel')}</label>
            <SettingsSelect
              id={preferId}
              value={row.prefer}
              data-media-prefer={row.kind}
              options={[
                { value: 'app', label: t('mediaPreferApp') },
                { value: 'source', label: t('mediaPreferSource') },
              ]}
              onChange={(next) => onPrefer(next === 'source' ? 'source' : 'app')}
            />
          </span>
          )}
          <MediaTestOutcome result={result} error={error} />
        </>
      }
    >
      {/* A kind no site makes: no source to choose for it either. */}
      {!row.notOnSite && (
      <SettingsSelect id={id} value={source?.name ?? ''} disabled={!row.choices.length} data-media-default={row.kind} onChange={onDefault}>
        <option value="">{t('modelsNone')}</option>
        {row.choices.map((choice) => (
          // An agent app's adapter that is not connected stays in the list, greyed, with why (unless it is the choice).
          <option key={choice.name} value={choice.name} disabled={choice.available === false && choice.name !== source?.name} data-media-app={choice.harness ? '' : undefined}>
            {choice.available === false ? t('mediaAppUnavailable', { source: choiceText(choice, row.choices), reason: choice.reason ?? '' }) : choiceText(choice, row.choices)}
          </option>
        ))}
      </SettingsSelect>
      )}
      {/* The site's own source is not tried from here: it makes at the site's cost. */}
      {source && !(api.browserMedia && source.harness) && !row.notOnSite && (
        <SettingsButton variant="quiet" data-media-test={row.kind} aria-label={testing ? undefined : t('mediaTestFor', { kind: noun })} disabled={testing} onClick={() => void test()}>
          {testing && <span className="oa-spinner" aria-hidden="true" />}
          {testing ? t('sourceTesting') : t('modelsTest')}
        </SettingsButton>
      )}
      {/* A kind no site makes (video, on a site): nothing to add for it here. */}
      {!adding && !row.notOnSite && (
        <SettingsButton variant="quiet" data-media-add={row.kind} aria-label={t('mediaAddFor', { kind: noun })} onClick={onAdd}>
          <Icon d={ICON.plus} size={12} />
          {t('mediaAdd')}
        </SettingsButton>
      )}
    </SettingsRow>
  );
}

/** How a test went: its message, and what came back (the clip to play, the picture, the words heard). */
function MediaTestOutcome({ result, error }: { result: MediaTestResult | null; error: string }) {
  const { t } = useSettings();
  return (
    <>
      {result && (
        <SettingsNote tone={result.ok ? 'success' : 'danger'} {...(result.ok ? { role: 'status' } : {})}>
          {result.message}
        </SettingsNote>
      )}
      {result?.audio && <audio className="oa-set-media-audio" controls src={result.audio} aria-label={t('mediaTestClip')} />}
      {result?.image && <img className="oa-set-media-thumb" src={result.image} alt={t('mediaTestPicture')} />}
      {result?.text && (
        <span className="oa-set-hint" data-media-heard="">
          {t('mediaTestHeard', { text: result.text })}
        </span>
      )}
      {error && <SettingsNote tone="danger">{error}</SettingsNote>}
    </>
  );
}

/** A key the environment has for a kind with no source: offered with Use it, never used before. */
function SuggestionRow({ suggestion, onUse }: { suggestion: MediaSuggestion; onUse(): Promise<unknown> }) {
  const { t } = useSettings();
  const id = useId();
  const [busy, setBusy] = useState(false);
  return (
    <SettingsRow
      data-media-suggestion={suggestion.provider}
      data-kind={suggestion.kind}
      hint={
        <span id={id} className="oa-set-inline">
          <Icon d={ICON.key} size={12} />
          {t('mediaSuggestion', { env: suggestion.env, source: suggestion.label, kind: t(MEDIA_KIND_WORDS[suggestion.kind].noun) })}
        </span>
      }
    >
      <SettingsButton
        aria-describedby={id}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void onUse().finally(() => setBusy(false));
        }}
      >
        {t('mediaUseIt')}
      </SettingsButton>
    </SettingsRow>
  );
}

/** A saved source: its label and name, its key (never the key itself), its provider or program, the kinds; Edit, Remove. */
function SavedRow({ source, providers, onEdit, onRemove }: { source: MediaSourceView; providers: readonly MediaProviderInfo[]; onEdit(): void; onRemove(): void }) {
  const { api, t } = useSettings();
  const key = mediaKeyWords(source);
  // A tool of a connector: its key is the connector's (connectors.json, or the app that lends it).
  const keyText = source.tool ? t('mediaToolKeyThere') : t(key.key, key.params);
  // A provider is named only when the label does not already say it.
  const provider = source.provider ? mediaDefaultLabel(source, providers) : '';
  const what = source.tool ? (
    <span data-media-tool-of="">
      {t('mediaToolOf', { tool: source.tool.name, server: source.tool.server })}
      {source.available === false && <span data-tone="warning"> ({source.reason ?? t('mediaToolUnavailable')})</span>}
    </span>
  ) : source.command ? <code className="oa-set-code">{joinCommandLine(source.command)}</code> : provider && provider !== source.label ? provider : null;
  const kinds = MEDIA_KINDS.filter((kind) => source.kinds.includes(kind))
    .map((kind) => t(MEDIA_KIND_WORDS[kind].label))
    .join(t('sharingListSep'));
  return (
    <SettingsRow
      data-media-source={source.name}
      label={
        <>
          {source.label}
          {source.label !== source.name && <span className="oa-set-muted"> {source.name}</span>}
          {(source as { tabOnly?: boolean }).tabOnly && (
            <span data-tab-only="" className="oa-set-tag">
              {t('browserTabOnlyBadge')}
            </span>
          )}
        </>
      }
      hint={
        <>
          <span className="oa-set-inline">
            <Icon d={ICON.key} size={12} />
            {key.warning ? <span data-tone="warning">{keyText}</span> : keyText}
          </span>
          <span className="oa-set-wrap">
            {what}
            {what && ' · '}
            {kinds}
          </span>
        </>
      }
    >
      <SettingsButton variant="quiet" data-media-source-edit="" onClick={onEdit}>
        {t('modelsEdit')}
      </SettingsButton>
      <SettingsButton variant="danger" data-media-source-remove="" onClick={onRemove}>
        {api.browserMedia ? t('browserForget') : t('modelsRemove')}
      </SettingsButton>
    </SettingsRow>
  );
}

type Busy = 'install' | 'voices' | 'test' | 'save' | null;

/** `record` without `kind`'s entry. */
function without<T>(record: Partial<Record<MediaKind, T>>, kind: MediaKind): Partial<Record<MediaKind, T>> {
  const rest = { ...record };
  delete rest[kind];
  return rest;
}

/** Props of {@link MediaSourceForm}. */
export interface MediaSourceFormProps {
  /** The kind the steps were opened for (its row's Add), or null (a saved source's Edit). */
  kind: MediaKind | null;
  /** A saved source to change instead of adding one: its name stays, and so does its key unless another is given. */
  editing: MediaSourceView | null;
  media: MediaListResponse;
  /** Reads `media.list` again (after the providers are downloaded). */
  reload(): void;
  onDone(saved: boolean): void;
}

/** An address the person may follow from a provider's description: https only. */
const safeLink = (url: string | undefined): string | undefined => (url && /^https:\/\//i.test(url) ? url : undefined);

/**
 * The add-a-source steps: first who makes it (a provider, or a program of the person's own, and what it makes), then its
 * name, key, address, models and voice, with Test (unsaved) and Save. Changing a saved source starts at the second step.
 */
export function MediaSourceForm({ kind, editing, media, reload, onDone }: MediaSourceFormProps) {
  const { api, t } = useSettings();
  const calls = mediaActions(api);
  const taken = media.sources.map((s) => s.name);
  const firstKind: MediaKind = kind ?? editing?.kinds[0] ?? 'speech';
  const [draft, setDraft] = useState<MediaDraft>(() => (editing ? mediaDraftOfView(editing, media.providers) : newMediaDraft(firstKind, media)));
  const [step, setStep] = useState<1 | 2>(editing ? 2 : 1);
  // A name the person typed stays; else the name follows the provider or the program.
  const [named, setNamed] = useState(!!editing);
  const [busy, setBusy] = useState<Busy>(null);
  const [tried, setTried] = useState(false);
  const [testProblem, setTestProblem] = useState<SettingsKey | null>(null);
  // A test per kind: a source that makes speech and pictures is tried for each, and both outcomes stay shown.
  const [testing, setTesting] = useState<MediaKind | null>(null);
  const revision = useRef(0);
  const [results, setResults] = useState<Partial<Record<MediaKind, MediaTestResult>>>({});
  const [testErrors, setTestErrors] = useState<Partial<Record<MediaKind, string>>>({});
  const [installNote, setInstallNote] = useState('');
  const [voices, setVoices] = useState<MediaVoice[] | null>(null);
  const [voiceNote, setVoiceNote] = useState<{ ok: boolean; message: string } | null>(null);
  const [saveError, setSaveError] = useState('');
  // A browser's source: a provider and a pasted key only, kept in this tab only when the person says so.
  const browser = !!api.browserMedia;
  const [tabOnly, setTabOnly] = useState(editing ? (editing as { tabOnly?: boolean }).tabOnly === true : false);
  const ids = {
    origin: useId(),
    provider: useId(),
    command: useId(),
    name: useId(),
    key: useId(),
    keyField: useId(),
    keyEnv: useId(),
    keyEnvList: useId(),
    baseUrl: useId(),
    voice: useId(),
    voiceList: useId(),
    speech: useId(),
    transcript: useId(),
    image: useId(),
    music: useId(),
    sfx: useId(),
    video: useId(),
  } as const;

  const info = media.providers.find((p) => p.provider === draft.provider);
  const offered = kind ? mediaProvidersFor(kind, media.providers) : media.providers;
  const suggestions = media.suggestions.filter((s) => !kind || s.kind === kind);
  const noun = (k: MediaKind) => t(MEDIA_KIND_WORDS[k].noun);
  const title = editing ? t('sourceFormEditTitle', { source: editing.label || editing.name }) : t('mediaAddFor', { kind: noun(firstKind) });
  // The kinds to test, the one the steps were opened for first.
  const testKinds: MediaKind[] = !draft.kinds.length ? [firstKind] : kind && draft.kinds.includes(kind) ? [kind, ...draft.kinds.filter((k) => k !== kind)] : draft.kinds;

  /** Discard previews of changed settings, including answers still on their way. */
  const forget = (kind?: MediaKind) => {
    if (!kind || kind === testing || (kind === 'speech' && busy === 'voices')) revision.current++;
    setResults((others) => kind ? without(others, kind) : {});
    setTestErrors((others) => kind ? without(others, kind) : {});
    setTestProblem(null);
    setSaveError('');
  };
  /** Another provider or program: the name follows it unless the person typed one. */
  const become = (next: MediaDraft) => {
    setDraft(named ? next : { ...next, name: mediaDefaultName(next, firstKind, taken) });
    setVoices(null);
    setVoiceNote(null);
    forget();
  };
  const changed = (fields: Partial<MediaDraft>, kind?: MediaKind) => {
    setDraft((current) => ({ ...current, ...fields }));
    if (!kind || (kind === 'speech' && fields.models)) {
      setVoices(null);
      setVoiceNote(null);
    }
    forget(kind);
  };
  const setModel = (k: MediaKind, model: string) => changed({ models: { ...draft.models, [k]: model } }, k);

  // The providers came (downloaded since the steps opened): choose the first that makes the kind.
  const firstOffered = offered[0];
  useEffect(() => {
    if (draft.origin === 'provider' && !draft.provider && firstOffered) become(withMediaProvider(draft, firstOffered, suggestions));
    // Only a new first provider matters here.
  }, [firstOffered?.provider]);

  const next = () => {
    setTried(true);
    if (mediaStepOneProblem(draft)) return;
    setTried(false);
    setStep(2);
  };

  const problem = mediaDraftProblem(draft, { taken, editing });
  const save = async () => {
    setTried(true);
    if (busy || problem) return;
    setBusy('save');
    setSaveError('');
    try {
      await calls.save({ ...mediaSaveRequest(draft, { kind, editing, media }), ...(browser && tabOnly ? { tabOnly: true } : {}) } as Parameters<typeof calls.save>[0]);
      // The key is saved: the form no longer holds it.
      setDraft((current) => ({ ...current, apiKey: '' }));
      setBusy(null);
      onDone(true);
    } catch (failure) {
      setBusy(null);
      setSaveError(t('sourceCouldNotSave', { error: errorText(failure) }));
    }
  };

  const test = async (k: MediaKind) => {
    if (busy) return;
    const blocked = mediaDraftProblem(draft, { taken, editing, forTest: true });
    setTestProblem(blocked);
    if (blocked) return;
    setBusy('test');
    setTesting(k);
    const tested = revision.current;
    setResults((others) => without(others, k));
    setTestErrors((others) => without(others, k));
    try {
      const answer = await calls.test(mediaTestRequestOf(draft, k, editing, media.providers));
      if (tested === revision.current) setResults((others) => ({ ...others, [k]: answer }));
    } catch (failure) {
      if (tested === revision.current) setTestErrors((others) => ({ ...others, [k]: errorText(failure) }));
    }
    setTesting(null);
    setBusy(null);
  };

  const loadVoices = async () => {
    if (busy) return;
    const blocked = mediaDraftProblem(draft, { taken, editing, forTest: true });
    if (blocked) {
      setVoiceNote({ ok: false, message: t(blocked) });
      return;
    }
    setBusy('voices');
    setVoiceNote(null);
    const described = revision.current;
    try {
      const answer = await calls.describe(mediaDescribeRequestOf(draft, editing, media.providers));
      if (described !== revision.current) return;
      if (answer.ok) {
        const list = answer.description?.speech?.voices ?? [];
        setVoices(list);
        setVoiceNote({ ok: true, message: list.length ? t('mediaVoicesFound', { count: String(list.length) }) : t('mediaNoVoices') });
      } else setVoiceNote({ ok: false, message: answer.message || t('mediaNoVoices') });
    } catch (failure) {
      if (described === revision.current) setVoiceNote({ ok: false, message: errorText(failure) });
    } finally {
      setBusy(null);
    }
  };

  const install = async () => {
    if (busy) return;
    setBusy('install');
    setInstallNote('');
    try {
      const answer = await calls.install();
      if (!answer.package.available) setInstallNote(answer.package.reason || t('mediaPackageMissing'));
      reload();
    } catch (failure) {
      setInstallNote(t('mediaCouldNotInstall', { error: errorText(failure) }));
    }
    setBusy(null);
  };

  // The saved source's provider stays a choice even when the providers here no longer list it.
  const providerChoices: SettingsChoice[] = offered.map((p) => ({ value: p.provider, label: p.label }));
  if (draft.provider && !offered.some((p) => p.provider === draft.provider)) providerChoices.unshift({ value: draft.provider, label: info?.label ?? draft.provider });
  const kindChoices = draft.origin === 'tool' ? mediaToolKindsOf(draft) : draft.origin === 'provider' ? MEDIA_KINDS.filter((k) => info?.kinds.includes(k)) : MEDIA_KINDS;
  const stepProblem = step === 1 && tried ? mediaStepOneProblem(draft) : null;
  const shownProblem = tried ? problem : testProblem;

  const keyModes: SettingsChoice<MediaKeyMode>[] = [
    ...(draft.origin === 'command' ? [{ value: 'none' as const, label: t('modelsNoKey') }] : []),
    { value: 'env', label: t('mediaKeyEnvMode') },
    { value: 'paste', label: t('mediaKeyPasteMode') },
  ];
  const needsKey = draft.origin !== 'tool' && (draft.origin === 'command' || info?.key !== false);
  const savedKey = editing ? mediaSavedKeyText(editing) : '';
  const keyLost = !!editing && editing.hasKey && !mediaKeyStays(draft, editing);
  const pasteHint = browser
    ? savedKey && !keyLost
      ? t('browserKeyKeepHint', { key: savedKey, host: mediaKeyHost(draft, info) })
      : t('browserKeyHint', { host: mediaKeyHost(draft, info) })
    : keyLost
      ? t('mediaKeyReenter')
      : savedKey
        ? t('mediaKeyKeepHint', { key: savedKey })
        : sentences(t(keyKeptWords(media.keys)), t('mediaKeyPasteHint'));
  const keyUrl = draft.origin === 'provider' ? safeLink(info?.keyUrl) : undefined;
  const voiceList = voices ?? info?.voices ?? [];
  const current = kind ? (media.kinds.find((k) => k.kind === kind)?.source ?? media.default[kind] ?? null) : null;
  const offerDefault = !!kind && draft.kinds.includes(kind) && !!current && current !== (editing?.name ?? draft.name.trim());
  const what = draft.origin === 'tool' ? `${draft.tool ?? ''} · ${draft.server ?? ''}` : draft.origin === 'provider' ? (info?.label ?? draft.provider) : draft.command.trim();
  const summary = [what, draft.kinds.map((k) => t(MEDIA_KIND_WORDS[k].label)).join(t('sharingListSep'))].filter(Boolean).join(' · ');

  return (
    <form
      className="oa-set-form"
      data-media-source-form=""
      data-step={step}
      data-editing={editing?.name}
      aria-label={title}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (step === 1) next();
        else void save();
      }}
    >
      <div className="oa-set-form-title">{title}</div>
      {step === 1 ? (
        <>
          {!browser && (
          <div className="oa-set-field">
            <span className="oa-set-field-label" id={ids.origin}>
              {t('mediaOrigin')}
            </span>
            <SettingsSegmented
              aria-labelledby={ids.origin}
              data-media-origin=""
              value={draft.origin}
              options={[
                { value: 'provider', label: t('mediaOriginProvider') },
                { value: 'command', label: t('mediaOriginCommand') },
                { value: 'tool', label: t('mediaOriginTool') },
              ]}
              onChange={(origin) => become(origin === 'tool' ? withMediaTool(draft) : origin === 'command' ? withMediaCommand(draft) : withMediaProvider(draft, info ?? firstOffered, suggestions))}
            />
          </div>
          )}
          {draft.origin === 'tool' ? (
            <MediaToolPicker draft={draft} onChange={become} />
          ) : draft.origin === 'provider' ? (
            providerChoices.length ? (
              <Field id={ids.provider} label={t('mediaProvider')} hint={info && mediaDraftRemote(draft) ? t('mediaSendsTo', { source: info.label }) : undefined}>
                <SettingsSelect
                  id={ids.provider}
                  value={draft.provider}
                  options={providerChoices}
                  aria-describedby={info ? `${ids.provider}-hint` : undefined}
                  onChange={(id) => become(withMediaProvider(draft, media.providers.find((p) => p.provider === id), suggestions))}
                />
              </Field>
            ) : !media.package.available ? (
              <div className="oa-set-well" data-media-package="">
                <SettingsNote>{media.package.reason || t('mediaPackageMissing')}</SettingsNote>
                {installNote && <SettingsNote tone="danger">{installNote}</SettingsNote>}
                <div>
                  <SettingsButton data-media-install="" disabled={!!busy} onClick={() => void install()}>
                    {busy === 'install' && <span className="oa-spinner" aria-hidden="true" />}
                    {busy === 'install' ? t('mediaInstalling') : t('mediaInstall')}
                  </SettingsButton>
                </div>
              </div>
            ) : (
              <SettingsNote>{t('mediaNoProviders', { kind: noun(firstKind) })}</SettingsNote>
            )
          ) : (
            <Field id={ids.command} label={t('mediaCommandLine')} hint={t('mediaCommandHint')}>
              <input
                id={ids.command}
                className="oa-set-input"
                aria-describedby={`${ids.command}-hint`}
                value={draft.command}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => changed({ command: event.target.value })}
              />
            </Field>
          )}
          {kindChoices.length > 0 && (
            <fieldset className="oa-set-fieldset">
              <legend className="oa-set-field-label">{t('mediaKinds')}</legend>
              <div className="oa-set-checks">
                {kindChoices.map((k) => (
                  <label key={k} className="oa-set-check">
                    <input type="checkbox" data-media-kind-check={k} checked={draft.kinds.includes(k)} onChange={(event) => changed({ kinds: withMediaKind(draft, k, event.target.checked).kinds })} />
                    <span>{t(MEDIA_KIND_WORDS[k].label)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {stepProblem && <SettingsNote tone="danger">{t(stepProblem)}</SettingsNote>}
          <div className="oa-set-form-actions">
            <SettingsButton onClick={() => onDone(false)}>{t('dialog.cancel')}</SettingsButton>
            <SettingsButton type="submit" variant="primary" data-media-next="" disabled={!!busy}>
              {t('mediaNext')}
            </SettingsButton>
          </div>
        </>
      ) : (
        <>
          <div className="oa-set-form-head">
            <span className="oa-set-hint" data-media-summary="">
              {summary}
            </span>
            <SettingsButton
              variant="quiet"
              disabled={!!busy}
              onClick={() => {
                setTried(false);
                setStep(1);
              }}
            >
              {t('mediaBack')}
            </SettingsButton>
          </div>
          <Field id={ids.name} label={t('sourceName')} hint={t('mediaNameHint')}>
            <input
              id={ids.name}
              className="oa-set-input"
              aria-describedby={`${ids.name}-hint`}
              value={draft.name}
              readOnly={!!editing}
              maxLength={64}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                setNamed(true);
                setDraft((currentDraft) => ({ ...currentDraft, name: event.target.value }));
                setSaveError('');
              }}
            />
          </Field>
          {needsKey && (
            <div className="oa-set-field" data-media-key-mode={draft.keyMode}>
              <span className="oa-set-field-label" id={ids.key}>
                {t('sourceKey')}
              </span>
              {!browser && <SettingsSegmented aria-labelledby={ids.key} value={draft.keyMode} options={keyModes} onChange={(keyMode) => changed({ keyMode })} />}
              {draft.keyMode === 'env' && (
                <Field id={ids.keyEnv} label={t('mediaKeyEnvName')} hint={t('mediaKeyEnvHint')}>
                  <input
                    id={ids.keyEnv}
                    className="oa-set-input"
                    aria-describedby={`${ids.keyEnv}-hint`}
                    list={info?.keyEnv.length ? ids.keyEnvList : undefined}
                    value={draft.keyEnv}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => changed({ keyEnv: event.target.value })}
                  />
                  {!!info?.keyEnv.length && (
                    <datalist id={ids.keyEnvList}>
                      {info.keyEnv.map((name) => (
                        <option key={name} value={name} />
                      ))}
                    </datalist>
                  )}
                </Field>
              )}
              {draft.keyMode === 'paste' && (
                <>
                  <input
                    id={ids.keyField}
                    className="oa-set-input"
                    type="password"
                    aria-labelledby={ids.key}
                    aria-describedby={`${ids.keyField}-hint`}
                    value={draft.apiKey}
                    placeholder={savedKey && !keyLost ? savedKey : undefined}
                    spellCheck={false}
                    autoComplete="off"
                    data-1p-ignore=""
                    data-lpignore="true"
                    onChange={(event) => changed({ apiKey: event.target.value })}
                  />
                  <span id={`${ids.keyField}-hint`} className="oa-set-hint">
                    <KeyHint>{pasteHint}</KeyHint>
                  </span>
                </>
              )}
              {keyUrl && (
                <a className="oa-set-link" href={keyUrl} target="_blank" rel="noreferrer">
                  {t('mediaKeyGet')}
                </a>
              )}
            </div>
          )}
          {browser && needsKey && (
            <label className="oa-set-check">
              <input type="checkbox" data-media-tab-only="" checked={tabOnly} onChange={(event) => setTabOnly(event.target.checked)} />
              <span>
                <span className="oa-set-field-label">{t('browserTabOnly')}</span>
                <span className="oa-set-hint">{t('browserTabOnlyHint')}</span>
              </span>
            </label>
          )}
          {draft.origin === 'provider' && (
            <Field id={ids.baseUrl} label={t('mediaBaseUrl')} hint={info?.baseUrl ? t('mediaBaseUrlHint', { url: info.baseUrl }) : t('mediaBaseUrlHintPlain')}>
              <input
                id={ids.baseUrl}
                className="oa-set-input"
                aria-describedby={`${ids.baseUrl}-hint`}
                value={draft.baseUrl}
                placeholder={info?.baseUrl}
                inputMode="url"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => changed({ baseUrl: event.target.value })}
              />
            </Field>
          )}
          <div className="oa-set-well">
            {draft.kinds.map((k) => {
              const label = t('mediaModelFor', { kind: noun(k) });
              const listed = info?.models?.[k] ?? [];
              const value = draft.models[k] ?? '';
              return (
                <Field key={k} id={ids[k]} label={label}>
                  {listed.length ? (
                    <ModelPicker id={ids[k]} name={`media-${k}`} label={label} value={value} models={listed.map((id) => ({ id }))} defaultLabel={t('mediaModelDefault')} onChange={(model) => setModel(k, model)} />
                  ) : (
                    <input
                      id={ids[k]}
                      className="oa-set-input"
                      value={value}
                      placeholder={t('mediaModelDefault')}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(event) => setModel(k, event.target.value)}
                    />
                  )}
                </Field>
              );
            })}
            {draft.kinds.includes('speech') && (
              <div className="oa-set-field">
                <div className="oa-set-form-head">
                  <label className="oa-set-field-label" htmlFor={ids.voice}>
                    {t('mediaVoice')}
                  </label>
                  <SettingsButton data-media-load-voices="" disabled={!!busy} onClick={() => void loadVoices()}>
                    {busy === 'voices' && <span className="oa-spinner" aria-hidden="true" />}
                    {busy === 'voices' ? t('mediaLoadingVoices') : t('mediaLoadVoices')}
                  </SettingsButton>
                </div>
                <input
                  id={ids.voice}
                  className="oa-set-input"
                  list={voiceList.length ? ids.voiceList : undefined}
                  value={draft.voice}
                  placeholder={t('mediaModelDefault')}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => changed({ voice: event.target.value }, 'speech')}
                />
                {voiceList.length > 0 && (
                  <datalist id={ids.voiceList}>
                    {voiceList.map((voice) => (
                      <option key={voice.id} value={voice.id} label={voice.name ?? voice.id} />
                    ))}
                  </datalist>
                )}
                {voiceNote && (
                  <SettingsNote tone={voiceNote.ok ? 'success' : 'danger'} {...(voiceNote.ok ? { role: 'status' } : {})}>
                    {voiceNote.message}
                  </SettingsNote>
                )}
              </div>
            )}
          </div>
          {offerDefault && kind && (
            <label className="oa-set-check">
              <input type="checkbox" data-media-make-default="" checked={draft.makeDefault} onChange={(event) => setDraft((currentDraft) => ({ ...currentDraft, makeDefault: event.target.checked }))} />
              <span>
                <span className="oa-set-field-label">{t('mediaMakeDefaultFor', { kind: noun(kind) })}</span>
              </span>
            </label>
          )}
          {testKinds.map((k) => (
            <MediaTestOutcome key={k} result={results[k] ?? null} error={testErrors[k] ?? ''} />
          ))}
          {(shownProblem || saveError) && <SettingsNote tone="danger">{saveError || (shownProblem ? t(shownProblem) : '')}</SettingsNote>}
          <div className="oa-set-form-actions">
            {testKinds.map((k, at) => (
              <SettingsButton
                key={k}
                {...(at === testKinds.length - 1 ? { className: 'oa-set-push' } : {})}
                data-media-form-test={k}
                // One kind: "Test", named for its kind; several: each button says its kind.
                {...(testKinds.length === 1 && testing !== k ? { 'aria-label': t('mediaTestFor', { kind: noun(k) }) } : {})}
                disabled={!!busy}
                onClick={() => void test(k)}
              >
                {testing === k && <span className="oa-spinner" aria-hidden="true" />}
                {testing === k ? t('sourceTesting') : testKinds.length === 1 ? t('modelsTest') : t('mediaTestKind', { kind: noun(k) })}
              </SettingsButton>
            ))}
            <SettingsButton disabled={busy === 'save'} onClick={() => onDone(false)}>
              {t('dialog.cancel')}
            </SettingsButton>
            <SettingsButton type="submit" variant="primary" data-media-save="" disabled={!!busy}>
              {busy === 'save' ? t('sourceSaving') : t('sourceSave')}
            </SettingsButton>
          </div>
        </>
      )}
    </form>
  );
}
