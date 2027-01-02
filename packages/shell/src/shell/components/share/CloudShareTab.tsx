/**
 * The Share tab when a site's own Shell shows the artifact: the same blocks as a card of the local Share tab (people,
 * general access with the role picker, and one Copy link), read from and changed through the site's `artifact.share`.
 * The site's two settings, and for a design system whether it is the site's default, are on their own page behind the
 * panel's gear (`CloudSettings`); someone who sees the default without changing it is told so here.
 */

import type { GeneralAccess, ShareCloudView, ShareRole, ShareView } from '@openartifactsai/protocol';
import { useState } from 'react';
import { SwitchInput } from '@openartifactsai/ui';
import { RolePick } from '../../../components/CloudShare.tsx';
import { accessRequest, peopleKindsOf, roleOf, settingRequest, showsRoleLinks } from '../../../lib/cloud.ts';
import { t } from '../../../lib/i18n.ts';
import { copyPlan, viewChoices } from '../../../lib/share-link.ts';
import { changeCloudShare, copyShareLink, refreshShare, setSiteDesignDefault } from '../../actions.ts';
import { useAgentName } from '../../hooks.ts';
import { useShell } from '../../store.ts';
import { AccessBlock, SiteAccess } from './blocks/Access.tsx';
import { LinkCopy } from './blocks/Links.tsx';
import { PeopleBlock, type ShareChange } from './blocks/People.tsx';
import { Label, ROLE_NAME } from './parts.tsx';

const ACCESS_LEVELS: readonly GeneralAccess[] = ['restricted', 'link', 'public'];

/** One on/off setting. */
function SettingRow({ label, checked, onChange, disabled = false, which }: { label: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean; which: string }) {
  return (
    <label className="flex min-h-9 cursor-default items-center gap-3 py-1" data-share-setting={which} data-on={checked ? 'true' : 'false'}>
      <span className="min-w-0 flex-1">{label}</span>
      <SwitchInput checked={checked} aria-label={label} onChange={onChange} disabled={disabled} />
    </label>
  );
}

/**
 * Whether a design system is the site's default: everyone sees it, a site admin changes it. Only one everyone on the
 * site can open may be the default; for another the admin is told how to get one that can.
 */
function SiteDefaultBlock({ siteDefault }: { siteDefault: NonNullable<ShareCloudView['siteDefault']> }) {
  const site = useShell((state) => siteHost(state.boot?.cloud?.appOrigin));
  const { on, canSet, everyone } = siteDefault;
  if (!canSet && !on) return null;
  return (
    <div data-site-default="">
      <Label>{t('siteDesignDefault')}</Label>
      {canSet ? (
        <SettingRow which="siteDefault" label={t('siteDesignDefaultSwitch')} checked={on} onChange={(next) => void setSiteDesignDefault(next)} disabled={!on && !everyone} />
      ) : (
        <p className="mb-0 mt-1">{t('siteDesignDefaultOn', { site })}</p>
      )}
      <p className="mb-0 mt-1 text-note text-fg-muted">{t('siteDesignDefaultAbout', { site })}</p>
      {canSet && !on && !everyone && <p className="mb-0 mt-1 text-note text-fg-muted" data-site-default-not-everyone="">{t('siteDesignDefaultNotEveryone', { site })}</p>}
    </div>
  );
}

/** The site's name as the panel says it: its host. */
function siteHost(origin: string | undefined): string {
  try {
    return origin ? new URL(origin).host : '';
  } catch {
    return origin ?? '';
  }
}

/** Whether the panel's gear opens {@link CloudSettings}: the owner's settings, or an admin's default design system. */
export function hasCloudSettings(cloud: ShareCloudView | undefined): boolean {
  return !!cloud && (cloud.canManage || !!cloud.siteDefault?.canSet);
}

/** The settings page behind the panel's gear: what viewers and editors may do, and the site's default design system. */
export function CloudSettings({ cloud }: { cloud: ShareCloudView }) {
  const agent = useAgentName();
  const change: ShareChange = (request) => changeCloudShare(request);
  return (
    <div data-share-settings="">
      {cloud.canManage ? (
        <>
          <SettingRow which="viewersCanExport" label={t('viewersCanExport')} checked={cloud.settings.viewersCanExport} onChange={(on) => void change(settingRequest('viewersCanExport', on))} />
          <SettingRow which="editorsCanAskAgent" label={t('editorsCanAsk', { agent })} checked={cloud.settings.editorsCanAskAgent} onChange={(on) => void change(settingRequest('editorsCanAskAgent', on))} />
        </>
      ) : null}
      {cloud.siteDefault?.canSet ? <SiteDefaultBlock siteDefault={cloud.siteDefault} /> : null}
    </div>
  );
}

export function CloudShareTab({ view, cloud }: { view: ShareView; cloud: ShareCloudView }) {
  const role = useShell((state) => roleOf(state.boot));
  // The kinds of people this site shares with by name (`OA_SHARE_PEOPLE`); a host that does not say allows every kind.
  const kinds = useShell((state) => state.boot?.cloud?.people);
  const [picked, setPicked] = useState<ShareRole | null>(null);
  const change: ShareChange = (request) => changeCloudShare(request);
  const inherited = !!cloud.inherited?.length;
  const plan = copyPlan({
    access: showsRoleLinks(cloud.access) ? cloud.access : 'restricted',
    address: cloud.url,
    choices: viewChoices(view, cloud.canManage),
    picked,
  });
  const copy = (which: string, url: string, place?: string): void => void copyShareLink(which, url, false, place);
  return (
    <>
      <PeopleBlock view={view} change={change} kinds={peopleKindsOf(kinds)} />
      <AccessBlock direct={inherited}>
        <SiteAccess
          current={cloud.access}
          choices={ACCESS_LEVELS}
          signedIn={cloud.signIn === true}
          onPick={cloud.canManage ? (access) => void change(accessRequest(access)) : undefined}
          aside={<RolePick plan={plan} onPick={setPicked} />}
        />
      </AccessBlock>
      {!cloud.canManage ? (
        <>
          <p className="mb-0 mt-2 text-fg-muted">{t('yourRole', { role: role === 'owner' ? t('owner') : t(ROLE_NAME[role]) })}</p>
          <p className="mb-0 mt-1 text-note text-fg-muted">{t('onlyOwnerShares')}</p>
        </>
      ) : null}
      {cloud.siteDefault && !cloud.siteDefault.canSet ? <SiteDefaultBlock siteDefault={cloud.siteDefault} /> : null}
      <LinkCopy
        plan={plan}
        which={plan.role ?? 'cloud'}
        copy={copy}
        places
        site
        send={cloud.canManage ? (request) => refreshShare(request) : undefined}
        address={{ label: t('copyArtifactAddress'), url: cloud.url, which: 'cloud' }}
      />
    </>
  );
}
