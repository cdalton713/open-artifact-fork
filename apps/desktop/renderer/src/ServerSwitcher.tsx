import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { ServerArguments, ServerResults } from '../../src/contracts.ts';
import { errorInfo } from '../../src/errors.ts';
import type { ServersView } from '../../src/servers.ts';
import type { DialogProps, WordsProps } from './types.ts';
import type { Translate } from './words.ts';
// The servers switcher: the Open Artifacts sites this computer is connected to through Link, as the daemon keeps them
// (shared with the command line's `remote` and the agent apps' plugins). The title-bar button says where new artifacts
// go (「本机」 while automatic publishing is off, else the default server); the panel lists the servers (address,
// account, reachable) and opens a server's home page in a tab. Managing the sites (adding, removing, signing in, the
// default, automatic sharing) is Settings → Sharing, which "Manage sites…" opens. Every change is a daemon call in
// the main process; this page gets display data only.
import { useEffect, useRef, useState } from 'react';
import { CloseIcon } from './icons.tsx';
import { unwrap } from './service.ts';

const bridge = () => window.desktop;
export const serversDo = <K extends keyof ServerResults>(act: K, arg?: ServerArguments[K]) => unwrap(bridge().servers.do(act, arg));

/** The servers view, kept current (the main process reads the daemon's list every few seconds while connected). */
export function useServers() {
  const [view, setView] = useState<ServersView | null>(null);
  useEffect(() => {
    let live = true;
    const stop = bridge().servers.onChange((next) => live && setView(next));
    void bridge()
      .servers.get(false)
      .then((next) => live && setView((was) => was ?? next));
    return () => {
      live = false;
      stop();
    };
  }, []);
  return view;
}

/** The default server's entry, or null. */
export const defaultOf = (view: ServersView | null) => view?.remotes?.find((remote) => remote.isDefault) ?? null;

/** Where new artifacts go, in words: 「本机」 while automatic publishing is off, else the default server's name. */
export function placeWord(t: Translate, view: ServersView | null) {
  const target = defaultOf(view);
  return view?.publish === 'auto' && target ? target.name : t('servers.local');
}

/** The button in the home page's heading: where new artifacts go; it opens the panel. */
export function ServerButton({ t, view, onOpen }: WordsProps & { view: ServersView | null; onOpen(): void }) {
  const target = defaultOf(view);
  const auto = view?.publish === 'auto' && !!target;
  const word = placeWord(t, view);
  return (
    <span className="server-tools">
      <button
        type="button"
        className="server-button"
        data-testid="server-button"
        data-place={auto ? 'server' : 'local'}
        aria-haspopup="dialog"
        title={t('servers.button', { place: word })}
        onClick={onOpen}
      >
        <span className="server-dot" data-reachable={auto ? String(target.reachable) : 'local'} aria-hidden="true" />
        <span className="ellipsis">{word}</span>
        <span className="server-caret" aria-hidden="true">
          ▾
        </span>
      </button>
    </span>
  );
}

/**
 * The panel: the servers, each with its home page to open in a tab, and "Manage sites…", which opens Settings →
 * Sharing (adding, removing, signing in, the default and automatic sharing are there). `onManage()` opens it.
 */
export function ServerPanel({ t, view, onClose, onManage }: DialogProps & { view: ServersView | null; onManage(): void }) {
  const [error, setError] = useState('');
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void bridge().servers.get(true);
    panel.current?.focus();
  }, []);

  const openHome = async (name: string) => {
    setError('');
    try {
      await serversDo('home', { name });
      onClose();
    } catch (failure) {
      setError(errorInfo(failure).message);
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  const remotes = view?.remotes ?? [];
  const connected = view?.connected !== false;

  return (
    <div className="scrim" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        className="service-panel server-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="servers-title"
        data-testid="server-panel"
        tabIndex={-1}
        ref={panel}
        onKeyDown={onKeyDown}
      >
        <div className="service-head">
          <h2 id="servers-title">{t('servers.title')}</h2>
          <button type="button" className="icon-button" aria-label={t('servers.close')} title={t('servers.close')} onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        {!connected && <p className="service-note">{t('servers.offline')}</p>}

        <section className="service-section first" aria-label={t('servers.listTitle')} data-testid="server-list">
          {remotes.map((remote) => (
            <div
              className="server-row"
              key={remote.name}
              data-testid="server-row"
              data-name={remote.name}
              data-default={String(remote.isDefault)}
              data-reachable={String(remote.reachable)}
            >
              <span className="server-dot" data-reachable={String(remote.reachable)} aria-hidden="true" />
              <span className="row-text">
                <span>
                  {remote.name}
                  {remote.isDefault && <span className="row-hint"> · {t('servers.default')}</span>}
                </span>
                <span className="row-hint ellipsis mono" title={remote.host}>
                  {remote.host}
                </span>
                <span className="row-hint">
                  {remote.reachable ? t('servers.reachable') : t('servers.unreachable')} ·{' '}
                  {remote.signedIn ? t('servers.account', { user: remote.user || t('servers.someone') }) : t('servers.signedOut')}
                  {remote.insecure ? ` · ${t('servers.insecure')}` : ''}
                </span>
              </span>
              <span className="server-actions">
                <button type="button" className="button-small" data-testid="server-home" onClick={() => void openHome(remote.name)}>
                  {t('servers.home')}
                </button>
              </span>
            </div>
          ))}
          {remotes.length === 0 && <span className="row-hint">{t('servers.none')}</span>}
        </section>

        {error && (
          <p className="row-error" role="alert" data-testid="server-error">
            {error}
          </p>
        )}

        <section className="service-section">
          <button
            type="button"
            className="link-button"
            data-testid="server-manage"
            onClick={() => {
              onClose();
              onManage();
            }}
          >
            {t('servers.manage')}
          </button>
        </section>
      </div>
    </div>
  );
}
