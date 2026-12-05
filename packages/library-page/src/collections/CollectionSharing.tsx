/**
 * A collection's sharing: one card per site that shares collections (the official site, then the added ones), modelled
 * on Settings → Sharing's rows. Not shared: Share… asks first, from `collections.share.facts` (what is uploaded, what is
 * left out and why, who can open it, copies, the account's share places, the site's terms), signing this computer in
 * there first when it is not. While it is sent the card shows how far it got (`collections.share.status`, read while
 * `collections.share` runs). Shared: its link, when it was last sent, how many of its artifacts are there and which are
 * left out, Update now when something here is not there yet, automatic updates, copies, and Stop sharing (asked
 * first). A share the site ended says why, with Share again. Every change is the person's: the daemon refuses these
 * routes inside an agent's session.
 */
import type {
  CollectionShareFacts,
  CollectionShareView,
  CollectionView,
  GeneralAccess,
  ShareRequest,
  ShareRole,
  ShareView,
  SiteSignInStart,
  SitesView,
  SiteView,
} from '@openartifactsai/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Dialog } from '../components/Dialog.tsx';
import type { Translate } from '../i18n.ts';
import { errorCode } from '../library/routes.ts';
import { Icon, ICON } from '../look.tsx';
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow, SettingsSelect, SettingsSwitch } from '../settings/primitives.tsx';
import { siteHost } from '../settings/logic/sharing.ts';
import { ApprovalBox, waitForApproval, type SignIn } from '../settings/SharingSection.tsx';
import { Loading, whenText } from '../settings/shared.tsx';
import { usePage } from '../store.ts';
import { useNow } from '../time.ts';
import {
  accessKey,
  behindText,
  choiceLabel,
  collectionSiteCards,
  failureLines,
  leftOutReason,
  linkRoleChange,
  linkRoleOf,
  liveAccessChoices,
  liveRoleChoices,
  parseEmails,
  placesOf,
  sharesByEmail,
  shareCardState,
  sizeText,
  uploadBytes,
  type CollectionSiteCard,
  type ShareCardState,
} from './logic.ts';
import { AskDialog, copyText, errorText, useCollectionsApi } from './shared.tsx';

/** How often the card reads where a send stands while it runs, ms; slower while the daemon's events say it. */
const POLL_MS = 400;
const POLL_HEARD_MS = 3000;

/** Who can open a live collection: the general access choices and, past restricted, the role its link gives. */
function AccessPickers({ t, site, access, role, disabled, onAccess, onRole }: { t: Translate; site: SiteView; access: GeneralAccess; role: ShareRole; disabled?: boolean; onAccess(next: GeneralAccess): void; onRole(next: ShareRole): void }) {
  const accesses = liveAccessChoices(site);
  const roles = liveRoleChoices(site);
  const upgrade = site.caps.upgrade?.url && [...accesses, ...roles].some((choice) => choice.standing === 'upgrade') ? site.caps.upgrade.url : '';
  return (
    <>
      <SettingsRow label={t('col.share.access')} labelId={`oa-col-access-${site.id}`}>
        <SettingsSelect
          aria-labelledby={`oa-col-access-${site.id}`}
          data-testid="collection-share-access"
          value={access}
          disabled={disabled}
          options={accesses.map((choice) => ({ value: choice.value, label: choiceLabel(t, t(accessKey(choice.value, site)), choice.standing), disabled: choice.standing !== 'available' }))}
          onChange={(next) => onAccess(next as GeneralAccess)}
        />
      </SettingsRow>
      {access !== 'restricted' && roles.length > 1 && (
        <SettingsRow label={t('col.share.linkRole')} labelId={`oa-col-role-${site.id}`}>
          <SettingsSelect
            aria-labelledby={`oa-col-role-${site.id}`}
            data-testid="collection-share-role"
            value={role}
            disabled={disabled}
            options={roles.map((choice) => ({ value: choice.value, label: choiceLabel(t, t(`col.role.${choice.value}`), choice.standing), disabled: choice.standing !== 'available' }))}
            onChange={(next) => onRole(next as ShareRole)}
          />
        </SettingsRow>
      )}
      {upgrade && (
        <SettingsRow
          detail={
            <a className="oa-set-ext" href={upgrade} target="_blank" rel="noopener noreferrer" data-testid="collection-share-upgrade">
              {t('col.lock.upgrade')}
              <Icon d={ICON.external} size={12} />
            </a>
          }
        />
      )}
    </>
  );
}

/**
 * A live collection's sharing on its site, where the site lets this computer change it (`manage: 'here'`): general
 * access, the role of its link, and the people it is shared with by email where the site allows it. Elsewhere, where it
 * is changed.
 */
function LiveSharing({ t, site, view, busy, onChange }: { t: Translate; site: SiteView; view: CollectionShareView['live'] extends infer L ? (L extends Record<string, infer V> ? V | undefined : never) : never; busy: boolean; onChange(sharing: Omit<ShareRequest, 'id' | 'settings' | 'lan'>): void }) {
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState('');
  const cloud = view?.sharing?.cloud;
  if (!view || view.manage !== 'here' || !cloud) {
    return (
      <SettingsRow
        detail={
          <p className="oa-set-hint" data-testid="collection-share-manage" data-manage={view?.manage ?? 'site'}>
            {view?.manage === 'reconnect' ? t('col.share.manageReconnect', { site: site.name }) : t('col.share.manageSite', { site: site.name })}
          </p>
        }
      />
    );
  }
  const sharing = view.sharing as ShareView;
  const role = linkRoleOf(sharing);
  const email = sharesByEmail(site);
  const add = () => {
    const parsed = parseEmails(text);
    if (parsed.invalid.length) {
      setInvalid(t('col.share.peopleInvalid', { entries: parsed.invalid.join(', ') }));
      return;
    }
    if (!parsed.emails.length) return;
    setInvalid('');
    setText('');
    onChange({ members: Object.fromEntries(parsed.emails.map((address) => [`email:${address}`, 'viewer' as ShareRole])) });
  };
  const members = cloud.members.filter((member) => member.kind === 'email' || member.kind === 'user');
  return (
    <div data-testid="collection-share-live" data-access={cloud.access} data-role={role}>
      <AccessPickers t={t} site={site} access={cloud.access} role={role} disabled={busy} onAccess={(access) => onChange({ access })} onRole={(next) => onChange(linkRoleChange(site, next))} />
      {email && (
        <SettingsRow
          label={t('col.share.people')}
          detail={
            <div className="oa-col-people" data-testid="collection-share-people">
              {members.length === 0 ? (
                <p className="oa-set-hint">{t('col.share.peopleNone')}</p>
              ) : (
                <ul className="oa-col-reasons">
                  {members.map((member) => (
                    <li key={member.id} data-member={member.id}>
                      <span className="oa-col-reason-title">{member.label}</span>
                      {member.pending && <span className="oa-set-muted"> · {t('col.share.peoplePending')}</span>}{' '}
                      <button type="button" className="oa-col-link-btn" data-testid="collection-share-people-remove" disabled={busy} onClick={() => onChange({ members: { [member.id]: null } })}>
                        {t('col.share.peopleRemove')}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <form
                className="oa-col-people-add"
                onSubmit={(event) => {
                  event.preventDefault();
                  add();
                }}
              >
                <input
                  className="oa-set-input"
                  type="text"
                  inputMode="email"
                  data-testid="collection-share-people-field"
                  placeholder={t('col.share.peoplePlaceholder')}
                  aria-label={t('col.share.peoplePlaceholder')}
                  value={text}
                  disabled={busy}
                  onChange={(event) => {
                    setText(event.target.value);
                    setInvalid('');
                  }}
                />
                <SettingsButton type="submit" data-testid="collection-share-people-add" disabled={busy || !text.trim()}>
                  {t('col.share.peopleAdd')}
                </SettingsButton>
              </form>
              {invalid && (
                <SettingsNote tone="danger" data-testid="collection-share-people-error">
                  {invalid}
                </SettingsNote>
              )}
            </div>
          }
        />
      )}
    </div>
  );
}

/** What a card is doing now, started from this page. */
type Busy = 'share' | 'update' | 'settings' | 'stop';

/** The confirmation before sharing to a site: the facts, signing in, copies and automatic updates. */
function ShareDialog({ t, collection, site, onClose, onShare }: { t: Translate; collection: CollectionView; site: SiteView; onClose(): void; onShare(body: Record<string, unknown>): void }) {
  const api = useCollectionsApi();
  const lang = t('time.locale');
  const [facts, setFacts] = useState<CollectionShareFacts | null>(null);
  const [error, setError] = useState('');
  const [copies, setCopies] = useState(true);
  const [auto, setAuto] = useState(false);
  const [access, setAccess] = useState<GeneralAccess | null>(null);
  const [role, setRole] = useState<ShareRole>('viewer');
  const [signIn, setSignIn] = useState<SignIn | null>(null);
  const [signInError, setSignInError] = useState('');
  const alive = useRef(true);
  const flow = useRef<string | null>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const read = useCallback(async () => {
    setError('');
    try {
      const out = await api.call<CollectionShareFacts>('collections.share.facts', { query: { id: collection.id, site: site.id } });
      if (alive.current) setFacts(out);
    } catch (failure) {
      if (alive.current) setError(errorText(failure));
    }
  }, [api, collection.id, site.id]);
  useEffect(() => {
    alive.current = true;
    void read();
    return () => {
      alive.current = false;
      if (flow.current) void api.call('sites.add.cancel', { body: { site: flow.current } }).catch(() => undefined);
    };
  }, [read, api]);
  const ready = !!facts && facts.can_share && facts.signedIn && !signIn;
  useEffect(() => {
    if (ready) confirm.current?.focus();
  }, [ready]);
  const startSignIn = async () => {
    setSignInError('');
    try {
      const started = await api.call<SiteSignInStart>('sites.signin', { body: { site: site.id } });
      flow.current = started.site;
      setSignIn({ ...started });
      const out = await waitForApproval((route, body) => api.call(route, { body }), started.site, () => alive.current && flow.current === started.site);
      if (out === 'done' && alive.current) {
        flow.current = null;
        setSignIn(null);
        await read();
      }
    } catch (failure) {
      if (alive.current) {
        flow.current = null;
        setSignIn(null);
        setSignInError(errorText(failure));
      }
    }
  };
  const cancelSignIn = () => {
    const at = flow.current;
    flow.current = null;
    setSignIn(null);
    if (at) void api.call('sites.add.cancel', { body: { site: at } }).catch(() => undefined);
  };
  const title = t('col.share.ask', { title: collection.title, site: site.name });
  const titleOf = (id: string) => collection.items.find((item) => item.artifact === id)?.summary?.title ?? id;
  // What stays off the site and why, the hidden ones among them (the daemon lists them, code `hidden`).
  const leftOut = facts?.skipped ?? [];
  const live = facts?.sync === 'live';
  // A live share's general access: the link where the site offers it, else the first it offers.
  const accesses = liveAccessChoices(site).filter((choice) => choice.standing === 'available');
  const chosen = access ?? (accesses.some((choice) => choice.value === 'link') ? 'link' : (accesses[0]?.value ?? 'restricted'));
  const places = facts ? placesOf(facts) : null;
  const refusal = facts?.refusal;
  return (
    <Dialog label={title} onClose={onClose} wide testId="collection-share-dialog">
      <h2>{title}</h2>
      {!facts ? (
        error ? (
          <SettingsNote tone="danger">{t('col.share.failed', { error })}</SettingsNote>
        ) : (
          <p className="oa-col-status" role="status">
            <span className="oa-spinner" aria-hidden="true" />
            {t('col.share.reading')}
          </p>
        )
      ) : (
        <div className="oa-col-facts" data-testid="collection-share-facts" data-can-share={String(facts.can_share)}>
          {!facts.signedIn && (
            <div className="oa-col-signin" data-testid="collection-share-signin">
              <p>{t('col.share.signIn', { site: site.name })}</p>
              {signIn ? (
                <ApprovalBox signIn={signIn} host={siteHost(site)} t={t} onCancel={cancelSignIn} />
              ) : (
                <div>
                  <SettingsButton variant="primary" data-testid="collection-share-signin-start" onClick={() => void startSignIn()}>
                    {t('sharingSignIn')}
                  </SettingsButton>
                </div>
              )}
              {signInError && <SettingsNote tone="danger">{t('sharingCouldNotSignIn', { error: signInError })}</SettingsNote>}
            </div>
          )}
          {live ? (
            <>
              {(facts.publishes ?? []).length > 0 && (
                <div data-testid="collection-share-publishes">
                  <p>{t('col.share.publishes', { site: site.name })}</p>
                  <ul className="oa-col-reasons">
                    {(facts.publishes ?? []).map((id) => (
                      <li key={id} data-artifact={id}>
                        {titleOf(id)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {facts.reused.length > 0 && (
                <div data-testid="collection-share-reused">
                  <p>{t('col.share.liveReused', { site: site.name })}</p>
                  <ul className="oa-col-reasons">
                    {facts.reused.map((id) => (
                      <li key={id} data-artifact={id}>
                        {titleOf(id)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
          <p data-testid="collection-share-uploads">
            {facts.uploads.length === 0
              ? t('col.share.uploadsNone', { site: site.name })
              : facts.uploads.length === 1
                ? t('col.share.uploadsOne', { size: sizeText(uploadBytes(facts), lang) })
                : t('col.share.uploads', { count: String(facts.uploads.length), size: sizeText(uploadBytes(facts), lang) })}
            {facts.reused.length > 0 && ` ${facts.reused.length === 1 ? t('col.share.reusedOne', { site: site.name }) : t('col.share.reused', { count: String(facts.reused.length), site: site.name })}`}
          </p>
          )}
          {leftOut.length > 0 && (
            <div data-testid="collection-share-skipped">
              <p>{t('col.share.skipped')}</p>
              <ul className="oa-col-reasons">
                {leftOut.map((skip) => (
                  <li key={skip.artifact} data-artifact={skip.artifact} data-code={skip.code}>
                    <span className="oa-col-reason-title">{titleOf(skip.artifact)}</span> — {leftOutReason(t, skip.code, skip.message)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {live ? (
            <div className="oa-set-card oa-col-options" data-testid="collection-share-live-options">
              <AccessPickers t={t} site={site} access={chosen} role={role} onAccess={setAccess} onRole={setRole} />
            </div>
          ) : (
          <>
          <p data-testid="collection-share-link">{t('col.share.link')}</p>
          <div className="oa-set-card oa-col-options">
            {site.caps.snapshot?.copy !== false && (
              <SettingsRow label={t('col.share.copies')} labelId="oa-col-share-copies" hint={t('col.share.copiesHint')}>
                <SettingsSwitch checked={copies} aria-labelledby="oa-col-share-copies" data-testid="collection-share-copies" onChange={setCopies} />
              </SettingsRow>
            )}
            <SettingsRow label={t('col.share.auto')} labelId="oa-col-share-auto" hint={t('col.share.autoHint')}>
              <SettingsSwitch checked={auto} aria-labelledby="oa-col-share-auto" data-testid="collection-share-auto" onChange={setAuto} />
            </SettingsRow>
          </div>
          </>
          )}
          {!live && places && facts.signedIn && (
            <p data-testid="collection-share-places" {...(!places.fits ? { 'data-kind': 'error' } : {})}>
              {!places.fits
                ? t('col.share.placesOver', { needed: String(places.needed), left: String(places.left ?? 0) })
                : places.left === null
                  ? t('col.share.placesUnknown', { needed: String(places.needed), site: site.name })
                  : t('col.share.places', { needed: String(places.needed), site: site.name, after: String(places.after ?? 0) })}
            </p>
          )}
          {refusal && !(refusal.code === 'quota_exceeded' && places && !places.fits) && (
            <SettingsNote tone="danger" data-testid="collection-share-refusal" data-code={refusal.code}>
              {refusal.message}
            </SettingsNote>
          )}
          {(facts.terms_url || facts.privacy_url) && (
            <p className="oa-set-links">
              {facts.terms_url && (
                <a className="oa-set-ext" href={facts.terms_url} target="_blank" rel="noopener noreferrer" data-testid="collection-share-terms">
                  {t('sharingTerms')}
                  <Icon d={ICON.external} size={12} />
                </a>
              )}
              {facts.privacy_url && (
                <a className="oa-set-ext" href={facts.privacy_url} target="_blank" rel="noopener noreferrer">
                  {t('sharingPrivacy')}
                  <Icon d={ICON.external} size={12} />
                </a>
              )}
            </p>
          )}
        </div>
      )}
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" onClick={onClose}>
          {t('dialog.cancel')}
        </button>
        <button ref={confirm} type="button" className="oa-btn" data-primary="true" data-testid="collection-share-confirm" disabled={!ready} onClick={() => onShare(live ? { sync: 'live', access: chosen, ...(chosen !== 'restricted' ? { role } : {}) } : { sync: 'snapshot', allow_copy: copies, auto })}>
          {t('col.share.confirm')}
        </button>
      </div>
    </Dialog>
  );
}

/** A send under way: a bar and where it is. */
function Progress({ t, state }: { t: Translate; state: Extract<ShareCardState, { kind: 'working' }> }) {
  const { progress } = state;
  const total = Math.max(progress.artifacts_total, 1);
  const done = progress.phase === 'listing' ? total : progress.artifacts_done;
  return (
    <div className="oa-col-progress" role="status" data-testid="collection-share-progress" data-phase={progress.phase}>
      <span className="oa-col-bar" aria-hidden="true">
        <span style={{ width: `${Math.round((done / total) * 100)}%` }} />
      </span>
      <span className="oa-set-hint">
        {progress.phase === 'listing' ? t('col.share.listing') : t('col.share.uploading', { done: String(Math.min(progress.artifacts_done + 1, progress.artifacts_total)), total: String(progress.artifacts_total) })}
      </span>
    </div>
  );
}

/** One site's card. */
function SiteCard({
  t,
  card,
  answer,
  busy,
  error,
  onShare,
  onUpdate,
  onSettings,
  onStop,
}: {
  t: Translate;
  card: CollectionSiteCard;
  answer: CollectionShareView;
  busy: Busy | null;
  error: string;
  onShare(): void;
  onUpdate(): void;
  onSettings(change: { auto?: boolean; allow_copy?: boolean; sharing?: Omit<ShareRequest, 'id' | 'settings' | 'lan'> }): void;
  onStop(): void;
}) {
  const api = useCollectionsApi();
  const lang = t('time.locale');
  const now = useNow();
  const { site } = card;
  const [offered, setOffered] = useState<'yes' | 'no' | 'asking'>(card.ask ? 'asking' : 'yes');
  const [copied, setCopied] = useState(false);
  // A site that offers collections only for live artifacts: the daemon says whether it shares collections there yet.
  useEffect(() => {
    if (!card.ask) {
      setOffered('yes');
      return;
    }
    let alive = true;
    setOffered('asking');
    api.call<CollectionShareFacts>('collections.share.facts', { query: { id: answer.collection.id, site: site.id } }).then(
      (facts) => alive && setOffered(facts.refusal?.code === 'collections_unsupported' ? 'no' : 'yes'),
      (failure: unknown) => alive && setOffered(errorCode(failure) === 'collections_unsupported' ? 'no' : 'yes'),
    );
    return () => {
      alive = false;
    };
  }, [api, card.ask, answer.collection.id, site.id]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const state = shareCardState(answer, site.id);
  const host = siteHost(site);
  const labelId = `oa-col-site-${site.id}`;
  const head = (
    <>
      <span>{site.name}</span>
      {host && <span className="oa-set-muted">{host}</span>}
    </>
  );
  const errorNote = error ? (
    <SettingsNote tone="danger" data-testid="collection-share-error">
      {error}
    </SettingsNote>
  ) : null;
  if (offered !== 'yes' && state.kind === 'off') {
    return (
      <SettingsRow className="oa-col-site" data-site={site.id} data-state={offered === 'no' ? 'unsupported' : 'asking'} labelId={labelId} label={head} hint={offered === 'no' ? t('col.share.notOffered') : t('col.share.checking')} />
    );
  }
  if (state.kind === 'off' || state.kind === 'ended') {
    const ended = state.kind === 'ended' ? state.ended : null;
    return (
      <SettingsRow
        className="oa-col-site"
        data-site={site.id}
        data-state={state.kind}
        labelId={labelId}
        label={head}
        hint={ended ? undefined : t('col.notShared')}
        detail={
          <>
            {ended && (
              <SettingsNote tone="warning" data-testid="collection-share-ended" data-status={ended.status}>
                {ended.status === 'removed' ? (ended.reason ? t('col.share.removed', { reason: ended.reason }) : t('col.share.removedNoReason')) : ended.status === 'revoked' ? t('col.share.revoked') : t('col.share.gone')}
              </SettingsNote>
            )}
            {errorNote}
          </>
        }
      >
        <SettingsButton variant="primary" data-testid="collection-share-start" disabled={busy !== null} onClick={onShare}>
          {busy === 'share' && <span className="oa-spinner" aria-hidden="true" />}
          {busy === 'share' ? t('col.share.sharing') : ended ? t('col.share.again') : t('col.share.button')}
        </SettingsButton>
      </SettingsRow>
    );
  }
  if (state.kind === 'working') {
    return <SettingsRow className="oa-col-site" data-site={site.id} data-state="working" labelId={labelId} label={head} detail={<Progress t={t} state={state} />} />;
  }
  const { share } = state;
  const failed = state.failed;
  const live = share.sync === 'live';
  const titleOf = (id: string) => answer.collection.items.find((item) => item.artifact === id)?.summary?.title ?? id;
  const failures = failureLines(t, failed, titleOf);
  const behindWhat = behindText(t, state.behindBy);
  return (
    <div className="oa-col-site-on" data-site={site.id} data-state="on" data-sync={live ? 'live' : 'snapshot'} data-behind={String(state.behind)}>
      <SettingsRow
        className="oa-col-site"
        labelId={labelId}
        label={head}
        hint={
          <span data-testid="collection-share-summary">
            {[live && t('col.share.live'), whenText(share.updated_at, lang, t, now) && t('col.share.updated', { time: whenText(share.updated_at, lang, t, now) }), t('col.share.count', { on: String(state.on), total: String(state.total) })].filter(Boolean).join(' · ')}
          </span>
        }
        detail={
          <div className="oa-col-link">
            <a href={share.url} target="_blank" rel="noopener noreferrer" className="oa-col-url" data-testid="collection-share-url" title={share.url}>
              {share.url}
            </a>
          </div>
        }
      >
        <SettingsButton
          data-testid="collection-share-copy"
          onClick={() => {
            void copyText(share.url).then(() => setCopied(true), () => {});
          }}
        >
          <Icon d={ICON.link} size={14} />
          {copied ? t('col.share.copied') : t('col.share.copy')}
        </SettingsButton>
        <a className="oa-set-btn" href={share.url} target="_blank" rel="noopener noreferrer" data-testid="collection-share-open">
          <Icon d={ICON.external} size={12} />
          {t('col.share.open')}
        </a>
      </SettingsRow>
      <SettingsRow
        hint={state.behind ? [t('col.share.behind'), behindWhat].filter(Boolean).join(' ') : t('col.share.upToDate')}
        data-testid="collection-share-update-row"
        detail={
          <>
            {state.waiting > 0 && <span className="oa-set-hint">{state.waiting === 1 ? t('col.share.waitingOne') : t('col.share.waiting', { count: String(state.waiting) })}</span>}
            {failed &&
              (failures.length > 1 || failures[0]?.artifact ? (
                <div data-testid="collection-share-failed">
                  <SettingsNote tone="danger">{t('col.share.failures')}</SettingsNote>
                  <ul className="oa-col-reasons">
                    {failures.map((line, i) => (
                      <li key={line.artifact || i} data-artifact={line.artifact}>
                        {line.text}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <SettingsNote tone="danger" data-testid="collection-share-failed">
                  {t('col.share.failedSome', { error: failed.error ?? '' })}
                </SettingsNote>
              ))}
            {errorNote}
          </>
        }
      >
        <SettingsButton variant={state.behind ? 'primary' : 'default'} data-testid="collection-share-update" disabled={busy !== null || !state.behind} onClick={onUpdate}>
          {busy === 'update' && <span className="oa-spinner" aria-hidden="true" />}
          {busy === 'update' ? t('col.share.updating') : t('col.share.update')}
        </SettingsButton>
      </SettingsRow>
      {live && <LiveSharing t={t} site={site} view={answer.live?.[site.id]} busy={busy !== null} onChange={(sharing) => onSettings({ sharing })} />}
      {!live && (
        <SettingsRow label={t('col.share.auto')} labelId={`${labelId}-auto`} hint={t('col.share.autoHint')}>
          <SettingsSwitch checked={share.auto} disabled={busy !== null} aria-labelledby={`${labelId}-auto`} data-testid="collection-share-auto-switch" onChange={(on) => onSettings({ auto: on })} />
        </SettingsRow>
      )}
      {!live && site.caps.snapshot?.copy !== false && (
        <SettingsRow label={t('col.share.copies')} labelId={`${labelId}-copies`} hint={t('col.share.copiesHint')}>
          <SettingsSwitch checked={share.allow_copy} disabled={busy !== null} aria-labelledby={`${labelId}-copies`} data-testid="collection-share-copies-switch" onChange={(on) => onSettings({ allow_copy: on })} />
        </SettingsRow>
      )}
      {state.leftOut.length > 0 && (
        <SettingsRow
          detail={
            <details className="oa-col-leftout" data-testid="collection-share-leftout">
              <summary>
                {t('col.share.leftOut')} ({state.leftOut.length})
              </summary>
              <ul className="oa-col-reasons">
                {state.leftOut.map((item) => (
                  <li key={item.artifact} data-artifact={item.artifact}>
                    <span className="oa-col-reason-title">{item.title}</span> — {leftOutReason(t, item.code, item.message)}
                  </li>
                ))}
              </ul>
            </details>
          }
        />
      )}
      <SettingsRow>
        <SettingsButton variant="danger" data-testid="collection-share-stop" disabled={busy !== null} onClick={onStop}>
          {busy === 'stop' && <span className="oa-spinner" aria-hidden="true" />}
          {t('col.share.stop')}
        </SettingsButton>
      </SettingsRow>
    </div>
  );
}

/** The sharing cards of a collection. `answer` is the page's view of it; a send's answers come back through `onAnswer`. */
export function CollectionSharing({ t, answer, onAnswer, refresh }: { t: Translate; answer: CollectionShareView; onAnswer(view: CollectionShareView): void; refresh(): void }) {
  const api = useCollectionsApi();
  const changes = usePage((s) => s.changes);
  const ask = usePage((s) => s.askCollections);
  const openSettings = usePage((s) => s.openSettings);
  const [sites, setSites] = useState<SitesView | null>(null);
  const [sitesError, setSitesError] = useState('');
  const [busy, setBusy] = useState<Record<string, Busy>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [dialog, setDialog] = useState<{ kind: 'share' | 'stop'; site: SiteView } | null>(null);
  const mounted = useRef(true);
  const id = answer.collection.id;
  // When the daemon last said how a send of this collection stands (its events): the reading meanwhile slows down.
  const heard = useRef(0);
  const collectionEvent = usePage((s) => s.collectionEvent);
  useEffect(() => {
    if (collectionEvent?.event.type === 'collections/progress' && collectionEvent.event.id === id) heard.current = Date.now();
  }, [collectionEvent, id]);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  // What each site offers is the daemon's last reading of it: read again when the library changes, and each site read
  // afresh once (a site's collections show only once its discovery document has been read).
  const [readFresh, setReadFresh] = useState(false);
  const latest = useRef(0);
  const loadSites = useCallback(
    async (fresh: boolean) => {
      const run = ++latest.current;
      try {
        const out = await api.call<SitesView>('sites', fresh ? { query: { fresh: '1' } } : undefined);
        if (run !== latest.current || !mounted.current) return;
        setSites(out);
        setSitesError('');
      } catch (failure) {
        if (run === latest.current && mounted.current) setSitesError(errorText(failure));
      } finally {
        if (fresh && mounted.current) setReadFresh(true);
      }
    },
    [api],
  );
  useEffect(() => {
    void loadSites(false);
  }, [loadSites, changes]);
  useEffect(() => {
    void loadSites(true);
  }, [loadSites]);

  /** Runs one sharing route for a site: the card says it is busy, its answer replaces the page's view, a failure stays on the card. */
  const run = async (site: string, what: Busy, route: 'collections.share' | 'collections.share.settings' | 'collections.share.stop', body: Record<string, unknown>) => {
    setBusy((now) => ({ ...now, [site]: what }));
    setErrors(({ [site]: _gone, ...rest }) => rest);
    // A send runs until every upload is done: where it stands is read meanwhile.
    let polling: ReturnType<typeof setInterval> | undefined;
    if (route === 'collections.share') {
      let last = 0;
      polling = setInterval(() => {
        if (Date.now() - heard.current < POLL_HEARD_MS && Date.now() - last < POLL_HEARD_MS) return;
        last = Date.now();
        api.call<CollectionShareView>('collections.share.status', { query: { id } }).then(
          (out) => mounted.current && onAnswer(out),
          () => undefined,
        );
      }, POLL_MS);
    }
    try {
      const out = await api.call<CollectionShareView>(route, { body: { id, site, ...body } });
      clearInterval(polling);
      if (mounted.current) onAnswer(out);
    } catch (failure) {
      clearInterval(polling);
      if (mounted.current) {
        const words = route === 'collections.share' ? t('col.share.failed', { error: errorText(failure) }) : t('col.share.changeFailed', { error: errorText(failure) });
        setErrors((now) => ({ ...now, [site]: words }));
        refresh();
      }
    } finally {
      clearInterval(polling);
      if (mounted.current) setBusy(({ [site]: _done, ...rest }) => rest);
      ask();
    }
  };

  if (!sites) {
    return (
      <SettingsGroup title={t('col.share.title')} data-testid="collection-sharing" data-state="loading">
        <SettingsRow detail={sitesError ? <SettingsNote tone="danger">{t('sharingCouldNotLoad', { error: sitesError })}</SettingsNote> : <Loading t={t} />} />
      </SettingsGroup>
    );
  }
  const cards = collectionSiteCards(sites, answer.collection);
  return (
    <SettingsGroup title={t('col.share.title')} data-testid="collection-sharing" data-state={cards.length === 0 && !readFresh ? 'loading' : 'ready'}>
      {cards.length === 0 && !readFresh ? (
        <SettingsRow detail={<Loading t={t} />} />
      ) : cards.length === 0 ? (
        <SettingsRow
          detail={
            <p className="oa-set-hint" data-testid="collection-share-none">
              {t('col.share.none')}{' '}
              <button type="button" className="oa-col-link-btn" onClick={() => openSettings('sharing')}>
                {t('col.share.settings')}
              </button>
            </p>
          }
        />
      ) : (
        cards.map((card) => (
          <SiteCard
            key={card.site.id}
            t={t}
            card={card}
            answer={answer}
            busy={busy[card.site.id] ?? null}
            error={errors[card.site.id] ?? ''}
            onShare={() => setDialog({ kind: 'share', site: card.site })}
            onUpdate={() => void run(card.site.id, 'update', 'collections.share', { update: true })}
            onSettings={(change) => void run(card.site.id, 'settings', 'collections.share.settings', change)}
            onStop={() => setDialog({ kind: 'stop', site: card.site })}
          />
        ))
      )}
      {dialog?.kind === 'share' && (
        <ShareDialog
          t={t}
          collection={answer.collection}
          site={dialog.site}
          onClose={() => setDialog(null)}
          onShare={(body) => {
            const site = dialog.site.id;
            setDialog(null);
            void run(site, 'share', 'collections.share', body);
          }}
        />
      )}
      {dialog?.kind === 'stop' && (
        <AskDialog
          t={t}
          title={t('col.share.stopTitle', { title: answer.collection.title, site: dialog.site.name })}
          confirm={t('col.share.stopConfirm')}
          danger
          testId="collection-stop-dialog"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            const site = dialog.site.id;
            setDialog(null);
            void run(site, 'stop', 'collections.share.stop', {});
          }}
        >
          <p>{answer.collection.shares[dialog.site.id]?.sync === 'live' ? t('col.share.liveStopBody', { site: dialog.site.name }) : t('col.share.stopBody')}</p>
        </AskDialog>
      )}
    </SettingsGroup>
  );
}
