/**
 * A card's people with access: the owner, the people and groups it is shared with by name (a site's), and the guests
 * who joined through a link, each with a role menu and Remove; on a site, "Add people" first.
 *
 * Every change goes through `change` (this network's `artifact.share`, a site's `shares.settings {sharing}`, or a
 * site's own Shell's `artifact.share`): the block does not know which.
 */

import type { CloudMember, ShareCloudView, ShareGuest, ShareRequest, ShareRole, ShareView, SitePeopleKind } from '@openartifactsai/protocol';
import { Building2, ChevronDown, Trash2, Users } from 'lucide-react';
import { useContext, useState } from 'react';
import { Button, IconButton, TextInput, cn } from '@openartifactsai/ui';
import { Avatar } from '../../../../components/Account.tsx';
import { ALL_PEOPLE_KINDS, addMembersRequest, fieldKinds, memberOff, memberRoleRequest, parseMembers, peopleFieldWords } from '../../../../lib/cloud.ts';
import { ago, avatarColor, initials } from '../../../../lib/format.ts';
import { t } from '../../../../lib/i18n.ts';
import { ROLES, sortedGuests } from '../../../model.ts';
import { useBoot, useShell } from '../../../store.ts';
import { Circle, Label, LayersContext, PanelMenu, ROLE_NAME, ROLE_NOTE, ROW, selectTrigger } from '../parts.tsx';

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

/** The owner on a site: their avatar, name and email, "(you)" when it is the person looking. */
export function CloudOwnerRow({ cloud }: { cloud: ShareCloudView }) {
  const me = useShell((state) => state.boot?.cloud?.user?.id);
  const owner = cloud.owner;
  return (
    <div className={ROW} data-share-owner="">
      <Avatar id={owner.id} name={owner.name} avatar={owner.avatar} size={36} />
      <div className="min-w-0 flex-1">
        <div className="truncate">
          {owner.name}
          {me === owner.id ? <span className="text-fg-muted"> {t('you')}</span> : null}
        </div>
        {owner.email ? <div className="truncate text-xs text-fg-muted">{owner.email}</div> : null}
      </div>
      <span className="inline-flex h-8 items-center px-2.5 text-fg-subtle">{t('owner')}</span>
    </div>
  );
}

/**
 * One person, address, domain or group it is shared with: their role menu and Remove access. One of a kind the site no
 * longer shares with (`kinds`) is greyed, says so, and offers Remove only: the site keeps them and gives them nothing.
 */
export function MemberRow({ member, canManage, change, kinds = ALL_PEOPLE_KINDS }: { member: CloudMember; canManage: boolean; change: ShareChange; kinds?: readonly SitePeopleKind[] }) {
  const layers = useContext(LayersContext);
  const me = useShell((state) => state.boot?.cloud?.user?.id);
  const label = member.kind === 'domain' ? t('memberDomain', { domain: member.label.replace(/^@/, '') }) : member.label;
  const off = memberOff(member, kinds);
  const sub = off ? t(off) : member.pending ? t('memberPending') : member.kind === 'group' ? t('memberGroup') : member.email && member.email !== member.label ? member.email : '';
  const picture =
    member.kind === 'domain' ? <Circle dim={!!off}><Building2 className="size-4" /></Circle>
    : member.kind === 'group' ? <Circle dim={!!off}><Users className="size-4" /></Circle>
    : <span className={cn((member.pending || off) && 'opacity-55 grayscale')}><Avatar id={member.id} name={member.label} avatar={member.avatar} size={36} /></span>;
  const remove = () =>
    layers.ask({
      title: t('removeTitle', { name: label }),
      body: t('removeMemberBody'),
      ok: t('remove'),
      run: () => void change(memberRoleRequest(member.id, null)),
    });
  return (
    <div className={ROW} data-share-member={member.id} data-share-member-off={off ? 'true' : undefined}>
      {picture}
      <div className={cn('min-w-0 flex-1', off && 'text-fg-muted')}>
        <div className={cn('truncate', off && 'line-through decoration-fg-subtle')}>
          {label}
          {me && member.id === `user:${me}` ? <span className="text-fg-muted"> {t('you')}</span> : null}
        </div>
        {sub ? <div className={cn('text-xs', off ? 'text-warning' : 'truncate text-fg-muted')} data-share-member-sub="">{sub}</div> : null}
      </div>
      {off && canManage ? (
        <IconButton label={t('removeGuest', { name: label })} title={t('remove')} noTooltip size="lg" icon={<Trash2 className="size-4" />} data-share-member-remove={member.id} onClick={remove} />
      ) : off ? null : canManage ? (
        <PanelMenu
          trigger={selectTrigger(t(ROLE_NAME[member.role]), { 'aria-label': t('changeRole', { name: label }) })}
          items={[
            ...ROLES.map((role) => ({
              key: role,
              label: t(ROLE_NAME[role]),
              sub: t(ROLE_NOTE[role]),
              checked: role === member.role,
              run: () => {
                if (role !== member.role) void change(memberRoleRequest(member.id, role));
              },
            })),
            {
              key: 'remove',
              label: t('removeAccess'),
              danger: true,
              run: remove,
            },
          ]}
        />
      ) : (
        <span className="inline-flex h-8 items-center px-2.5 text-fg-subtle">{t(ROLE_NAME[member.role])}</span>
      )}
    </div>
  );
}

/**
 * "Add people": email addresses or `@domain`s, as far as the site allows them (`kinds`), the role they get, and Add.
 * `roles`: the ones the site offers. An entry of a kind the site does not share with is refused here, before anything
 * is asked of the site; a site that shares with nobody by name has no field, one line instead.
 */
export function AddPeople({ change, roles = ROLES, kinds = ALL_PEOPLE_KINDS }: { change: ShareChange; roles?: readonly ShareRole[]; kinds?: readonly SitePeopleKind[] }) {
  const [text, setText] = useState('');
  const [role, setRole] = useState<ShareRole>(roles[0] ?? 'viewer');
  const [invalid, setInvalid] = useState('');
  const [busy, setBusy] = useState(false);
  const field = fieldKinds(kinds);
  const words = peopleFieldWords(field);
  if (field === 'none') {
    return (
      <p data-share-people-none="" className="mb-0 mt-3 text-xs text-fg-muted">
        {t('peopleNone')}
      </p>
    );
  }
  const submit = async (): Promise<void> => {
    const { members, invalid: bad, refused } = parseMembers(text, kinds);
    if (bad.length) return setInvalid(t(words.invalid, { entries: bad.join(', ') }));
    if (refused.length) return setInvalid(t(words.refused, { entries: refused.join(', ') }));
    if (!members.length || busy) return;
    setInvalid('');
    setBusy(true);
    const ok = await change(addMembersRequest(members, role));
    setBusy(false);
    if (ok) setText('');
  };
  return (
    <form
      className="mt-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex items-center gap-1.5">
        <TextInput
          value={text}
          type="text"
          inputMode="email"
          autoComplete="off"
          spellCheck={false}
          aria-label={t('addPeople')}
          data-share-add-people={field}
          placeholder={t(words.placeholder)}
          className="h-8 min-w-0 flex-1 text-[13px]"
          onChange={(event) => {
            setText(event.target.value);
            if (invalid) setInvalid('');
          }}
        />
        <PanelMenu
          trigger={selectTrigger(t(ROLE_NAME[role]), { 'aria-label': t('roleFor') })}
          items={roles.map((r) => ({ key: r, label: t(ROLE_NAME[r]), sub: t(ROLE_NOTE[r]), checked: r === role, run: () => setRole(r) }))}
        />
        <Button type="submit" size="lg" variant="primary" disabled={busy || !text.trim()}>
          {t('add')}
        </Button>
      </div>
      {invalid ? (
        <div role="alert" data-share-add-error="" className="mt-1.5 text-xs text-danger">
          {invalid}
        </div>
      ) : words.hint ? (
        <div data-share-add-hint="" className="mt-1.5 text-xs text-fg-muted">
          {t(words.hint)}
        </div>
      ) : null}
    </form>
  );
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
