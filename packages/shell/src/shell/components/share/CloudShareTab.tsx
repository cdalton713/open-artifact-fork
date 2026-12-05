/**
 * The Share tab when a site's own Shell shows the artifact: the same blocks as a card of the local Share tab (people,
 * general access, links), read from and changed through the site's `artifact.share`, then the site's two settings and
 * Copy link.
 */

import type { GeneralAccess, ShareCloudView, ShareView } from '@openartifactsai/protocol';
import { SwitchInput } from '@openartifactsai/ui';
import { accessRequest, peopleKindsOf, roleOf, settingRequest, showsRoleLinks } from '../../../lib/cloud.ts';
import { t } from '../../../lib/i18n.ts';
import { changeCloudShare, refreshShare } from '../../actions.ts';
import { useAgentName } from '../../hooks.ts';
import { ROLES } from '../../model.ts';
import { useShell } from '../../store.ts';
import { AccessBlock, SiteAccess } from './blocks/Access.tsx';
import { LinkRow, LinksBlock } from './blocks/Links.tsx';
import { CloudOwnerRow, PeopleBlock, type ShareChange } from './blocks/People.tsx';
import { CopyButton, Label, ROLE_NAME } from './parts.tsx';

const ACCESS_LEVELS: readonly GeneralAccess[] = ['restricted', 'link', 'public'];

/** One on/off setting. */
function SettingRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex min-h-9 cursor-default items-center gap-3 py-1">
      <span className="min-w-0 flex-1">{label}</span>
      <SwitchInput checked={checked} aria-label={label} onChange={onChange} />
    </label>
  );
}

export function CloudShareTab({ view, cloud }: { view: ShareView; cloud: ShareCloudView }) {
  const agent = useAgentName();
  const role = useShell((state) => roleOf(state.boot));
  // The kinds of people this site shares with by name (`OA_SHARE_PEOPLE`); a host that does not say allows every kind.
  const kinds = useShell((state) => state.boot?.cloud?.people);
  const change: ShareChange = (request) => changeCloudShare(request);
  const copy = (
    <div className="mt-4 flex justify-end">
      <CopyButton which="cloud" url={cloud.url} />
    </div>
  );
  if (!cloud.canManage) {
    return (
      <>
        <Label>{t('peopleWithAccess')}</Label>
        <CloudOwnerRow cloud={cloud} />
        <p className="mb-0 mt-2 text-fg-muted">{t('yourRole', { role: role === 'owner' ? t('owner') : t(ROLE_NAME[role]) })}</p>
        <p className="mb-0 mt-1 text-xs text-fg-muted">{t('onlyOwnerShares')}</p>
        {copy}
      </>
    );
  }
  return (
    <>
      <PeopleBlock view={view} change={change} kinds={peopleKindsOf(kinds)} />
      <AccessBlock>
        <SiteAccess current={cloud.access} choices={ACCESS_LEVELS} onPick={(access) => void change(accessRequest(access))} />
      </AccessBlock>
      {showsRoleLinks(cloud.access) ? (
        <LinksBlock>
          {ROLES.map((r) => (
            <LinkRow key={r} role={r} view={view} change={(request) => refreshShare(request)} />
          ))}
        </LinksBlock>
      ) : null}
      <Label>{t('shareSettings')}</Label>
      <SettingRow label={t('viewersCanExport')} checked={cloud.settings.viewersCanExport} onChange={(on) => void change(settingRequest('viewersCanExport', on))} />
      <SettingRow label={t('editorsCanAsk', { agent })} checked={cloud.settings.editorsCanAskAgent} onChange={(on) => void change(settingRequest('editorsCanAskAgent', on))} />
      {copy}
    </>
  );
}
