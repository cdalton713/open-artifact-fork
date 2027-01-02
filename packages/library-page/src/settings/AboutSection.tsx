/**
 * Settings → About: the runtime's version (`runtime.status`), how it stands (up to date, an update found, one waiting
 * for a restart, checks off, managed by the host app, a failed check), when it last checked, Check for updates
 * (`runtime.check`), and the update mode (`runtime.policy`: automatic, notify, or off). The host's own update offer
 * (the runtime on the daemon's page, the plugin in an app) is listed with Update / Restart now, and the release notes
 * open from here when the host has them.
 */
import type { RuntimeStatus, RuntimeUpdatePolicy } from '@openartifactsai/protocol';
import { useEffect, useState } from 'react';
import { openChangelog } from '../changelog-state.ts';
import { usePageEnv, useUpdates } from '../env.tsx';
import { Icon, ICON } from '../look.tsx';
import { runtimeStanding } from './logic/about.ts';
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSegmented } from './primitives.tsx';
import { errorText, Loading, useRead, useSettings, whenText } from './shared.tsx';

/** The host's update offer and how its run went. */
function Offer() {
  const { updates, phase, to, restart, restarting, failure, offer } = useUpdates();
  const { t } = useSettings();
  if (!updates.length && phase === 'idle') return null;
  return (
    <SettingsGroup title={offer.t('update')} data-testid="settings-update-offer">
      {updates.map((update) => (
        <SettingsRow key={update.name} label={offer.t('available', { version: update.latest })} hint={offer.t('current', { version: update.version })}>
          <SettingsButton variant="primary" disabled={phase === 'running'} onClick={() => offer.start()}>
            {phase === 'running' && <span className="oa-spinner" aria-hidden="true" />}
            {phase === 'running' ? offer.t('busy') : offer.t('update')}
          </SettingsButton>
        </SettingsRow>
      ))}
      {phase === 'done' && (
        <SettingsRow
          detail={
            <SettingsNote tone="success" role="status">
              {restarting ? t('versionRestarting', { version: to }) : `${offer.t('done', { version: to })} ${offer.t(restart ? 'done.restart' : 'done.session')}`}
            </SettingsNote>
          }
        >
          {restart && offer.restart && (
            <SettingsButton variant="primary" disabled={Boolean(restarting)} onClick={() => void offer.restart?.()}>
              {restarting && <span className="oa-spinner" aria-hidden="true" />}
              {offer.t('restart')}
            </SettingsButton>
          )}
        </SettingsRow>
      )}
      {phase === 'failed' && failure && (
        <SettingsRow
          detail={
            <SettingsNote tone="danger">
              {offer.t('failed')}: {failure.message} {offer.t(failure.left === 'unknown' ? 'failed.unknown' : 'failed.kept')}
            </SettingsNote>
          }
        >
          <SettingsButton onClick={() => offer.start()}>{offer.t('retry')}</SettingsButton>
        </SettingsRow>
      )}
    </SettingsGroup>
  );
}

const POLICY_HINT = {
  auto: 'versionPolicyAutoHint',
  prompt: 'versionPolicyPromptHint',
  bundled: 'versionPolicyManualHint',
} as const;

/** The section. */
export function AboutSection() {
  const { api, t, lang } = useSettings();
  const { changelog } = usePageEnv();
  const { phase, restarting, offer } = useUpdates();
  const read = useRead<RuntimeStatus>('runtime.status');
  // A check or policy change answers the status too: shown until the read after it lands.
  const [checked, setChecked] = useState<RuntimeStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [error, setError] = useState('');
  const [policyError, setPolicyError] = useState('');
  useEffect(() => setChecked(null), [read.data]);
  useEffect(() => {
    if (phase === 'done') read.again();
  }, [phase, read.again]);
  const status = checked ?? read.data;
  const policy = status?.policy.update;
  const check = async () => {
    setChecking(true);
    setError('');
    try {
      setChecked(await api.call<RuntimeStatus>('runtime.check', { body: {} }));
      read.again();
    } catch (failure) {
      setError(errorText(failure));
    }
    setChecking(false);
  };
  const changePolicy = async (next: RuntimeUpdatePolicy) => {
    setSavingPolicy(true);
    setPolicyError('');
    try {
      setChecked(await api.call<RuntimeStatus>('runtime.policy', { body: { policy: next } }));
      read.again();
    } catch (failure) {
      setPolicyError(t('versionPolicyFailed', { error: errorText(failure) }));
    }
    setSavingPolicy(false);
  };
  const policyEditable = Boolean(
    status &&
      status.policy.source !== 'machine' &&
      !(status.policy.source === 'adapter' && status.policy.update === 'bundled') &&
      !offer.quiet,
  );
  const line = status ? runtimeStanding(status, t) : null;
  return (
    <div className="oa-set-stack">
      <Offer />
      <SettingsGroup title={t('versionHeading')} data-testid="runtime-version">
        {!status ? (
          read.error ? (
            <SettingsRow detail={<SettingsNote tone="danger">{read.error}</SettingsNote>} />
          ) : (
            <SettingsRow detail={<Loading t={t} />} />
          )
        ) : (
          <>
            <SettingsRow
              label={
                <>
                  {t('versionRunning')} <code className="oa-set-code">v{status.running ?? '—'}</code>
                </>
              }
              detail={
                <>
                  {line && (
                    <SettingsNote tone={line.tone} data-runtime-standing="">
                      {restarting && status.pending ? t('versionRestarting', { version: status.pending }) : line.text}
                    </SettingsNote>
                  )}
                  {status.check?.at && <span className="oa-set-hint">{t('versionChecked', { when: whenText(status.check.at, lang, t) })}</span>}
                  {error && <SettingsNote tone="danger">{error}</SettingsNote>}
                </>
              }
            >
              {status.pending && offer.restart && (
                <SettingsButton variant="primary" disabled={Boolean(restarting)} data-runtime-restart="" onClick={() => void offer.restart?.()}>
                  {restarting && <span className="oa-spinner" aria-hidden="true" />}
                  {t('versionRestartNow')}
                </SettingsButton>
              )}
              <SettingsButton disabled={checking || Boolean(restarting) || policy === 'off' || policy === 'bundled'} data-runtime-check="" onClick={() => void check()}>
                {checking ? <span className="oa-spinner" aria-hidden="true" /> : <Icon d={ICON.refresh} size={12} />}
                {checking ? t('versionChecking') : t('versionCheck')}
              </SettingsButton>
            </SettingsRow>
            {policyEditable && policy && policy !== 'off' && (
              <SettingsRow
                label={t('versionPolicyLabel')}
                labelId="runtime-policy-label"
                hint={t(POLICY_HINT[policy])}
                detail={policyError && <SettingsNote tone="danger">{policyError}</SettingsNote>}
                data-testid="runtime-policy-row"
              >
                <SettingsSegmented<RuntimeUpdatePolicy>
                  aria-labelledby="runtime-policy-label"
                  data-runtime-policy=""
                  value={policy}
                  disabled={savingPolicy || Boolean(restarting)}
                  options={[
                    { value: 'auto', label: t('versionPolicyAuto') },
                    { value: 'prompt', label: t('versionPolicyPrompt') },
                    { value: 'bundled', label: t('versionPolicyManual') },
                  ]}
                  onChange={(next) => void changePolicy(next)}
                />
              </SettingsRow>
            )}
          </>
        )}
        {changelog && (
          <SettingsRow label={t('changelog.all')}>
            <SettingsButton onClick={openChangelog}>{t('aboutShowChangelog')}</SettingsButton>
          </SettingsRow>
        )}
      </SettingsGroup>
    </div>
  );
}
