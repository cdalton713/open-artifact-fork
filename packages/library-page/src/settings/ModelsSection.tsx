/**
 * Settings → Models: the model sources pages may use (add, edit, test, make default, remove, the default), the agent
 * apps that answer too (the model and effort of their command line), and under them who makes sound, pictures and
 * video (MediaSources.tsx; on a site's page only where its pages make media). A source's key is never shown: its last four characters at most.
 */
import type { HarnessSourceView, ModelProviderView, ModelsListResponse, ModelsTestResult } from '@openartifactsai/protocol';
import { useState } from 'react';
import { Dialog } from '../components/Dialog.tsx';
import { Icon, ICON } from '../look.tsx';
import { HarnessEditor } from './HarnessEditor.tsx';
import { KeysKept } from './KeyWords.tsx';
import { MediaSources } from './MediaSources.tsx';
import { keyIsKept } from './logic/key-storage.ts';
import { harnessChoiceSummary } from './logic/model-picker.ts';
import { savedKeyText } from './logic/model-sources.ts';
import { harnessDetailOf } from './logic/usage.ts';
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSelect } from './primitives.tsx';
import { errorText, Loading, Tag, useRead, useSettings } from './shared.tsx';
import { SourceForm } from './SourceForm.tsx';

/** One key source: its name, host, key hint and models; Make default, Edit, Test, Remove. */
function SourceRow({ source, isDefault, onChanged, onEdit, onRemove }: { source: ModelProviderView; isDefault: boolean; onChanged(): void; onEdit(): void; onRemove(): void }) {
  const { api, t } = useSettings();
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ModelsTestResult | null>(null);
  const [error, setError] = useState('');
  const key = savedKeyText(source);
  const test = async () => {
    setTesting(true);
    setResult(null);
    setError('');
    try {
      setResult(await api.call<ModelsTestResult>('models.test', { body: { name: source.name } }));
    } catch (failure) {
      setError(errorText(failure));
    }
    setTesting(false);
  };
  const makeDefault = async () => {
    try {
      await api.call('models.set', { body: { name: source.name, makeDefault: true } });
      onChanged();
    } catch (failure) {
      setError(t('usageCouldNotChange', { error: errorText(failure) }));
    }
  };
  const unsetEnv = source.keyEnv && !source.keyEnv.set ? source.keyEnv.name : '';
  const browser = !!api.browserKeys;
  return (
    <SettingsRow
      data-model-source={source.name}
      label={
        <>
          {source.label || source.name}
          {source.host && <span className="oa-set-muted"> {source.host}</span>}
          {isDefault && <Tag tone="accent">{t('modelsDefault')}</Tag>}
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
            {unsetEnv ? <span data-tone="warning">{t('modelsKeyEnvUnset', { name: unsetEnv })}</span> : key || t('modelsNoKey')}
          </span>
          <span className="oa-set-wrap">
            {t('modelsTierModels', { default: source.models.default, quick: source.models.quick || source.models.default, complex: source.models.complex || source.models.default })}
          </span>
        </>
      }
      detail={
        <>
          {result && (
            <SettingsNote tone={result.ok ? 'success' : 'danger'} {...(result.ok ? { role: 'status' } : {})}>
              {result.ok ? `${t('sourceTestOk')} ${result.message}` : result.message}
            </SettingsNote>
          )}
          {error && <SettingsNote tone="danger">{error}</SettingsNote>}
        </>
      }
    >
      {!isDefault && (
        <SettingsButton variant="quiet" onClick={() => void makeDefault()}>
          {t('modelsMakeDefault')}
        </SettingsButton>
      )}
      <SettingsButton variant="quiet" data-model-source-edit="" onClick={onEdit}>
        {t('modelsEdit')}
      </SettingsButton>
      <SettingsButton variant="quiet" disabled={testing} onClick={() => void test()}>
        {testing && <span className="oa-spinner" aria-hidden="true" />}
        {testing ? t('sourceTesting') : t('modelsTest')}
      </SettingsButton>
      <SettingsButton variant="danger" data-model-source-remove="" onClick={onRemove}>
        {browser ? t('browserForget') : t('modelsRemove')}
      </SettingsButton>
    </SettingsRow>
  );
}

/** The sources (keys and agent apps), the add-a-source form, and the default. */
function Sources({ models, reload }: { models: ModelsListResponse; reload(): void }) {
  const { api, t } = useSettings();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ModelProviderView | null>(null);
  const [error, setError] = useState('');
  const taken = models.providers.map((p) => p.name);
  const browser = !!api.browserKeys;
  const change = (body: unknown) =>
    api.call('models.set', { body }).then(reload, (failure: unknown) => setError(t('usageCouldNotChange', { error: errorText(failure) })));
  const remove = async (source: ModelProviderView) => {
    try {
      await api.call('models.remove', { body: { name: source.name } });
      reload();
    } catch (failure) {
      setError(t('usageCouldNotChange', { error: errorText(failure) }));
    }
  };
  const current = models.default && models.providers.some((p) => p.name === models.default) ? models.default : '';
  return (
    <SettingsGroup
      title={t('modelsSources')}
      action={
        !adding && (
          <SettingsButton
            data-testid="models-add-source"
            onClick={() => {
              setEditing(null);
              setAdding(true);
            }}
          >
            <Icon d={ICON.plus} size={12} />
            {t('modelsAddSource')}
          </SettingsButton>
        )
      }
    >
      {models.providers.map((source) =>
        editing === source.name ? (
          <div key={source.name} className="oa-set-row" data-model-source={source.name}>
            <SourceForm
              keys={models.keys}
              initial={source}
              taken={taken}
              onSaved={() => {
                setEditing(null);
                reload();
              }}
              onCancel={() => setEditing(null)}
            />
          </div>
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
        <AgentRow
          key={harness.provider}
          harness={harness}
          editing={editing === harness.provider}
          onEdit={() => {
            setAdding(false);
            setEditing(harness.provider);
          }}
          onDone={(saved) => {
            setEditing(null);
            if (saved) reload();
          }}
        />
      ))}
      {!models.providers.length && !models.harnesses?.length && !adding && <SettingsRow hint={t('modelsNoSources')} />}
      {adding && (
        <div className="oa-set-row">
          <SourceForm
            keys={models.keys}
            taken={taken}
            onSaved={() => {
              setAdding(false);
              reload();
            }}
            onCancel={() => setAdding(false)}
          />
        </div>
      )}
      {models.providers.length > 0 && (
        <SettingsRow label={t('modelsDefaultSource')} labelFor="oa-set-default-source" hint={t('modelsDefaultHint')}>
          <SettingsSelect id="oa-set-default-source" value={current} onChange={(name) => name && void change({ name, makeDefault: true })}>
            {!current && (
              <option value="" disabled>
                {t('modelsNone')}
              </option>
            )}
            {models.providers.map((p) => (
              <option key={p.name} value={p.name}>
                {p.label || p.name}
              </option>
            ))}
          </SettingsSelect>
        </SettingsRow>
      )}
      {!browser && models.providers.some(keyIsKept) && <KeysKept keys={models.keys} />}
      {error && <SettingsRow detail={<SettingsNote tone="danger">{error}</SettingsNote>} />}
      {removing && (
        <Dialog label={t(browser ? 'browserForgetConfirm' : 'modelsRemoveConfirm', { source: removing.label || removing.name })} onClose={() => setRemoving(null)}>
          <h2>{t(browser ? 'browserForgetConfirm' : 'modelsRemoveConfirm', { source: removing.label || removing.name })}</h2>
          <p>{t(browser ? 'browserForgetBody' : 'modelsRemoveBody')}</p>
          <div className="oa-dialog-actions">
            <button type="button" className="oa-btn" onClick={() => setRemoving(null)}>
              {t('dialog.cancel')}
            </button>
            <button
              type="button"
              className="oa-btn"
              data-danger="true"
              onClick={() => {
                void remove(removing);
                setRemoving(null);
              }}
            >
              {browser ? t('browserForget') : t('modelsRemove')}
            </button>
          </div>
        </Dialog>
      )}
    </SettingsGroup>
  );
}

/** One agent app: how it answers, and the model and effort of its command line when it has one. */
function AgentRow({ harness, editing, onEdit, onDone }: { harness: HarnessSourceView; editing: boolean; onEdit(): void; onDone(saved: boolean): void }) {
  const { t } = useSettings();
  const unavailable = harness.available ? '' : harness.reason || t('grantUnavailable');
  const [via, ...rest] = harnessDetailOf(harness, t);
  return (
    <SettingsRow
      data-model-source={harness.provider}
      data-unavailable={harness.available ? undefined : ''}
      aria-disabled={harness.available ? undefined : true}
      label={
        <>
          <span className={harness.available ? undefined : 'oa-set-muted'}>{harness.title}</span>
          {/* How it answers ("through its command line") reads as part of the name, not as a sentence of its own. */}
          <span className="oa-set-muted"> {[t('modelsAgentApp'), via].join(' · ')}</span>
        </>
      }
      hint={
        rest.length
          ? rest.map((line, i) => (
              <span key={line} {...(line === unavailable ? { 'data-tone': 'warning' } : {})}>
                {i > 0 ? ' · ' : ''}
                {line}
              </span>
            ))
          : undefined
      }
      detail={
        <>
          {harness.cli && (
            <span className="oa-set-hint" data-harness-summary="" data-applies={harness.cli.applies}>
              {harnessChoiceSummary(harness.cli, t)}
            </span>
          )}
          {harness.cli && editing && <HarnessEditor harness={harness} onSaved={() => onDone(true)} onCancel={() => onDone(false)} />}
        </>
      }
    >
      {harness.cli && !editing && (
        <SettingsButton variant="quiet" data-harness-change="" onClick={onEdit}>
          {t('harnessChange')}
        </SettingsButton>
      )}
    </SettingsRow>
  );
}

/** The section: on a site that keeps no model sources here but makes media (`browserMedia.only`), the media part alone. */
export function ModelsSection() {
  const { api } = useSettings();
  if (api.browserMedia?.only) {
    return (
      <div data-testid="model-settings" className="oa-set-stack">
        <MediaSources />
      </div>
    );
  }
  return <ModelsAndMedia />;
}

/** The model sources, then the media part. */
function ModelsAndMedia() {
  const { t } = useSettings();
  const models = useRead<ModelsListResponse>('models.list');
  if (!models.data) return models.error ? <SettingsNote tone="danger">{t('modelsCouldNotLoad', { error: models.error })}</SettingsNote> : <Loading t={t} />;
  return (
    <div data-testid="model-settings" className="oa-set-stack">
      {models.error && <SettingsNote tone="danger">{t('modelsCouldNotLoad', { error: models.error })}</SettingsNote>}
      <Sources models={models.data} reload={models.again} />
      <MediaSources keysSaid={models.data.providers.some(keyIsKept)} />
    </div>
  );
}
