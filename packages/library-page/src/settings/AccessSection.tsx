/**
 * Settings → Access: "Always allow" (on with the source it records), the types allowed as a whole (each can be taken
 * back), and the limits (calls per artifact per hour, output tokens per answer).
 */
import type { GrantsListResponse, GrantsRevokeRequest, ModelsListResponse, TypesResponse } from '@openartifactsai/protocol';
import { useEffect, useMemo, useState } from 'react';
import { alwaysAllowOf, alwaysAllowRequest, alwaysSourceOf, limitsRequestOf, typeAllowancesOf, type LimitsDraft } from './logic/access.ts';
import { sourceLabelOf, sourceOptions, typeNameOf } from './logic/usage.ts';
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSelect, SettingsSwitch } from './primitives.tsx';
import { errorText, Loading, useRead, useSettings } from './shared.tsx';

/** "Always allow" and the types allowed as a whole. */
function Permissions({ models, grants, titles, reload }: { models: ModelsListResponse; grants: GrantsListResponse; titles: ReadonlyMap<string, string>; reload(): void }) {
  const { api, t } = useSettings();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const always = alwaysAllowOf(grants.grants);
  const allowances = typeAllowancesOf(grants.grants, titles);
  const fallback = alwaysSourceOf(models);
  const options = sourceOptions(models, t, { broad: true });
  const run = async (request: GrantsRevokeRequest | null) => {
    if (!request || busy) return;
    setBusy(true);
    setError('');
    try {
      await api.call('grants.revoke', { body: request });
      reload();
    } catch (failure) {
      setError(t('usageCouldNotChange', { error: errorText(failure) }));
    }
    setBusy(false);
  };
  const state = always.on
    ? t('modelsAlwaysOn', { source: sourceLabelOf(always.provider, models) })
    : fallback
      ? t('modelsAlwaysOff')
      : `${t('modelsAlwaysOff')} ${t('modelsAlwaysNeedsSource')}`;
  return (
    <>
      <SettingsGroup title={t('modelsPermissions')}>
        <SettingsRow data-always-allow={always.on ? 'on' : 'off'} label={t('modelsAlwaysAllow')} labelId="oa-set-always-label" hint={state}>
          <SettingsSwitch
            checked={always.on}
            disabled={busy || (!always.on && !fallback)}
            aria-labelledby="oa-set-always-label"
            onChange={(next) => void run(alwaysAllowRequest(next, fallback))}
          />
        </SettingsRow>
        {always.on && options.length > 1 && (
          <SettingsRow label={t('modelsAlwaysSource')} labelFor="oa-set-always-source">
            <SettingsSelect
              id="oa-set-always-source"
              value={options.some((o) => o.value === always.provider) ? always.provider : ''}
              disabled={busy}
              onChange={(provider) => provider && void run({ scope: 'all', provider })}
            >
              {!options.some((o) => o.value === always.provider) && <option value="" disabled />}
              {options.map((option) => (
                <option key={option.value} value={option.value} disabled={option.disabled}>
                  {option.label}
                </option>
              ))}
            </SettingsSelect>
          </SettingsRow>
        )}
        {error && <SettingsRow detail={<SettingsNote tone="danger">{error}</SettingsNote>} />}
      </SettingsGroup>
      <SettingsGroup title={t('modelsTypeAllowances')}>
        {allowances.length ? (
          allowances.map((allowance) => (
            <SettingsRow
              key={allowance.typeId}
              data-type-allowance={allowance.typeId}
              label={t('modelsTypeAllowed', { type: allowance.title })}
              hint={sourceLabelOf(allowance.provider, models)}
            >
              <SettingsButton variant="danger" disabled={busy} onClick={() => void run({ scope: 'type', typeId: allowance.typeId })}>
                {t('modelsRemove')}
              </SettingsButton>
            </SettingsRow>
          ))
        ) : (
          <SettingsRow hint={t('modelsNoTypeAllowances')} />
        )}
      </SettingsGroup>
    </>
  );
}

const draftOf = (models: ModelsListResponse): LimitsDraft => ({
  perArtifactPerHour: String(models.limits.perArtifactPerHour),
  maxOutputTokens: String(models.limits.maxOutputTokens),
});

/** The hourly calls per artifact and the output cap of each answer. */
function Limits({ models, reload }: { models: ModelsListResponse; reload(): void }) {
  const { api, t } = useSettings();
  const initial = draftOf(models);
  const [draft, setDraft] = useState<LimitsDraft>(initial);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState('');
  // Saved elsewhere (another window, the command line): the form follows.
  useEffect(() => setDraft(draftOf(models)), [models.limits.perArtifactPerHour, models.limits.maxOutputTokens]);
  const checked = limitsRequestOf(draft);
  const problem = 'problem' in checked ? checked.problem : null;
  const changed = draft.perArtifactPerHour !== initial.perArtifactPerHour || draft.maxOutputTokens !== initial.maxOutputTokens;
  const save = async () => {
    if (!('request' in checked)) return;
    setState('saving');
    setError('');
    try {
      await api.call('models.set', { body: checked.request });
      setState('saved');
      reload();
    } catch (failure) {
      setState('idle');
      setError(t('usageCouldNotChange', { error: errorText(failure) }));
    }
  };
  const field = (name: keyof LimitsDraft, label: string, hint: string | null, min: number) => {
    const bad = problem === name;
    const id = `oa-set-limit-${name}`;
    return (
      <SettingsRow
        label={label}
        labelFor={id}
        hint={bad ? undefined : hint}
        detail={bad && <SettingsNote tone="danger">{t(name === 'perArtifactPerHour' ? 'modelsPerHourBad' : 'modelsMaxOutputBad')}</SettingsNote>}
      >
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          step={1}
          data-limit={name}
          className="oa-set-input oa-set-number"
          value={draft[name]}
          aria-invalid={bad || undefined}
          onChange={(event) => {
            setState('idle');
            setDraft({ ...draft, [name]: event.target.value });
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Enter' && changed && !problem) void save();
          }}
        />
      </SettingsRow>
    );
  };
  return (
    <SettingsGroup
      title={t('modelsLimits')}
      action={
        <>
          {state === 'saved' && (
            <SettingsNote tone="success" role="status">
              {t('modelsSaved')}
            </SettingsNote>
          )}
          <SettingsButton variant="primary" disabled={!changed || !!problem || state === 'saving'} onClick={() => void save()}>
            {t('modelsSaveLimits')}
          </SettingsButton>
        </>
      }
    >
      {field('perArtifactPerHour', t('modelsPerHour'), t('modelsPerHourHint'), 0)}
      {field('maxOutputTokens', t('modelsMaxOutput'), null, 1)}
      {error && <SettingsRow detail={<SettingsNote tone="danger">{error}</SettingsNote>} />}
    </SettingsGroup>
  );
}

/** The section. */
export function AccessSection() {
  const { t } = useSettings();
  const models = useRead<ModelsListResponse>('models.list');
  const grants = useRead<GrantsListResponse>('grants.list');
  const types = useRead<TypesResponse>('types');
  const titles = useMemo(() => new Map((types.data?.types ?? []).map((type) => [type.id, typeNameOf(type.title, type.id)])), [types.data]);
  const reload = () => {
    models.again();
    grants.again();
  };
  const failed = models.error || grants.error;
  if (!models.data || !grants.data) return failed ? <SettingsNote tone="danger">{t('modelsCouldNotLoad', { error: failed })}</SettingsNote> : <Loading t={t} />;
  return (
    <div className="oa-set-stack">
      {failed && <SettingsNote tone="danger">{t('modelsCouldNotLoad', { error: failed })}</SettingsNote>}
      <Permissions models={models.data} grants={grants.data} titles={titles} reload={reload} />
      <Limits models={models.data} reload={reload} />
    </div>
  );
}
