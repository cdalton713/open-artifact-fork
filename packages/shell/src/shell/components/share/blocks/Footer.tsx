/**
 * Stop sharing (which asks first; an artifact in shared folders is told it leaves them too: stopping stops it
 * everywhere on the site) and who this computer is signed in as on a site (for each way, where they differ), with the
 * site's own page of every share and Sign out. A site's card keeps both on its settings page
 * (../CardSettings.tsx); this network's card has them as its footer, which also says its links travel as plain HTTP.
 */

import type { ShareSiteView } from '@openartifactsai/protocol';
import { LoaderCircle } from 'lucide-react';
import { useContext } from 'react';
import { t } from '../../../../lib/i18n.ts';
import { hostLabel } from '../../../../lib/publish.ts';
import { accountLines, isLocal, siteName } from '../../../../lib/share-targets.ts';
import { signOutSite, stopShare } from '../../../share-actions.ts';
import { useShell } from '../../../store.ts';
import { LayersContext, OutLink, PanelButton } from '../parts.tsx';

/** Stop sharing on `card`, after asking; `before` runs once the person confirms (leaving a settings page). */
export function StopButton({ card, before }: { card: ShareSiteView; before?: () => void }) {
  const layers = useContext(LayersContext);
  const busy = useShell((state) => state.sharing.busy);
  const site = card.site.id;
  const local = isLocal(card);
  const target = card.target;
  const name = local ? t('siteLocal') : siteName(card.site);
  const host = card.site.url ? hostLabel(card.site.url) : name;
  const stopping = busy === `${site}:stop`;
  const inFolders = !local && !!target?.folders?.length;
  const title = t('stopTitleSite', { site: name });
  const stop = (): void => {
    before?.();
    void stopShare(site);
  };
  const ask = (): void =>
    layers.ask(
      local
        ? { title: t('stopLocalTitle'), body: t('stopLocalBody'), ok: t('wsStop'), run: () => stop() }
        : target?.sync === 'live'
          ? {
              title,
              body: inFolders ? `${t('unpubBody', { host })} ${t('stopLeavesFolders')}` : t('unpubBody', { host }),
              ok: inFolders ? t('stopEverywhere') : t('wsStop'),
              run: () => stop(),
            }
          : inFolders
            ? // In shared folders: stopping takes it out of them too.
              { title, body: t('stopInFolders', { site: name }), ok: t('stopEverywhere'), run: () => stop() }
            : { title, body: t('wsStopBody'), ok: t('wsStop'), run: () => stop() },
    );
  if (!target) return null;
  return (
    <PanelButton
      variant="ghost"
      tone="danger"
      disabled={!!busy}
      data-share-stop={site}
      icon={stopping ? <LoaderCircle className="size-3.5 animate-spin" /> : undefined}
      onClick={ask}
    >
      {stopping ? t('wsStopping') : t('wsStop')}
    </PanelButton>
  );
}

/** "Signed in to <host> as <name>" (each way's account where they differ), Manage all shares, Sign out. */
export function AccountLine({ card, className }: { card: ShareSiteView; className?: string }) {
  const busy = useShell((state) => state.sharing.busy);
  const site = card.site.id;
  const accounts = !isLocal(card) ? accountLines(card.site) : [];
  const host = card.site.url ? hostLabel(card.site.url) : siteName(card.site);
  const way = (sync: 'snapshot' | 'live' | null, who: string): string => (sync ? t('wsAccountWay', { way: t(sync === 'snapshot' ? 'syncSnapshot' : 'syncLive'), name: who }) : who);
  const signedInAs =
    accounts.length > 1 ? t('wsAccountTwo', { host, list: accounts.map((line) => way(line.sync, line.name)).join(' · ') }) : accounts[0] ? t('wsAccount', { host, name: accounts[0].name }) : '';
  if (!signedInAs) return null;
  return (
    <div data-share-account={site} className={className ?? 'flex flex-wrap items-center gap-x-3 gap-y-1 text-note text-fg-muted'}>
      <span className="min-w-0 flex-1 break-words">{signedInAs}</span>
      {card.site.account_url ? (
        <OutLink href={card.site.account_url} data-share-manage-all={site}>
          {t('wsManageAll')}
        </OutLink>
      ) : null}
      <button type="button" data-share-signout={site} disabled={!!busy} className="text-accent hover:underline disabled:opacity-45" onClick={() => void signOutSite(site)}>
        {t('wsSignOut')}
      </button>
    </div>
  );
}

/** This network's footer: its links travel as plain HTTP, and Stop sharing. */
export function CardFooter({ card }: { card: ShareSiteView }) {
  const security = isLocal(card) && !!card.local?.lan;
  // Nothing to say: no footer, so its margin adds no space under the card's last row.
  if (!security && !card.target) return null;
  return (
    <footer data-share-block="footer" className="mt-3">
      {security ? (
        <p data-share-security="" className="mb-2 mt-0 text-note text-fg-muted">
          {t('plainHttp')}
        </p>
      ) : null}
      {card.target ? (
        <div className="flex justify-end">
          <StopButton card={card} />
        </div>
      ) : null}
    </footer>
  );
}
