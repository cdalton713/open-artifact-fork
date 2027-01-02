/**
 * Under the person's own types: a group for each site this computer is connected to, with the types it lists and what
 * each offers by how it stands here (`types.sites`): Install (the Install dialog reading its page), Update, Install
 * under another id, or a quiet label. Read when the section opens; the person's own types never wait for it. A site
 * that could not be read says why, with Retry.
 *
 * Everything the publisher wrote is drawn as text. The only link is the type's page on the site, which the daemon made
 * from the remote's address (checked again when read).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon, ICON } from '../look.tsx';
import { siteTypeOffer, typesSitesOf, type InstallingRequest, type TypesSite, type TypesSitesResponse, type TypesSiteType } from './logic/connected-site-types.ts';
import { SettingsButton, SettingsGroup, SettingsNote, SettingsRow } from './primitives.tsx';
import { errorText, Tag, useSettings, whenText } from './shared.tsx';

const VISIBILITY_LABEL = { private: 'siteTypePrivate', link: 'siteTypeLink', site: 'siteTypeSite' } as const satisfies Record<TypesSiteType['visibility'], string>;

/**
 * The sites' types and their reads: all of them, or one site again (its Retry); an older answer is dropped. Read when
 * mounted, unless `read` is false (then only by `load`). The gallery's site tabs use it too.
 */
export function useSites(read = true): { sites: TypesSitesResponse | null; error: string; loading: string | null; load(remote?: string): void } {
  const { api } = useSettings();
  const [state, setState] = useState<{ sites: TypesSitesResponse | null; error: string; loading: string | null }>({ sites: null, error: '', loading: null });
  const asked = useRef(0);
  const load = useCallback(
    (remote?: string) => {
      const run = ++asked.current;
      setState((s) => ({ ...s, loading: remote ?? '*' }));
      api.call<unknown>('types.sites', remote ? { query: { remote } } : {}).then(
        (value) => {
          if (run !== asked.current) return;
          const answer = typesSitesOf(value);
          setState((s) => {
            if (remote && s.sites) {
              const fresh = answer.sites.find((site) => site.remote === remote);
              return { sites: { ...s.sites, sites: s.sites.sites.map((site) => (site.remote === remote && fresh ? fresh : site)) }, error: '', loading: null };
            }
            return { sites: answer, error: '', loading: null };
          });
        },
        (failure: unknown) => {
          if (run !== asked.current) return;
          const said = errorText(failure);
          setState((s) => {
            const failed = (site: TypesSite): TypesSite => (!remote || site.remote === remote ? { ...site, types: [], error: said, code: 'error' } : site);
            // With sites listed, each says it; else the whole read does.
            if (s.sites?.sites.length) return { sites: { ...s.sites, sites: s.sites.sites.map(failed) }, error: '', loading: null };
            return { sites: null, error: said, loading: null };
          });
        },
      );
    },
    [api],
  );
  useEffect(() => {
    if (read) load();
  }, [load, read]);
  return { ...state, load };
}

/** One type of a site: who published it, and what it offers here. */
function SiteTypeRow({ type, onInstall }: { type: TypesSiteType; onInstall(open: InstallingRequest): void }) {
  const { t, lang } = useSettings();
  const offer = siteTypeOffer(type);
  return (
    <SettingsRow
      data-connected-site-type={type.id}
      data-standing={type.standing}
      label={
        <>
          {type.name}
          <span className="oa-set-muted"> {type.id}</span>
          <Tag>v{type.version}</Tag>
          <Tag>{t(VISIBILITY_LABEL[type.visibility])}</Tag>
        </>
      }
      hint={type.description || undefined}
      detail={
        <>
          <span data-testid="site-type-publisher" className="oa-set-hint oa-set-faint">
            {t('siteTypeBy', { name: type.publisher.name ?? t('siteTypeUnnamedPublisher'), when: whenText(type.updatedAt, lang, t) })}
          </span>
          {type.standing === 'update' && type.local && (
            <span className="oa-set-hint">{t('siteTypeUpdateNote', { local: type.local.version ?? '?', id: type.local.id, version: type.version })}</span>
          )}
          {type.standing === 'clash' && type.local && <SettingsNote tone="warning">{t('siteTypeClashNote', { id: type.local.id })}</SettingsNote>}
          <a href={type.page} target="_blank" rel="noopener noreferrer" data-testid="site-type-page" className="oa-set-ext">
            <Icon d={ICON.external} size={12} />
            {t('siteTypeOpenPage')}
          </a>
        </>
      }
    >
      {offer.action === 'install' ? (
        <SettingsButton variant="primary" data-testid="site-type-install" onClick={() => onInstall(offer.open)}>
          {t('siteTypeInstallHere')}
        </SettingsButton>
      ) : offer.action === 'update' ? (
        <SettingsButton data-testid="site-type-update" onClick={() => onInstall(offer.open)}>
          {t('siteTypeUpdateHere', { version: type.version })}
        </SettingsButton>
      ) : offer.action === 'install-as' ? (
        <SettingsButton data-testid="site-type-install-as" onClick={() => onInstall(offer.open)}>
          {t('siteTypeInstallAsOther')}
        </SettingsButton>
      ) : (
        <span data-testid="site-type-label" className="oa-set-muted">
          {type.standing === 'published-here'
            ? t('siteTypePublishedHere')
            : type.local && type.local.id !== type.id
              ? t('siteTypeInstalledAs', { id: type.local.id })
              : t('siteTypeInstalledHere')}
        </span>
      )}
    </SettingsRow>
  );
}

/** The host of a site's address, or the address as it is. */
const hostOf = (address: string): string => {
  try {
    return new URL(address).host;
  } catch {
    return address;
  }
};

/** One connected site: its types, or why they could not be read. */
function SiteGroup({ site, busy, onRetry, onInstall }: { site: TypesSite; busy: boolean; onRetry(): void; onInstall(open: InstallingRequest): void }) {
  const { t } = useSettings();
  return (
    <SettingsGroup data-connected-site={site.remote} title={t('connectedSiteTitle', { name: site.remote, host: hostOf(site.host) })}>
      {site.error ? (
        <SettingsRow detail={<SettingsNote tone="danger" data-testid="connected-site-error">{site.error}</SettingsNote>}>
          <SettingsButton disabled={busy} data-testid="connected-site-retry" onClick={onRetry}>
            {busy ? t('loading') : t('connectedSiteRetry')}
          </SettingsButton>
        </SettingsRow>
      ) : (
        <>
          <SettingsRow hint={`${t('connectedSiteNote')} ${t('packageThirdParty')}`} />
          {site.types.length ? site.types.map((type) => <SiteTypeRow key={type.uid} type={type} onInstall={onInstall} />) : <SettingsRow hint={t('connectedSiteEmpty')} />}
        </>
      )}
    </SettingsGroup>
  );
}

/** The groups of the connected sites. */
export function ConnectedSiteTypes({ sites, onInstall }: { sites: ReturnType<typeof useSites>; onInstall(open: InstallingRequest): void }) {
  const { t } = useSettings();
  if (sites.error) {
    return (
      <div data-connected-sites="" className="oa-set-inline">
        <SettingsNote tone="danger">{t('connectedSitesFailed', { error: sites.error })}</SettingsNote>
        <SettingsButton disabled={sites.loading !== null} onClick={() => sites.load()}>
          {t('connectedSiteRetry')}
        </SettingsButton>
      </div>
    );
  }
  if (!sites.sites) {
    return (
      <SettingsNote data-connected-sites="loading" className="oa-set-faint">
        {t('connectedSitesLoading')}
      </SettingsNote>
    );
  }
  if (!sites.sites.sites.length) {
    return (
      <SettingsNote data-connected-sites="none" className="oa-set-faint">
        {t('connectedSitesNone')}
      </SettingsNote>
    );
  }
  return (
    <div data-connected-sites="" className="oa-set-stack">
      {sites.sites.sites.map((site) => (
        <SiteGroup
          key={site.remote}
          site={site}
          busy={sites.loading === '*' || sites.loading === site.remote}
          onRetry={() => sites.load(site.remote)}
          onInstall={onInstall}
        />
      ))}
    </div>
  );
}
