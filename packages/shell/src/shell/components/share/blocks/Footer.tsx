/**
 * A card's footer: Stop sharing (which asks first), who this computer is signed in as there, the site's own page of
 * every share, and Sign out. This network's card says instead that its links travel as plain HTTP.
 */

import type { ShareSiteView } from '@openartifactsai/protocol';
import { LoaderCircle } from 'lucide-react';
import { useContext } from 'react';
import { Button } from '@openartifactsai/ui';
import { t } from '../../../../lib/i18n.ts';
import { hostLabel } from '../../../../lib/publish.ts';
import { isLocal, siteName } from '../../../../lib/share-targets.ts';
import { signOutSite, stopShare } from '../../../share-actions.ts';
import { useShell } from '../../../store.ts';
import { LayersContext, OutLink } from '../parts.tsx';

export function CardFooter({ card }: { card: ShareSiteView }) {
  const layers = useContext(LayersContext);
  const busy = useShell((state) => state.sharing.busy);
  const site = card.site.id;
  const local = isLocal(card);
  const target = card.target;
  const name = local ? t('siteLocal') : siteName(card.site);
  const host = card.site.url ? hostLabel(card.site.url) : name;
  const stopping = busy === `${site}:stop`;
  const account = !local ? card.site.account : null;
  const ask = (): void =>
    layers.ask(
      local
        ? { title: t('stopLocalTitle'), body: t('stopLocalBody'), ok: t('wsStop'), run: () => void stopShare(site) }
        : target?.sync === 'live'
          ? { title: t('stopTitleSite', { site: name }), body: t('unpubBody', { host }), ok: t('wsStop'), run: () => void stopShare(site) }
          : { title: t('stopTitleSite', { site: name }), body: t('wsStopBody'), ok: t('wsStop'), run: () => void stopShare(site) },
    );
  return (
    <footer data-share-block="footer" className="mt-3">
      {local && card.local?.lan ? (
        <p data-share-security="" className="mb-2 mt-0 text-xs text-fg-muted">
          {t('plainHttp')}
        </p>
      ) : null}
      {target ? (
        <div className="flex justify-end">
          <Button
            size="lg"
            variant="ghost"
            className="text-danger"
            disabled={!!busy}
            data-share-stop={site}
            icon={stopping ? <LoaderCircle className="size-3.5 animate-spin" /> : undefined}
            onClick={ask}
          >
            {stopping ? t('wsStopping') : t('wsStop')}
          </Button>
        </div>
      ) : null}
      {account ? (
        <div data-share-account={site} className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2 text-xs text-fg-muted">
          <span className="min-w-0 flex-1 truncate">{t('wsAccount', { host, name: account.name || account.email || '' })}</span>
          {card.site.account_url ? (
            <OutLink href={card.site.account_url} data-share-manage-all={site}>
              {t('wsManageAll')}
            </OutLink>
          ) : null}
          <button type="button" data-share-signout={site} disabled={!!busy} className="text-accent hover:underline disabled:opacity-45" onClick={() => void signOutSite(site)}>
            {t('wsSignOut')}
          </button>
        </div>
      ) : null}
    </footer>
  );
}
