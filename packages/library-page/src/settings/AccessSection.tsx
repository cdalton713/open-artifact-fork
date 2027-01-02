/**
 * Settings → Access: what agents may do and remote access (the person's own library only), "Always allow" (on with the
 * source it records), the types allowed as a whole (each can be taken back), and the limits: calls per artifact per
 * hour and output tokens per answer, calls per day of each source with a key of the person's (with today's count, and a
 * warning from 80% on), and the same two for each kind of media they have a source for.
 */
import { AGENT_ACCESS, agentAccessOf, OWNER_SIGN_OUT_PATH, type AgentAccess, type LibraryAccessStatus, type RemoteDevice, type SendListResponse, type SitesView } from '@openartifactsai/protocol';
import type { GrantsListResponse, GrantsRevokeRequest, MediaKind, MediaListResponse, ModelsListResponse, TypesResponse } from '@openartifactsai/protocol';
import { type InputHTMLAttributes, type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import {
  alwaysAllowOf,
  alwaysAllowRequest,
  alwaysSourceOf,
  dayCountWords,
  limitsRequestOf,
  mediaLimitRows,
  mediaLimitsDraftOf,
  mediaLimitsRequestOf,
  modelDayCounts,
  typeAllowancesOf,
  type DayCount,
  type LimitsDraft,
  type MediaLimitsDraft,
} from './logic/access.ts';
import { MEDIA_KIND_WORDS, mediaActions, mediaShown } from './logic/media-sources.ts';
import { sendTargetTitle, sendText } from './logic/send-targets.ts';
import { sourceLabelOf, sourceOptions, typeNameOf } from './logic/usage.ts';
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSelect, SettingsSwitch } from './primitives.tsx';
import { CopyBlock, errorText, Loading, type Read, Tag, useRead, useSettings, whenText } from './shared.tsx';

/** A translated sentence with `{command}` shown as code. */
function withCommand(text: string, command: string): ReactNode {
  const [before, after] = text.split('{command}');
  return after === undefined ? text : <>{before}<code className="oa-set-code">{command}</code>{after}</>;
}

/** What agents may do: one level for every agent app, previewed before it is saved, and taken back the same way. */
function AgentAccess({ current }: { current: Read<LibraryAccessStatus> }) {
  const { api, t } = useSettings();
  const sites = useRead<SitesView>('sites');
  const sends = useRead<SendListResponse>('send.list');
  const [choice, choose] = useState<AgentAccess | null>(null);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState('');
  const saved = current.data?.agentAccess;
  const level = choice ?? saved;
  const changed = !!choice && choice !== saved;
  const busy = status === 'saving';
  const save = async () => {
    if (!changed || busy) return;
    setStatus('saving');
    setError('');
    try {
      await api.call('access.agent.set', { body: { value: choice } });
      setStatus('saved');
      current.again();
    } catch (failure) {
      setError(errorText(failure));
      setStatus('idle');
    }
  };
  useEffect(() => {
    if (choice === saved) choose(null);
  }, [saved, choice]);
  const labels = { protected: t('agentProtected'), sharing: t('agentSharing'), full: t('agentFull') };
  // In protected mode a site or a send target the person allowed by itself still takes what an agent sends: say which.
  const allowed = (sites.data?.sites ?? []).filter((site) => site.agentMayPublish).map((site) => site.name);
  const sendsTo = (sends.data?.targets ?? []).filter((target) => target.agent === 'allowed').map((target) => sendText(sendTargetTitle(target), t));
  const failed = error || current.error;
  return (
    <SettingsGroup title={t('agentPermissions')}>
      {level ? (
        <SettingsRow
          label={t('agentScope')}
          labelFor="oa-agent-access"
          hint={t('agentScopeHint')}
          detail={
            <>
              <SettingsNote tone={level === 'full' ? 'warning' : 'info'} id="oa-agent-detail">
                {t(level === 'full' ? 'agentFullHint' : level === 'sharing' ? 'agentSharingHint' : 'agentProtectedHint')}
              </SettingsNote>
              {level === 'protected' && allowed.length > 0 && <SettingsNote>{t('agentSitesAllowed', { sites: allowed.join(', ') })}</SettingsNote>}
              {level === 'protected' && sendsTo.length > 0 && <SettingsNote data-testid="agent-sends">{t('agentSendsAllowed', { targets: sendsTo.join(', ') })}</SettingsNote>}
              {changed && status !== 'saved' && (
                <div className="oa-set-form-actions">
                  <span className="oa-set-hint oa-set-push">{t('agentUnsaved', { level: labels[saved ?? 'protected'] })}</span>
                  <SettingsButton variant="quiet" disabled={busy} onClick={() => { choose(null); setError(''); }}>{t('dialog.cancel')}</SettingsButton>
                  <SettingsButton variant={level === 'full' ? 'danger' : 'primary'} disabled={busy} onClick={() => void save()}>
                    {busy && <span className="oa-spinner" aria-hidden="true" />}
                    {t('agentApply')}
                  </SettingsButton>
                </div>
              )}
              {status === 'saved' && <SettingsNote role="status" tone="success">{t('agentApplied')}</SettingsNote>}
              {failed && <SettingsNote tone="danger">{failed}</SettingsNote>}
            </>
          }
        >
          <SettingsSelect id="oa-agent-access" aria-describedby="oa-agent-detail" value={level} disabled={busy}
            onChange={(value) => { choose(agentAccessOf(value)); setStatus('idle'); setError(''); }}>
            {AGENT_ACCESS.map((value) => <option key={value} value={value}>{labels[value]}</option>)}
          </SettingsSelect>
        </SettingsRow>
      ) : (
        <SettingsRow detail={failed ? <SettingsNote tone="danger">{failed}</SettingsNote> : <Loading t={t} />} />
      )}
    </SettingsGroup>
  );
}

/** One browser that is signed in over HTTPS, and signing it out from this computer. */
function Device({ device, again }: { device: RemoteDevice; again(): void }) {
  const { api, t, lang } = useSettings();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { browser, system } = device;
  const name = browser && system ? t('remoteDeviceOn', { browser, system }) : (browser ?? system ?? t('remoteDeviceUnknown'));
  const recent = Date.now() - Date.parse(device.lastUsedAt) < 60_000;
  const signOut = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.call('access.signout', { body: { device: device.id } });
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
    again();
  };
  return (
    <SettingsRow
      data-remote-device={device.id}
      label={name}
      hint={[recent ? t('remoteDeviceNow') : t('remoteDeviceUsed', { when: whenText(device.lastUsedAt, lang, t) }), t(device.remembered ? 'remoteDeviceKept' : 'remoteDeviceVisit')].join(' · ')}
      detail={error && <SettingsNote tone="danger">{error}</SettingsNote>}
    >
      <SettingsButton variant="quiet" disabled={busy} aria-label={t('remoteSignOutDevice', { device: name })} onClick={() => void signOut()}>
        {t('remoteSignOut')}
      </SettingsButton>
    </SettingsRow>
  );
}

/**
 * HTTPS access to this library from the person's other devices. Turned on, off and signed in to only from a terminal
 * on this computer, which lists the browsers signed in and can sign each out; one of those browsers can sign itself out.
 */
function RemoteAccess({ remote, again }: { remote: NonNullable<LibraryAccessStatus['remote']>; again(): void }) {
  const { t } = useSettings();
  if (remote.signedIn) {
    return (
      <SettingsGroup title={t('remoteLibrary')} data-testid="remote-access" data-state="signed-in">
        <SettingsRow label={t('remoteThisBrowser')} hint={t('remoteSignedIn')}>
          <form method="post" action={OWNER_SIGN_OUT_PATH}>
            <SettingsButton type="submit">{t('remoteSignOut')}</SettingsButton>
          </form>
        </SettingsRow>
      </SettingsGroup>
    );
  }
  if (remote.origin) {
    return (
      <>
        <SettingsGroup title={t('remoteLibrary')} data-testid="remote-access" data-state="on">
          <SettingsRow label={t('remoteAccess')} hint={t('remoteOnHint')} detail={<CopyBlock text={remote.origin} t={t} testId="remote-address" />}>
            <Tag tone="accent">{t('remoteOn')}</Tag>
          </SettingsRow>
          <SettingsRow
            label={t('remoteSignIn')}
            hint={t('remoteSignInHint')}
            detail={
              <>
                <CopyBlock text="open-artifacts access code" t={t} testId="remote-code-command" />
                <SettingsNote>{withCommand(t('remoteTurnOff'), 'open-artifacts access disable')}</SettingsNote>
              </>
            }
          />
        </SettingsGroup>
        {remote.devices && (
          <SettingsGroup title={t('remoteDevices')} data-testid="remote-devices">
            {remote.devices.length ? remote.devices.map((device) => <Device key={device.id} device={device} again={again} />) : <SettingsRow hint={t('remoteNoDevices')} />}
          </SettingsGroup>
        )}
      </>
    );
  }
  return (
    <SettingsGroup title={t('remoteLibrary')} data-testid="remote-access" data-state="off">
      <SettingsRow
        label={t('remoteAccess')}
        hint={t('remoteSetup')}
        detail={
          <>
            {remote.problem && <SettingsNote tone="warning">{t('remoteProblem', { problem: remote.problem })}</SettingsNote>}
            <CopyBlock text="open-artifacts access --help" t={t} />
          </>
        }
      >
        <Tag>{t('remoteOff')}</Tag>
      </SettingsRow>
    </SettingsGroup>
  );
}

/** The person's own library: what agents may do, and remote access when this daemon can offer it. */
function LocalAccess() {
  const current = useRead<LibraryAccessStatus>('access.status');
  const remote = current.data?.remote;
  return (
    <>
      <AgentAccess current={current} />
      {remote && <RemoteAccess remote={remote} again={current.again} />}
    </>
  );
}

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
  perSourcePerDay: String(models.limits.perSourcePerDay),
  maxOutputTokens: String(models.limits.maxOutputTokens),
});

/** Each source's calls today against its daily limit, with a warning when it nears it or is spent. */
function DayCounts({ days }: { days: readonly DayCount[] }) {
  const { t } = useSettings();
  return days.map((day) => {
    const words = dayCountWords(day);
    return (
      <SettingsNote key={day.name} tone={words.state === 'ok' ? 'info' : 'warning'} data-day-count={day.name} data-day-state={words.state}>
        {t(words.key, words.params)}
      </SettingsNote>
    );
  });
}

/** A limit's number field: Enter saves. */
function LimitInput({ onSave, ...rest }: { onSave(): void } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      type="number"
      inputMode="numeric"
      step={1}
      className="oa-set-input oa-set-number"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Enter') onSave();
      }}
      {...rest}
    />
  );
}

/** The calls per artifact per hour and per source per day, and the output cap of each answer. */
function Limits({ models, reload }: { models: ModelsListResponse; reload(): void }) {
  const { api, t } = useSettings();
  const initial = draftOf(models);
  const [draft, setDraft] = useState<LimitsDraft>(initial);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState('');
  // Saved elsewhere (another window, the command line): the form follows.
  useEffect(() => setDraft(draftOf(models)), [models.limits.perArtifactPerHour, models.limits.maxOutputTokens, models.limits.perSourcePerDay]);
  const checked = limitsRequestOf(draft);
  const problem = 'problem' in checked ? checked.problem : null;
  const changed = (Object.keys(initial) as (keyof LimitsDraft)[]).some((name) => draft[name] !== initial[name]);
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
  const field = (name: keyof LimitsDraft, label: string, hint: string | null, min: number, days?: readonly DayCount[]) => {
    const bad = problem === name;
    const id = `oa-set-limit-${name}`;
    return (
      <SettingsRow
        label={label}
        labelFor={id}
        hint={bad ? undefined : hint}
        detail={
          <>
            {bad && <SettingsNote tone="danger">{t(name === 'maxOutputTokens' ? 'modelsMaxOutputBad' : 'modelsPerHourBad')}</SettingsNote>}
            {days && <DayCounts days={days} />}
          </>
        }
      >
        <LimitInput
          id={id}
          min={min}
          data-limit={name}
          value={draft[name]}
          aria-invalid={bad || undefined}
          onChange={(event) => {
            setState('idle');
            setDraft({ ...draft, [name]: event.target.value });
          }}
          onSave={() => {
            if (changed && !problem) void save();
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
      {field('perSourcePerDay', t('modelsPerSourceDay'), t('modelsPerSourceDayHint'), 0, modelDayCounts(models))}
      {field('maxOutputTokens', t('modelsMaxOutput'), null, 1)}
      {error && <SettingsRow detail={<SettingsNote tone="danger">{error}</SettingsNote>} />}
    </SettingsGroup>
  );
}

/** The limits of each kind of media the person has a source for; nothing when they have none. */
function MediaLimits() {
  const { api, t } = useSettings();
  const media = useRead<MediaListResponse>('media.list');
  const rows = useMemo(() => (media.data ? mediaLimitRows(media.data) : []), [media.data]);
  const saved = mediaLimitsDraftOf(rows);
  const savedText = JSON.stringify(saved);
  const [draft, setDraft] = useState<MediaLimitsDraft>(saved);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState('');
  const headId = useId();
  // Saved elsewhere, or a kind has its first source: the form follows.
  useEffect(() => setDraft(JSON.parse(savedText) as MediaLimitsDraft), [savedText]);
  if (!rows.length) return media.error ? <SettingsNote tone="danger">{t('mediaCouldNotLoad', { error: media.error })}</SettingsNote> : null;
  const checked = mediaLimitsRequestOf(draft, rows);
  const problem = 'problem' in checked ? checked.problem : null;
  const request = 'request' in checked ? checked.request : null;
  const save = async () => {
    if (!request || state === 'saving') return;
    setState('saving');
    setError('');
    try {
      await mediaActions(api).save(request);
      setState('saved');
      media.again();
    } catch (failure) {
      setState('idle');
      setError(t('usageCouldNotChange', { error: errorText(failure) }));
    }
  };
  const field = (kind: MediaKind, name: 'hour' | 'day') => (
    <label className="oa-set-limit">
      <LimitInput
        min={0}
        data-media-limit={`${kind}:${name}`}
        aria-label={t(name === 'hour' ? 'mediaPerHourOf' : 'mediaPerDayOf', { kind: t(MEDIA_KIND_WORDS[kind].label) })}
        aria-describedby={headId}
        aria-invalid={(problem?.kind === kind && problem.field === name) || undefined}
        value={draft[kind]?.[name] ?? ''}
        onChange={(event) => {
          setState('idle');
          setDraft({ ...draft, [kind]: { hour: '', day: '', ...draft[kind], [name]: event.target.value } });
        }}
        onSave={() => void save()}
      />
      <span aria-hidden="true">{t(name === 'hour' ? 'mediaPerHour' : 'mediaPerDay')}</span>
    </label>
  );
  return (
    <SettingsGroup
      title={t('mediaLimits')}
      data-testid="media-limits"
      action={
        <>
          {state === 'saved' && (
            <SettingsNote tone="success" role="status">
              {t('modelsSaved')}
            </SettingsNote>
          )}
          <SettingsButton variant="primary" data-media-limits-save="" disabled={!request || state === 'saving'} onClick={() => void save()}>
            {t('modelsSaveLimits')}
          </SettingsButton>
        </>
      }
    >
      <SettingsRow hint={<span id={headId}>{t('mediaLimitsHint')}</span>} />
      {rows.map((row) => (
        <SettingsRow
          key={row.kind}
          label={t(MEDIA_KIND_WORDS[row.kind].label)}
          detail={
            <>
              {problem?.kind === row.kind && <SettingsNote tone="danger">{t('modelsPerHourBad')}</SettingsNote>}
              <DayCounts days={row.days} />
            </>
          }
        >
          {field(row.kind, 'hour')}
          {row.days.length > 0 && field(row.kind, 'day')}
        </SettingsRow>
      ))}
      {error && <SettingsRow detail={<SettingsNote tone="danger">{error}</SettingsNote>} />}
    </SettingsGroup>
  );
}

/** The section. */
export function AccessSection() {
  const { api, t } = useSettings();
  const models = useRead<ModelsListResponse>('models.list');
  const grants = useRead<GrantsListResponse>('grants.list');
  const types = useRead<TypesResponse>('types');
  const titles = useMemo(() => new Map((types.data?.types ?? []).map((type) => [type.id, typeNameOf(type.title, type.id)])), [types.data]);
  const reload = () => {
    models.again();
    grants.again();
  };
  const failed = models.error || grants.error;
  return (
    <div className="oa-set-stack">
      {!api.browserKeys && <LocalAccess />}
      {failed && <SettingsNote tone="danger">{t('modelsCouldNotLoad', { error: failed })}</SettingsNote>}
      {models.data && grants.data ? (
        <>
          <Permissions models={models.data} grants={grants.data} titles={titles} reload={reload} />
          <Limits models={models.data} reload={reload} />
          {mediaShown(api) && <MediaLimits />}
        </>
      ) : !failed && <Loading t={t} />}
    </div>
  );
}
