/**
 * A site card's settings page, which the panel shows in the Share tab's place (SharePanel.tsx) once the gear in the
 * card's row is pressed: a snapshot's switches (Update automatically, Allow copies, when its link expires where the site
 * takes a time, and for an artifact made with a template whether it names it), who this computer is signed in as there (Manage all shares, Sign out), and Stop
 * sharing, which asks first and then goes back to the card.
 */

import type { ShareSiteView } from '@openartifactsai/protocol';
import type { ReactNode } from 'react';
import { t } from '../../../lib/i18n.ts';
import { accountLines } from '../../../lib/share-targets.ts';
import { closeCardSettings, setShareSetting } from '../../share-actions.ts';
import { useShell } from '../../store.ts';
import { AccountLine, StopButton } from './blocks/Footer.tsx';
import { ExpirySetting } from './Expiry.tsx';
import { SettingSwitch } from './parts.tsx';
import { CardError, CardNotices } from './TargetCard.tsx';

/** `card`'s settings; `enabled`: sharing to the web is on here (the switches change nothing while it is off). */
export function CardSettings({ card, enabled }: { card: ShareSiteView; enabled: boolean }) {
  const busy = useShell((state) => state.sharing.busy);
  const site = card.site.id;
  const target = card.target;
  const signedIn = card.site.signedIn.includes('snapshot');
  const snapshot = target?.sync === 'snapshot' && enabled && target.updated_at ? target : null;
  const expires = card.site.caps.snapshot?.expires;
  const parts: Array<{ key: string; node: ReactNode }> = [];
  if (snapshot) {
    parts.push({
      key: 'switches',
      node: (
        <>
          <SettingSwitch
            which="auto"
            label={t('wsAuto')}
            hint={snapshot.auto ? t('wsAutoHint') : undefined}
            checked={snapshot.auto ?? false}
            disabled={!!busy || !signedIn}
            onChange={(on) => void setShareSetting(site, { auto: on })}
          />
          <SettingSwitch
            which="allow-copy"
            label={t('wsAllowCopies')}
            checked={snapshot.allow_copy ?? false}
            disabled={!!busy || !signedIn}
            onChange={(on) => void setShareSetting(site, { allow_copy: on })}
          />
          {expires || snapshot.expires_at ? <ExpirySetting site={site} expiresAt={snapshot.expires_at} max={expires?.max} disabled={!!busy || !signedIn} /> : null}
          {snapshot.template !== undefined ? (
            <SettingSwitch
              which="template"
              label={t('wsNameTemplates')}
              hint={t('wsNameTemplateLater')}
              checked={snapshot.template}
              disabled={!!busy || !signedIn}
              onChange={(on) => void setShareSetting(site, { template: on })}
            />
          ) : null}
        </>
      ),
    });
  }
  if (accountLines(card.site).length) parts.push({ key: 'account', node: <AccountLine card={card} /> });
  if (target) parts.push({ key: 'stop', node: <StopButton card={card} before={closeCardSettings} /> });
  return (
    <div data-share-card-settings-page={site} className="mt-1">
      {parts.map((part, i) => (
        <div key={part.key} className={i ? 'mt-3 border-t border-line pt-3' : undefined}>
          {part.node}
        </div>
      ))}
      <CardNotices site={site} />
      <CardError card={card} />
    </div>
  );
}
