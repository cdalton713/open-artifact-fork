/**
 * A card's people with access: the owner, the people and groups it is shared with by name (a site's), and the guests
 * who joined through a link, each with a role menu and Remove; on a site, "Add people" first.
 *
 * Every change goes through `change` (this network's `artifact.share`, a site's `shares.settings {sharing}`, or a
 * site's own Shell's `artifact.share`): the block does not know which.
 */

import type { CloudMember, ShareCloudView, ShareGuest, ShareRequest, ShareRole, ShareView, SitePeopleKind } from '@openartifactsai/protocol';
import { ChevronDown, Trash2 } from 'lucide-react';
import { useContext } from 'react';
import { IconButton, cn } from '@openartifactsai/ui';
import { AddPeople as SharedAddPeople, CloudOwnerRow as SharedOwnerRow, MemberRow as SharedMemberRow } from '../../../../components/CloudShare.tsx';
import { ago, avatarColor, initials } from '../../../../lib/format.ts';
import { t } from '../../../../lib/i18n.ts';
import { ROLES, sortedGuests } from '../../../model.ts';
import { useBoot, useShell } from '../../../store.ts';
import { Label, LayersContext, PanelMenu, ROLE_NAME, ROW, selectTrigger } from '../parts.tsx';

/** One change of who may open it, as `artifact.share` takes it. Resolves `false` when it failed. */
export type ShareChange = (change: Omit<ShareRequest, 'id'>) => Promise<boolean>;

/** The owner on this computer: their name, "(you)", "This computer". */
export function OwnerRow() {
  const boot = useBoot();
  const name = boot.userName || t('you');
  return (
    <div className={ROW}>
      <div className="grid size-9 shrink-0 place-items-center rounded-full text-[13px] font-semibold text-white" style={{ background: avatarColor(`local${name}`) }}>
        {initials(name)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate">
          {name}
          {boot.userName ? <span className="text-fg-muted"> {t('you')}</span> : null}
        </div>
        <div className="truncate text-xs text-fg-muted">{t('thisComputer')}</div>
      </div>
      <span className="inline-flex h-8 items-center gap-1.5 px-2.5 text-fg-subtle">
        {t('owner')}
        <ChevronDown className="size-3.5" />
      </span>
    </div>
  );
}

/** Someone who joined through a link: online or when last seen, their role, Remove. */
export function GuestRow({ guest, view, change }: { guest: ShareGuest; view: ShareView; change: ShareChange }) {
  const layers = useContext(LayersContext);
  const status = guest.online ? t('online') : guest.active ? t('seenAgo', { when: ago(guest.seen ?? guest.joined) }) : t('guestPaused');
  return (
    <div className={ROW} data-share-guest={guest.id}>
      <div
        className={cn('relative grid size-9 shrink-0 place-items-center rounded-full text-[13px] font-semibold text-white', !guest.active && 'opacity-55 grayscale')}
        style={{ background: avatarColor(guest.id) }}
      >
        {initials(guest.name)}
        {guest.online ? <span aria-hidden className="absolute -bottom-px -right-px size-2.5 rounded-full border-2 border-surface bg-success" /> : null}
      </div>
      <div className={cn('min-w-0 flex-1', !guest.active && 'opacity-70')}>
        <div className="truncate">{guest.name}</div>
        <div className={cn('truncate text-xs', guest.online ? 'text-success' : 'text-fg-muted')}>{status}</div>
      </div>
      <PanelMenu
        trigger={selectTrigger(t(ROLE_NAME[guest.role]), { 'aria-label': t('changeRole', { name: guest.name }) })}
        items={ROLES.map((role) => {
          const on = !!view.links[role]?.on;
          return {
            key: role,
            label: t(ROLE_NAME[role]),
            ...(on ? {} : { sub: t('roleLinkOff') }),
            checked: role === guest.role,
            disabled: !on,
            run: () => {
              if (role !== guest.role) void change({ guests: { [guest.id]: role } });
            },
          };
        })}
      />
      <IconButton
        label={t('removeGuest', { name: guest.name })}
        title={t('remove')}
        noTooltip
        size="lg"
        icon={<Trash2 className="size-4" />}
        onClick={() =>
          layers.ask({
            title: t('removeTitle', { name: guest.name }),
            body: t('removeBody'),
            ok: t('remove'),
            run: () => void change({ guests: { [guest.id]: null } }),
          })
        }
      />
    </div>
  );
}

/** The signed-in person on the site whose Shell this is, and `change`, as the shared rows take them. */
function useRowShare(change: ShareChange) {
  const me = useShell((state) => state.boot?.cloud?.user?.id);
  return { me, change };
}

/** The owner on a site: their avatar, name and email, "(you)" when it is the person looking. */
export function CloudOwnerRow({ cloud }: { cloud: ShareCloudView }) {
  const me = useShell((state) => state.boot?.cloud?.user?.id);
  return <SharedOwnerRow cloud={cloud} share={{ me }} />;
}

/**
 * One person, address, domain or group it is shared with: their role menu and Remove access. One of a kind the site no
 * longer shares with (`kinds`) is greyed, says so, and offers Remove only: the site keeps them and gives them nothing.
 */
export function MemberRow({ member, canManage, change, kinds }: { member: CloudMember; canManage: boolean; change: ShareChange; kinds?: readonly SitePeopleKind[] }) {
  return <SharedMemberRow member={member} canManage={canManage} share={useRowShare(change)} {...(kinds ? { kinds } : {})} />;
}

/**
 * "Add people": email addresses or `@domain`s, as far as the site allows them (`kinds`), the role they get, and Add.
 * `roles`: the ones the site offers.
 */
export function AddPeople({ change, roles, kinds }: { change: ShareChange; roles?: readonly ShareRole[]; kinds?: readonly SitePeopleKind[] }) {
  return <SharedAddPeople share={{ change }} {...(roles ? { roles } : {})} {...(kinds ? { kinds } : {})} />;
}

/** The guests who joined through a link (or "No one has joined yet" on this network). */
function Guests({ view, change, empty }: { view: ShareView; change: ShareChange; empty: boolean }) {
  const guests = sortedGuests(view);
  if (!guests.length && !empty) return null;
  return (
    <>
      <Label>{t('joinedPeople')}</Label>
      {guests.length ? guests.map((guest) => <GuestRow key={guest.id} guest={guest} view={view} change={change} />) : <div className="pb-0.5 pt-1.5 text-xs text-fg-muted">{t('noneJoined')}</div>}
    </>
  );
}

/**
 * The people block. On this network: the owner here and who joined. On a site (`view.cloud`): Add people when this
 * computer may change it, the owner, the people and groups by name, and who joined.
 */
export function PeopleBlock({ view, change, roles, kinds }: { view: ShareView; change: ShareChange; roles?: readonly ShareRole[]; kinds?: readonly SitePeopleKind[] }) {
  const cloud = view.cloud;
  if (!cloud) {
    return (
      <section data-share-block="people">
        <Label>{t('peopleWithAccess')}</Label>
        <OwnerRow />
        <Guests view={view} change={change} empty />
      </section>
    );
  }
  return (
    <section data-share-block="people">
      {cloud.canManage ? <AddPeople change={change} {...(roles ? { roles } : {})} {...(kinds ? { kinds } : {})} /> : null}
      <Label>{t('peopleWithAccess')}</Label>
      <CloudOwnerRow cloud={cloud} />
      {cloud.members.map((member) => (
        <MemberRow key={member.id} member={member} canManage={cloud.canManage} change={change} {...(kinds ? { kinds } : {})} />
      ))}
      {!cloud.members.length ? <div className="pb-0.5 pt-1.5 text-xs text-fg-muted">{t('noMembers')}</div> : null}
      <Guests view={view} change={change} empty={false} />
    </section>
  );
}
