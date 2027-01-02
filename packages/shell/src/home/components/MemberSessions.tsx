/** Site settings for admins. Look up an exact account, then confirm against its stable id. */
import { Dialog, SettingsButton, SettingsGroup, SettingsNote } from '@openartifactsai/library-page';
import { useRef, useState } from 'react';
import { answerOf, ApiError } from '../../lib/api.ts';
import { t, type MessageKey } from '../../lib/i18n.ts';

interface Member {
  id: string;
  name: string;
  email: string | null;
  emailVerified: boolean;
}

type Counts = { sessions: number; tokens: number };

async function post<T>(action: string, body: Record<string, string>): Promise<T> {
  const response = await fetch(`/api/open-artifacts.admin.${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
  });
  return answerOf<T>(response);
}

function failure(error: unknown): MessageKey {
  if (error instanceof ApiError) {
    if (error.status === 400) return 'memberInvalid';
    if (error.status === 401) return 'memberSignIn';
    if (error.status === 403) return 'memberForbidden';
    if (error.status === 404) return 'memberMissing';
  }
  return 'memberFailed';
}

export function MemberSessions() {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [member, setMember] = useState<Member | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [result, setResult] = useState<Counts | null>(null);

  async function lookup() {
    if (busy || member || !query.trim()) return;
    setBusy(true);
    setResult(null);
    setError(null);
    try {
      const found = await post<Member>('users.lookup', { user: query.trim() });
      if (!found.id) throw new Error();
      setMember(found);
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (busy || !member) return;
    setBusy(true);
    try {
      const ended = await post<Counts>('sessions.revoke', { userId: member.id });
      if (!Number.isInteger(ended.sessions) || !Number.isInteger(ended.tokens)) throw new Error();
      setResult(ended);
    } catch (e) {
      setError(failure(e));
    } finally {
      setMember(null);
      setBusy(false);
    }
  }

  const close = () => {
    if (!busy) setMember(null);
  };
  return (
    <div className="oa-set-stack" data-member-sessions="">
      <SettingsGroup>
        <form className="oa-set-row" onSubmit={(event) => { event.preventDefault(); void lookup(); }}>
          <div className="oa-set-form">
            <label htmlFor="member-query" className="oa-set-label">{t('memberQuery')}</label>
            <div className="oa-set-inline-field">
              <input
                ref={input}
                id="member-query"
                className="oa-set-input"
                value={query}
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="none"
                readOnly={busy}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setError(null);
                  setResult(null);
                }}
              />
              <SettingsButton type="submit" disabled={busy || !query.trim()}>{busy && !member ? t('loading') : t('memberLookup')}</SettingsButton>
            </div>
            {error && <SettingsNote tone="danger">{t(error)}</SettingsNote>}
            {result && <SettingsNote tone="success" role="status" data-member-result="">{t('memberEnded', result)}</SettingsNote>}
          </div>
        </form>
      </SettingsGroup>
      <SettingsNote>{t('memberScope')}</SettingsNote>
      {member && (
        <Dialog label={t('memberConfirm')} onClose={close} returnFocus={input.current}>
          <h2>{t('memberConfirm')}</h2>
          <p>
            <strong><bdi>{member.name}</bdi></strong>
            {member.email && <><br /><bdi>{member.email}</bdi> {!member.emailVerified && t('memberUnverified')}</>}
            <br /><code>{member.id}</code>
          </p>
          <p>{t('memberEffect')}</p>
          <div className="oa-dialog-actions">
            <button type="button" className="oa-btn" disabled={busy} onClick={close}>{t('cancel')}</button>
            <button type="button" className="oa-btn" data-danger="true" data-revoke-member="" disabled={busy} onClick={() => void revoke()}>
              {busy ? t('loading') : t('memberRevoke')}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
