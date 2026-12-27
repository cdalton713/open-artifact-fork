/**
 * "Live editing", beside the title of an artifact's page on its site, for its owner when a computer of theirs works with
 * it too: the same mark as this computer's page has (`ModeMark.tsx`), with the way back to a local copy in its menu.
 */
import { MenuSeparator } from '@openartifactsai/ui';
import { ownsOnSite, syncsLater } from '../../lib/cloud.ts';
import { ago } from '../../lib/format.ts';
import { t } from '../../lib/i18n.ts';
import { useCloudAgent, useNow } from '../hooks.ts';
import { workLocalHere } from '../site-mode.ts';
import { useBoot, useShell } from '../store.ts';
import { ModeHead, ModeMark, Ways } from './ModeMark.tsx';

export function SiteMode() {
  const boot = useBoot();
  const agent = useCloudAgent();
  const here = useShell((state) => state.here);
  const leaving = useShell((state) => state.leaving);
  const others = useShell((state) => state.report.peers?.length ?? 0);
  const now = useNow();
  const computer = agent?.state === 'online' || agent?.state === 'offline';
  if (!ownsOnSite(boot) || !(here || computer)) return null;
  const site = boot.cloud?.siteName || location.host;
  const line = leaving ? t('siteModeSwitching') : t('localCopyLiveNow', { site });
  const copy = syncsLater(agent) ? ` ${t('siteModeCopy', { when: ago(agent.syncedAt, now) })}` : '';
  return (
    <div data-shell-copy-mode="live" data-shell-site-mode="" className="flex min-w-0 shrink-[4] items-center gap-1 max-sm:shrink-0">
      <ModeMark mode="live" busy={leaving} main={line}>
        <ModeHead line={line} note={t('localCopyLiveWhole', { site }) + copy} />
        <MenuSeparator />
        {here ? (
          <>
            <Ways mode="live" site={site} onPick={(mode) => void (mode === 'local' && workLocalHere())} />
            <p className="m-0 px-2 pb-1.5 text-xs leading-4 text-fg-muted">
              {others ? `${t(others === 1 ? 'siteModeOthersOne' : 'siteModeOthers', { count: others })} ` : ''}
              {t('siteModeNeeds')}
            </p>
          </>
        ) : (
          <p className="m-0 px-2 py-1.5 text-xs leading-4 text-fg-muted" data-site-mode-elsewhere="">{t('siteModeElsewhere')}</p>
        )}
      </ModeMark>
      <span role="status" className="sr-only">{leaving ? line : ''}</span>
    </div>
  );
}
