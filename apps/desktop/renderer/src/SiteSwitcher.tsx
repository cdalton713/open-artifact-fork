import type { SiteSignInStart, SitesView } from '@openartifactsai/protocol';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { errorInfo } from '../../src/errors.ts';
import type { DialogProps, WordsProps } from './types.ts';
// The site switcher in the library's heading: its button names the default site (where a share goes when no site is
// chosen; "Only on this computer" when there is none), and its panel lists every site that is on, in the daemon's order,
// from `GET sites` (the same answer as Settings → Sharing), read every few seconds. A click on a row makes that site the
// default, signing this computer in to it first when it is not; this network's row clears the default. Each site's
// Open shows it (a tab of its live address, else its page in the system browser: the main process looks the site up by
// its id). "Add a site…" opens the add dialog of Settings → Sharing, "Manage sites…" Settings → Sharing itself. There
// is no "current site": the library is always this computer's. Every change is one of the daemon's `sites.*` routes,
// through the main process.
import { ApprovalBox, SiteIcon, waitForApproval, type SettingsApi, type SignIn } from '@openartifactsai/library-page';
import { accountLines, signInHost } from '@openartifactsai/library-page/settings';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CloseIcon } from './icons.tsx';
import { buttonWords, switcherButton, switcherRows, type SwitcherRow } from './site-switcher.ts';

/** The ones that read the sites, told when the page changed them. */
const readers = new Set<() => void>();

/** The page changed the sites (added, removed, signed in or out, the default): read them again here and in the main process. */
export function sitesChanged(): void {
  for (const read of readers) read();
  window.desktop.sites.changed();
}

/** Opens a site by its id (`window.desktop.sites.open`); a refusal throws its words. */
export async function openSite(id: string): Promise<void> {
  const out = await window.desktop.sites.open(id);
  if (!out.ok) throw new Error(out.error);
}

/** How often the sites are read again while the window is on screen, ms: a change on the command line or in another app shows. */
const READ_EVERY_MS = 5000;

/**
 * The daemon's sites (`GET sites`, which answers from what the daemon keeps: no site is asked), read now, after each
 * change ({@link sitesChanged}), when the window comes to the front, and every few seconds while it is on screen.
 */
export function useSites(api: SettingsApi) {
  const [view, setView] = useState<SitesView | null>(null);
  const [error, setError] = useState('');
  const latest = useRef(0);
  const read = useCallback(async () => {
    const run = ++latest.current;
    try {
      const next = await api.call<SitesView>('sites');
      if (run !== latest.current) return;
      setView(next);
      setError('');
    } catch (failure) {
      if (run === latest.current) setError(errorInfo(failure).message);
    }
  }, [api]);
  useEffect(() => {
    const again = () => void read();
    void read();
    readers.add(again);
    window.addEventListener('focus', again);
    const timer = setInterval(() => document.visibilityState === 'visible' && again(), READ_EVERY_MS);
    return () => {
      readers.delete(again);
      window.removeEventListener('focus', again);
      clearInterval(timer);
    };
  }, [read]);
  return { view, error, read };
}

/** A site's picture: its own icon, the official site's mark, or its first letter. */
function SiteMark({ row }: { row: SwitcherRow }) {
  if (row.local) {
    return (
      <span className="server-swatch" aria-hidden="true">
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2" y="3" width="12" height="8" rx="1.5" />
          <path d="M6 13.5h4M8 11v2.5" />
        </svg>
      </span>
    );
  }
  return (
    <SiteIcon
      site={row.site}
      size={16}
      className="site-icon"
      fallback={
        <span className="server-swatch" aria-hidden="true">
          {(row.site.name || row.site.id).slice(0, 1).toUpperCase()}
        </span>
      }
    />
  );
}

/** The button in the home page's heading: the default site; it opens the panel. */
export function SiteButton({ t, view, onOpen }: WordsProps & { view: SitesView | null; onOpen(): void }) {
  const button = switcherButton(view);
  const words = buttonWords(button, t);
  return (
    <span className="server-tools">
      <button
        type="button"
        className="server-button"
        data-testid="server-button"
        data-place={button?.site ? 'site' : 'local'}
        data-site={button?.site?.id ?? ''}
        data-dot={button?.dot ?? ''}
        aria-haspopup="dialog"
        aria-label={words.label}
        title={words.label}
        onClick={onOpen}
      >
        {button?.site && <SiteIcon site={button.site} size={14} className="site-icon" />}
        <span className="ellipsis">{words.text}</span>
        {button?.dot && <span className="server-dot" data-reachable="false" data-testid="server-button-dot" aria-hidden="true" />}
        <span className="server-caret" aria-hidden="true">
          ▾
        </span>
      </button>
    </span>
  );
}

/**
 * The panel: the sites that are on, the default checked. `onChanged()` after each change it made; `onAdd()` opens the
 * add dialog; `onManage()` Settings → Sharing.
 */
export function SitePanel({
  t,
  api,
  view,
  readError,
  onClose,
  onAdd,
  onManage,
  onChanged,
}: DialogProps & { api: SettingsApi; view: SitesView | null; readError: string; onAdd(): void; onManage(): void; onChanged(): void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [signIn, setSignIn] = useState<SignIn | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  /** The site whose sign-in this panel waits on. */
  const flow = useRef<string | null>(null);
  const cancel = useCallback(() => {
    const site = flow.current;
    flow.current = null;
    if (site) void api.call('sites.add.cancel', { body: { site } }).catch(() => undefined);
  }, [api]);
  useEffect(() => {
    panel.current?.focus();
    return () => {
      mounted.current = false;
      cancel();
    };
  }, [cancel]);

  const pick = async (row: SwitcherRow) => {
    if (!row.pick || busy) return;
    setError('');
    setBusy(row.site.id);
    try {
      if (row.pick === 'signin') {
        const started = await api.call<SiteSignInStart>('sites.signin', { body: { site: row.site.id } });
        flow.current = started.site;
        setSignIn({ ...started });
        const out = await waitForApproval((route, body) => api.call(route, { body }), started.site, () => mounted.current && flow.current === started.site);
        if (out !== 'done') return;
        flow.current = null;
        setSignIn(null);
        onChanged();
      }
      await api.call('sites.default', { body: { site: row.pick === 'none' ? null : row.site.id } });
      onChanged();
    } catch (failure) {
      if (mounted.current) {
        flow.current = null;
        setSignIn(null);
        setError(t(row.pick === 'signin' ? 'sharingCouldNotSignIn' : 'sites.failed', { error: errorInfo(failure).message }));
      }
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const open = async (row: SwitcherRow) => {
    setError('');
    try {
      await openSite(row.site.id);
      onClose();
    } catch (failure) {
      setError(t('sites.openFailed', { error: errorInfo(failure).message }));
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  const rows = view ? switcherRows(view) : [];
  return (
    <div className="scrim" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        className="service-panel server-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sites-title"
        data-testid="server-panel"
        tabIndex={-1}
        ref={panel}
        onKeyDown={onKeyDown}
      >
        <div className="service-head">
          <h2 id="sites-title">{t('sites.listTitle')}</h2>
          <button type="button" className="icon-button" aria-label={t('sites.close')} title={t('sites.close')} onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <p className="service-note">{t('sites.lead')}</p>
        {readError && <p className="service-note" data-testid="sites-unreadable">{t('sites.unreadable', { error: readError })}</p>}

        <section className="service-section first" role="radiogroup" aria-labelledby="sites-title" data-testid="server-list">
          {rows.map((row) => {
            const site = row.site;
            const account = row.local ? t('sharingLocalOffers') : accountLines(site, t).join(' · ');
            const state = row.dot && row.dot !== 'signed_out' ? t(`sites.state.${row.dot}`) : '';
            const signingIn = signIn?.site === site.id ? signIn : null;
            return (
              <div
                className="server-row site-row"
                key={site.id}
                data-testid="server-row"
                data-site={site.id}
                data-default={String(row.checked)}
                data-state={site.state}
                data-pick={row.pick ?? ''}
              >
                <div className="site-row-main">
                  <button
                    type="button"
                    className="site-pick"
                    role="radio"
                    aria-checked={row.checked}
                    data-testid="site-pick"
                    disabled={!row.checked && (!row.pick || busy !== null)}
                    title={row.pick === 'signin' ? t('sites.signInFirst') : undefined}
                    onClick={() => void pick(row)}
                  >
                    <SiteMark row={row} />
                    <span className="row-text">
                      <span className="site-name">
                        <span className="ellipsis">{row.local ? t('sites.onlyHere') : site.name}</span>
                        {row.offers && (
                          <span className="site-badge" data-offers={row.offers}>
                            {t(`sites.offers.${row.offers}`)}
                          </span>
                        )}
                      </span>
                      {row.host && (
                        <span className="row-hint ellipsis mono" title={row.host}>
                          {row.host}
                        </span>
                      )}
                      <span className="row-hint">
                        {row.dot && <span className="server-dot inline" data-reachable="false" aria-hidden="true" />} {[account, state].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className="site-check" aria-hidden="true">
                      {busy === site.id && !signingIn ? (
                        <span className="server-spinner" />
                      ) : row.checked ? (
                        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                        </svg>
                      ) : null}
                    </span>
                  </button>
                  {row.open && (
                    <button type="button" className="button-small" data-testid="site-open" aria-label={t('sites.openTitle', { name: site.name })} onClick={() => void open(row)}>
                      {t('sites.open')}
                    </button>
                  )}
                </div>
                {signingIn && (
                  <ApprovalBox
                    signIn={signingIn}
                    host={signInHost(site, signingIn.sync) || row.host}
                    t={t}
                    onCancel={() => {
                      cancel();
                      setSignIn(null);
                    }}
                  />
                )}
              </div>
            );
          })}
          {!view && !readError && <span className="row-hint">{t('loading')}</span>}
        </section>

        {error && (
          <p className="row-error" role="alert" data-testid="server-error">
            {error}
          </p>
        )}

        <section className="service-section site-footer">
          <button
            type="button"
            className="link-button"
            data-testid="site-add-open"
            onClick={() => {
              onClose();
              onAdd();
            }}
          >
            {t('sites.add')}
          </button>
          <button
            type="button"
            className="link-button"
            data-testid="server-manage"
            onClick={() => {
              onClose();
              onManage();
            }}
          >
            {t('sites.manage')}
          </button>
        </section>
      </div>
    </div>
  );
}
