/**
 * The parts of a share dialog, shared by the Shell's Share panel (an artifact's sharing) and a site's home page (a
 * library folder's Share dialog): the menus with notes, the confirm box, the rows of the people with access, Add
 * people, general access, a role's link and Copy link. They read nothing of either page's store: each takes the share
 * view it draws as props, and what it does through {@link ShareActions} (the Shell's actions, or the folder dialog's).
 *
 * Escape closes the top layer only: the page that holds them gives {@link LayersContext} (an open menu, the confirm
 * box) and decides.
 */

import { Menu as BaseMenu } from '@base-ui/react/menu';
import type { CloudMember, GeneralAccess, ShareCloudView, ShareGuest, ShareRequest, ShareRole, ShareView, SitePeopleKind } from '@openartifactsai/protocol';
import { Building2, Check, ChevronDown, Globe, Link, Lock, MoreHorizontal, Trash2, Users } from 'lucide-react';
import { createContext, forwardRef, useContext, useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactElement, type ReactNode } from 'react';
import { Button, IconButton, TextInput, cn, watchPopupBack, type ButtonProps } from '@openartifactsai/ui';
import { Avatar } from './Account.tsx';
import { ALL_PEOPLE_KINDS, accessRequest, addMembersRequest, fieldKinds, memberOff, memberRoleRequest, parseMembers, peopleFieldWords } from '../lib/cloud.ts';
import { ago, avatarColor, initials } from '../lib/format.ts';
import { t, type MessageKey } from '../lib/i18n.ts';
import type { CopyPlan } from '../lib/share-link.ts';
import { ROLES } from '../shell/model.ts';

export const ROLE_NAME: Record<ShareRole, MessageKey> = { editor: 'roleEditor', commenter: 'roleCommenter', viewer: 'roleViewer' };
export const LINK_TITLE: Record<ShareRole, MessageKey> = { editor: 'linkEditor', commenter: 'linkCommenter', viewer: 'linkViewer' };
export const ROLE_NOTE: Record<ShareRole, MessageKey> = { editor: 'noteEditor', commenter: 'noteCommenter', viewer: 'noteViewer' };

/** What the parts do, given by the page that holds them. */
export interface ShareActions {
  /** The signed-in person's id on a site: a member `user:<id>` or the owner of that id is "(you)". */
  me: string | undefined;
  /** The link whose Copy link says Copied now (`which`). */
  copied: string | null;
  /** Copies a link (`which`: its key, for Copied). */
  copy(which: string, url: string): void;
  /** Changes the sharing, shown at once (people, general access); resolves `false` when it failed. */
  change(change: Omit<ShareRequest, 'id'>): Promise<boolean>;
  /** Changes the sharing, shown once answered (a link on or off, a link reset, a guest); resolves `false` when it failed. */
  send(change: Omit<ShareRequest, 'id'>): Promise<boolean>;
}

/** What the confirm box asks. */
export interface AskSpec {
  title: string;
  body: string;
  ok: string;
  run: () => void;
  /** The OK button is not a danger (a change, not a loss). */
  plain?: boolean;
  /** A second answer beside OK (the other of two ways to do it), not a danger. */
  alt?: { label: string; run: () => void };
}

/** What the menus and buttons tell the page that holds them, so Escape closes the top layer only. */
export interface Layers {
  /** A menu opened or closed (`reason`: Base UI's). */
  menu(id: string, open: boolean, reason?: string): void;
  ask(spec: AskSpec): void;
}

export const LayersContext = createContext<Layers>({ menu: () => {}, ask: (spec) => spec.run() });

/** One row of a panel menu: a label, a note under it, a tick for the current choice. */
export interface PanelMenuItem {
  key: string;
  label: string;
  sub?: string | undefined;
  checked?: boolean;
  disabled?: boolean;
  /** Why it is disabled: its tooltip, and read out. */
  reason?: string | undefined;
  danger?: boolean;
  run: () => void;
}

/**
 * A menu of the panel: under its trigger, its rows with notes.
 *
 * Base UI opens a menu on the mouse's press, in the next animation frame. A page that draws no frames (a tab behind
 * another, such as the Shell's while the site's sign-in page is open in the browser) never gets there, so the press
 * opened nothing while a key did. The click that ends a press opens it then, and the press's own opening, should it
 * come later, is passed over: it was done.
 */
export function PanelMenu({ trigger, items, align = 'end' }: { trigger: ReactElement<Record<string, unknown>>; items: PanelMenuItem[]; align?: 'start' | 'end' }) {
  const layers = useContext(LayersContext);
  const id = useId();
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  /** The press on the trigger that should open the menu, until its click; then the press the click opened it for. */
  const press = useRef<Event | null>(null);
  const done = useRef<Event | null>(null);
  useEffect(() => () => layers.menu(id, false), [layers, id]);
  const radio = items.some((item) => item.checked !== undefined);
  const change = (next: boolean, reason?: string): void => {
    setOpen(next);
    layers.menu(id, next, reason);
  };
  return (
    <BaseMenu.Root
      open={open}
      modal={false}
      onOpenChange={(next, details) => {
        // The opening of a press whose click opened the menu already (or that the person has closed since).
        if (next && details.event && details.event === done.current) return;
        change(next, details.reason);
      }}
    >
      <BaseMenu.Trigger
        render={trigger}
        onMouseDown={(event: ReactMouseEvent) => {
          press.current = event.button === 0 && !openRef.current ? event.nativeEvent : null;
        }}
        onClick={(event: ReactMouseEvent) => {
          const pressed = press.current;
          press.current = null;
          if (!pressed || event.detail === 0 || openRef.current) return;
          done.current = pressed;
          change(true, 'trigger-press');
        }}
      />
      <BaseMenu.Portal>
        <BaseMenu.Positioner side="bottom" align={align} sideOffset={6} collisionPadding={12} className="z-[1001]">
          <BaseMenu.Popup
            ref={watchPopupBack}
            data-share-menu=""
            className="max-h-[min(20rem,var(--available-height))] min-w-[200px] max-w-[min(340px,calc(100vw-24px))] overflow-y-auto rounded-xl bg-surface p-1.5 text-sm text-fg shadow-popup outline-none transition-opacity duration-100 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0"
          >
            {items.map((item) => (
              <BaseMenu.Item
                key={item.key}
                data-share-item={item.key}
                disabled={item.disabled}
                title={item.reason}
                onClick={item.run}
                {...(radio ? { role: 'menuitemradio', 'aria-checked': !!item.checked } : {})}
                className="flex w-full cursor-default select-none items-center gap-4 rounded-lg py-2 pl-3 pr-2.5 text-left outline-none data-[highlighted]:bg-hover data-[disabled]:opacity-45"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn('whitespace-pre-wrap break-words', item.danger && 'text-danger')}>{item.label}</span>
                  {item.sub ? <span className="break-words text-note text-fg-muted">{item.sub}</span> : null}
                  {item.reason ? <span className="sr-only">{item.reason}</span> : null}
                </span>
                {radio ? <span className="flex w-[18px] shrink-0 justify-center text-accent">{item.checked ? <Check className="size-4" /> : null}</span> : null}
              </BaseMenu.Item>
            ))}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

/** The confirm box, over the whole panel (or dialog: its nearest positioned box). */
export function Confirm({ spec, onDone }: { spec: AskSpec; onDone: (yes: boolean | 'alt') => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  // After the menu that asked hands focus back to its trigger.
  useEffect(() => {
    const frame = requestAnimationFrame(() => cancel.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label={spec.title}
      className="absolute inset-0 z-[2] grid place-items-center rounded-2xl bg-surface/85 p-5 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onDone(false);
      }}
    >
      <div className="max-h-full w-full min-w-0 max-w-[360px] overflow-y-auto rounded-xl bg-surface p-[18px] shadow-popup">
        <h3 className="m-0 mb-1.5 text-[15px] font-semibold [overflow-wrap:anywhere]">{spec.title}</h3>
        <p className="m-0 mb-4 text-fg-muted">{spec.body}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <PanelButton ref={cancel} data-ask-cancel="" onClick={() => onDone(false)}>
            {t('cancel')}
          </PanelButton>
          {spec.alt ? (
            <PanelButton data-ask-alt="" onClick={() => onDone('alt')}>
              {spec.alt.label}
            </PanelButton>
          ) : null}
          <PanelButton data-ask-ok="" variant={spec.plain ? 'primary' : 'danger'} onClick={() => onDone(true)}>
            {spec.ok}
          </PanelButton>
        </div>
      </div>
    </div>
  );
}

// ---- small parts ---------------------------------------------------------------------------------------------------

export function Label({ children }: { children: ReactNode }) {
  return <div className="mb-2 mt-4 text-note text-fg-muted">{children}</div>;
}

export function Circle({ children, dim }: { children: ReactNode; dim?: boolean }) {
  return <div className={cn('grid size-8 shrink-0 place-items-center rounded-full bg-line text-fg', dim && 'opacity-50')}>{children}</div>;
}

export const ROW = 'flex min-h-12 items-center gap-3 py-1';
/** A button of the Share dialogs: 28px high with text of the dialog's own size, or (`sm`) 24px beside a line of it. */
export const PanelButton = forwardRef<HTMLButtonElement, ButtonProps>(function PanelButton({ size = 'md', variant, className, ...rest }, ref) {
  return (
    <Button
      ref={ref}
      size={size}
      variant={variant}
      className={cn(size === 'sm' ? 'text-[13px]!' : 'text-sm!', variant === 'soft' && 'bg-hover!', (variant === 'soft' || variant === 'ghost') && 'hover:bg-line!', className)}
      {...rest}
    />
  );
});

/** A copy button's words: "Copied" in place of `icon` and the label for a moment, in a button that stays as wide. */
export function CopyWords({ copied, icon, children }: { copied: boolean; icon: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-grid items-center justify-items-center *:col-start-1 *:row-start-1">
      <span aria-hidden={copied || undefined} className={cn('inline-flex items-center gap-1', copied && 'invisible')}>
        {icon}
        {children}
      </span>
      {copied ? (
        <span data-copied="" className="inline-flex items-center gap-1">
          <Check className="size-4" />
          {t('copied')}
        </span>
      ) : null}
    </span>
  );
}

/** "Copy link", then "Copied" for a moment. */
export function CopyLinkButton({ which, url, share, label, primary }: { which: string; url: string; label?: string; primary?: boolean; share: Pick<ShareActions, 'copied' | 'copy'> }) {
  const copied = share.copied === which;
  return (
    <PanelButton variant={primary ? 'primary' : 'soft'} disabled={!url} onClick={() => share.copy(which, url)}>
      <CopyWords copied={copied} icon={<Link className="size-4" />}>
        {label ?? t('copyLink')}
      </CopyWords>
    </PanelButton>
  );
}

/**
 * A select-looking button that opens a panel menu: its value and a chevron. `wide` (a row's title) pulls the button
 * left by its own padding (`px-2.5`), so its value starts where the line under it does.
 */
export function selectTrigger(label: string, props: Record<string, unknown> = {}, wide = false): ReactElement<Record<string, unknown>> {
  return (
    <PanelButton
      variant="ghost"
      className={cn('gap-1.5 font-normal data-[popup-open]:bg-hover', wide && '-ml-2.5 max-w-full font-medium')}
      {...props}
    >
      <span className="truncate">{label}</span>
      <ChevronDown className="size-3.5 shrink-0 text-fg-muted" />
    </PanelButton>
  );
}

/**
 * The role picker beside general access: "Can view ▾", the roles of a {@link CopyPlan}, narrowest first. A role the
 * site does not offer is greyed with why; a paid one opens `upgrade`. Nothing while there is one role or none.
 */
export function RolePick({ plan, onPick, upgrade }: { plan: CopyPlan; onPick: (role: ShareRole) => void; upgrade?: ((url: string) => void) | undefined }) {
  const current = plan.role;
  if (!current || plan.choices.length < 2) return null;
  return (
    <PanelMenu
      trigger={selectTrigger(t(LINK_TITLE[current]), { 'aria-label': t('linkRole'), 'data-share-role': current })}
      items={plan.choices.map((choice): PanelMenuItem => {
        const upgradeUrl = choice.upgradeUrl && upgrade ? choice.upgradeUrl : null;
        return {
          key: choice.role,
          label: t(LINK_TITLE[choice.role]),
          sub: choice.usable
            ? choice.on
              ? t(ROLE_NOTE[choice.role])
              : t('linkOff')
            : [t(choice.reason ?? 'shareNotOffered'), upgradeUrl ? t('shareUpgrade') : ''].filter(Boolean).join(' · '),
          checked: choice.role === current,
          disabled: !choice.usable && !upgradeUrl,
          run: () => {
            if (choice.usable) onPick(choice.role);
            else if (upgradeUrl) upgrade?.(upgradeUrl);
          },
        };
      })}
    />
  );
}

/**
 * The ⋯ items for the link a {@link CopyPlan} copies: `address` (the address, for people who already have access)
 * while Copy link gives an invitation, and, where this panel changes the link (`send`), turning it off and resetting it
 * (asked first).
 */
export function linkItems({ plan, send, ask, address }: {
  plan: CopyPlan;
  send?: ShareActions['send'] | undefined;
  ask: Layers['ask'];
  address?: { label: string; run: () => void } | undefined;
}): PanelMenuItem[] {
  const role = plan.role;
  // Public "Can view" copies the address: there is no invitation to turn off.
  if (!role || plan.line === 'copyLinePublic') return [];
  const choice = plan.choices.find((one) => one.role === role);
  const items: PanelMenuItem[] = [];
  if (address) items.push({ key: 'address', label: address.label, sub: t('addressHint'), run: address.run });
  if (send && choice?.manage) {
    if (choice.on) items.push({ key: 'off', label: t('turnOffLink'), sub: t('turnOffNote'), run: () => void send({ links: { [role]: false } }) });
    items.push({
      key: 'reset',
      label: t('resetLink'),
      sub: t('resetNote'),
      danger: true,
      run: () =>
        ask({
          title: t('resetTitle', { role: t(LINK_TITLE[role]) }),
          body: t('resetBody'),
          ok: t('resetLink'),
          run: () => void send({ reset: [role] }),
        }),
    });
  }
  return items;
}

/** Turn on link: the footer's button while the picked role's link is off. */
export function TurnOnButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <PanelButton variant="primary" data-share-turn-on="" disabled={disabled} onClick={onClick}>
      {t('turnOnLink')}
    </PanelButton>
  );
}

/**
 * The panel's one Copy link, under general access: who the copied link lets in (`note` adds a line, such as signing in
 * first), a ⋯ menu of `menu`, and `button` (Copy link, or Turn on link while the picked role's link is off).
 * `children` go under it (a QR code).
 */
export function CopyFooter({ plan, button, menu, note, children }: { plan: CopyPlan; button: ReactNode; menu: PanelMenuItem[]; note?: string | undefined; children?: ReactNode }) {
  return (
    <section data-share-copy="" data-share-copy-role={plan.role ?? 'address'} className="mt-3 border-t border-line pt-3">
      <div className="flex min-h-9 items-center gap-2">
        <span data-share-copy-line="" className="min-w-0 flex-1 text-note text-fg-muted">
          {t(plan.line)}
          {note ? <span className="block">{note}</span> : null}
        </span>
        {menu.length ? (
          <PanelMenu items={menu} trigger={<IconButton label={t('more')} title={t('more')} noTooltip data-share-copy-more="" icon={<MoreHorizontal className="size-4" />} />} />
        ) : null}
        <span data-share-copy-button="" className="contents">
          {button}
        </span>
      </div>
      {children}
    </section>
  );
}

// ---- sharing on a site ----------------------------------------------------------------------------------------------

export const ACCESS_NAME: Record<GeneralAccess, MessageKey> = { restricted: 'accessRestricted', link: 'accessLink', public: 'accessPublic' };
export const ACCESS_NOTE: Record<GeneralAccess, MessageKey> = { restricted: 'accessRestrictedSub', link: 'accessLinkSub', public: 'accessPublicSub' };
export const ACCESS_ICON: Record<GeneralAccess, ReactNode> = {
  restricted: <Lock className="size-4" />,
  link: <Link className="size-4" />,
  public: <Globe className="size-4" />,
};

/** The owner on a site: their avatar, name and email, "(you)" when it is the person looking. */
export function CloudOwnerRow({ cloud, share }: { cloud: Pick<ShareCloudView, 'owner'>; share: Pick<ShareActions, 'me'> }) {
  const owner = cloud.owner;
  return (
    <div className={ROW} data-share-owner="">
      <Avatar id={owner.id} name={owner.name} avatar={owner.avatar} size={32} />
      <div className="min-w-0 flex-1">
        <div className="truncate">
          {owner.name}
          {share.me === owner.id ? <span className="text-fg-muted"> {t('you')}</span> : null}
        </div>
        {owner.email ? <div className="truncate text-note text-fg-muted">{owner.email}</div> : null}
      </div>
      <span className="inline-flex h-7 items-center px-2.5 text-fg-subtle">{t('owner')}</span>
    </div>
  );
}

/**
 * One person, address, domain or group something is shared with: their role menu and Remove access (`canManage`),
 * whose confirm box says `removeBody` (by default, that they lose access to the artifact). One of a kind the site does
 * not share with (`kinds`; by default every kind) is greyed, says so, and offers Remove only: the site keeps them and
 * gives them nothing.
 */
export function MemberRow({
  member,
  canManage,
  share,
  removeBody,
  kinds = ALL_PEOPLE_KINDS,
}: {
  member: CloudMember;
  canManage: boolean;
  share: Pick<ShareActions, 'me' | 'change'>;
  removeBody?: string;
  kinds?: readonly SitePeopleKind[];
}) {
  const layers = useContext(LayersContext);
  const label = member.kind === 'domain' ? t('memberDomain', { domain: member.label.replace(/^@/, '') }) : member.label;
  const provider = member.kind === 'group' ? member.provider : undefined;
  const name = provider ? `${label} (${provider})` : label;
  const off = memberOff(member, kinds) ?? (member.inactive ? 'inactiveGrant' : null);
  const sub = off ? t(off) : member.pending ? t('memberPending') : member.kind === 'group' ? t('memberGroup') : member.email && member.email !== member.label ? member.email : '';
  const picture =
    member.kind === 'domain' ? <Circle dim={!!off}><Building2 className="size-4" /></Circle>
    : member.kind === 'group' ? <Circle dim={!!off}><Users className="size-4" /></Circle>
    : <span className={cn((member.pending || off) && 'opacity-55 grayscale')}><Avatar id={member.id} name={member.label} avatar={member.avatar} size={32} /></span>;
  const remove = () =>
    layers.ask({
      title: t('removeTitle', { name }),
      body: removeBody ?? t('removeMemberBody'),
      ok: t('remove'),
      run: () => void share.change(memberRoleRequest(member.id, null)),
    });
  return (
    <div className={ROW} data-share-member={member.id} data-share-member-off={off ? 'true' : undefined}>
      {picture}
      <div className={cn('min-w-0 flex-1', off && 'text-fg-muted')}>
        <div title={name} className={cn('truncate', off && 'line-through decoration-fg-subtle')}>
          {label}
          {share.me && member.id === `user:${share.me}` ? <span className="text-fg-muted"> {t('you')}</span> : null}
        </div>
        {sub ? <div className={cn('text-note', off ? 'break-words text-warning' : 'truncate text-fg-muted')} data-share-member-sub="">{provider ? `${sub} · ${provider}` : sub}</div> : null}
      </div>
      {off && canManage ? (
        <IconButton label={t('removeGuest', { name })} title={t('remove')} noTooltip icon={<Trash2 className="size-4" />} data-share-member-remove={member.id} onClick={remove} />
      ) : off ? null : canManage ? (
        <PanelMenu
          trigger={selectTrigger(t(ROLE_NAME[member.role]), { 'aria-label': t('changeRole', { name }) })}
          items={[
            ...ROLES.map((role) => ({
              key: role,
              label: t(ROLE_NAME[role]),
              sub: t(ROLE_NOTE[role]),
              checked: role === member.role,
              run: () => {
                if (role !== member.role) void share.change(memberRoleRequest(member.id, role));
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
        <span className="inline-flex h-7 items-center px-2.5 text-fg-subtle">{t(ROLE_NAME[member.role])}</span>
      )}
    </div>
  );
}

/**
 * Someone who came in through a link: their initials, online or when last seen (or that their link is off), their role
 * (a menu of the roles whose link is on, with `links` and `pick`; else as words), and Remove, which asks first and says
 * `removeBody`.
 */
export function GuestRow({
  guest,
  remove,
  removeBody,
  links,
  pick,
}: {
  guest: ShareGuest;
  remove: () => void;
  removeBody: string;
  links?: ShareView['links'];
  pick?: (role: ShareRole) => void;
}) {
  const layers = useContext(LayersContext);
  const status = guest.online ? t('online') : guest.active ? t('seenAgo', { when: ago(guest.seen ?? guest.joined) }) : t('guestPaused');
  return (
    <div className={ROW} data-share-guest={guest.id}>
      <div
        className={cn('relative grid size-8 shrink-0 place-items-center rounded-full text-[13px] font-semibold text-white', !guest.active && 'opacity-55 grayscale')}
        style={{ background: avatarColor(guest.id) }}
      >
        {initials(guest.name)}
        {guest.online ? <span aria-hidden className="absolute -bottom-px -right-px size-2.5 rounded-full border-2 border-surface bg-success" /> : null}
      </div>
      <div className={cn('min-w-0 flex-1', !guest.active && 'opacity-70')}>
        <div className="truncate">{guest.name}</div>
        <div className={cn('truncate text-note', guest.online ? 'text-success' : 'text-fg-muted')}>{status}</div>
      </div>
      {links && pick ? (
        <PanelMenu
          trigger={selectTrigger(t(ROLE_NAME[guest.role]), { 'aria-label': t('changeRole', { name: guest.name }) })}
          items={ROLES.map((role) => {
            const on = !!links[role]?.on;
            return {
              key: role,
              label: t(ROLE_NAME[role]),
              ...(on ? {} : { sub: t('roleLinkOff') }),
              checked: role === guest.role,
              disabled: !on,
              run: () => {
                if (role !== guest.role) pick(role);
              },
            };
          })}
        />
      ) : (
        <span className="inline-flex h-7 items-center px-2.5 text-fg-subtle">{t(ROLE_NAME[guest.role])}</span>
      )}
      <IconButton
        label={t('removeGuest', { name: guest.name })}
        title={t('remove')}
        noTooltip
        icon={<Trash2 className="size-4" />}
        data-share-guest-remove={guest.id}
        onClick={() => layers.ask({ title: t('removeTitle', { name: guest.name }), body: removeBody, ok: t('remove'), run: remove })}
      />
    </div>
  );
}

/** A group is picked by its exact id. Choosing it never changes sharing until the person presses Add. */
function AddGroup({ groups, roles, share }: {
  groups: NonNullable<ShareCloudView['groups']>;
  roles: readonly ShareRole[];
  share: Pick<ShareActions, 'change'>;
}) {
  const defaultRole = roles.includes('viewer') ? 'viewer' : roles[0] ?? 'viewer';
  const [id, setId] = useState('');
  const [role, setRole] = useState<ShareRole>(defaultRole);
  const [busy, setBusy] = useState(false);
  const picked = groups.find((group) => group.id === id);
  const add = async () => {
    if (!picked || busy) return;
    setBusy(true);
    if (await share.change(memberRoleRequest(picked.id, role))) setId('');
    setBusy(false);
  };
  return (
    <div className="mt-2 flex items-center gap-1.5" data-share-add-group="">
      <PanelMenu
        align="start"
        trigger={
          <PanelButton variant="ghost" disabled={busy} className="min-w-0 max-w-full shrink gap-1.5 px-2 font-normal data-[popup-open]:bg-hover">
            <Users className="size-4 shrink-0 text-fg-muted" />
            {picked ? (
              <span className="flex min-w-0 flex-col text-left leading-tight" title={`${picked.label} (${picked.provider})`}>
                <span className="truncate">{picked.label}</span>
                <span className="truncate text-note text-fg-muted">{picked.provider}</span>
              </span>
            ) : <span className="truncate">{t('chooseGroup')}</span>}
            <ChevronDown className="size-3.5 shrink-0 text-fg-muted" />
          </PanelButton>
        }
        items={groups.map((group) => ({
          key: group.id,
          label: group.label,
          sub: group.provider,
          checked: group.id === id,
          run: () => {
            if (group.id !== id) setRole(defaultRole);
            setId(group.id);
          },
        }))}
      />
      {picked && <>
        <div className="ml-auto">
          <PanelMenu
            trigger={selectTrigger(t(ROLE_NAME[role]), { 'aria-label': t('groupRole'), disabled: busy })}
            items={roles.map((r) => ({ key: r, label: t(ROLE_NAME[r]), sub: t(ROLE_NOTE[r]), checked: r === role, run: () => setRole(r) }))}
          />
        </div>
        <PanelButton variant="primary" disabled={busy} onClick={() => void add()}>{t('add')}</PanelButton>
      </>}
    </div>
  );
}

/** Keep typed addresses and domains separate from group names, which may contain spaces and punctuation. */
export function AddPeople({ share, cloud, roles = ROLES, kinds = ALL_PEOPLE_KINDS }: {
  share: Pick<ShareActions, 'change'>;
  cloud: Pick<ShareCloudView, 'groups' | 'members'>;
  roles?: readonly ShareRole[];
  kinds?: readonly SitePeopleKind[];
}) {
  const direct = new Set(cloud.members.map((member) => member.id));
  const groups = kinds.includes('group') ? cloud.groups?.filter((group) => !direct.has(group.id)) : undefined;
  const picker = groups?.length ? <AddGroup groups={groups} roles={roles} share={share} /> : null;
  if (fieldKinds(kinds) === 'none') {
    return picker ?? (
      <p data-share-people-none="" className="mb-0 mt-3 text-note text-fg-muted">
        {t(kinds.includes('group') ? 'noGroupsToAdd' : 'peopleNone')}
      </p>
    );
  }
  return <>
    <AddAddresses share={share} roles={roles} kinds={kinds} hint={!picker} />
    {picker}
  </>;
}

function AddAddresses({ share, roles, kinds, hint }: { share: Pick<ShareActions, 'change'>; roles: readonly ShareRole[]; kinds: readonly SitePeopleKind[]; hint: boolean }) {
  const [text, setText] = useState('');
  const [role, setRole] = useState<ShareRole>(roles[0] ?? 'viewer');
  const [invalid, setInvalid] = useState('');
  const [busy, setBusy] = useState(false);
  const field = fieldKinds(kinds);
  const words = peopleFieldWords(field);
  const submit = async (): Promise<void> => {
    const { members, invalid: bad, refused } = parseMembers(text, kinds);
    if (bad.length) return setInvalid(t(words.invalid, { entries: bad.join(', ') }));
    if (refused.length) return setInvalid(t(words.refused, { entries: refused.join(', ') }));
    if (!members.length || busy) return;
    setInvalid('');
    setBusy(true);
    const ok = await share.change(addMembersRequest(members, role));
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
          className="h-7 min-w-0 flex-1 text-sm!"
          onChange={(event) => {
            setText(event.target.value);
            if (invalid) setInvalid('');
          }}
        />
        <PanelMenu
          trigger={selectTrigger(t(ROLE_NAME[role]), { 'aria-label': t('roleFor') })}
          items={roles.map((r) => ({ key: r, label: t(ROLE_NAME[r]), sub: t(ROLE_NOTE[r]), checked: r === role, run: () => setRole(r) }))}
        />
        <PanelButton type="submit" variant="primary" disabled={busy || !text.trim()}>
          {t('add')}
        </PanelButton>
      </div>
      {invalid ? (
        <div role="alert" data-share-add-error="" className="mt-1.5 text-note text-danger">
          {invalid}
        </div>
      ) : hint && words.hint ? (
        <div data-share-add-hint="" className="mt-1.5 text-note text-fg-muted">
          {t(words.hint)}
        </div>
      ) : null}
    </form>
  );
}

/**
 * General access on a site: the choices `options` (an artifact: Restricted, anyone with the link, or public as a
 * viewer; a folder: the first two), each with its name and note (`names`, `notes`: other words for some, such as
 * "Anyone signed in with the link" on a site whose links need a signed-in person). `canManage`: false shows it as words
 * only. `aside` goes at the row's end: the role picker.
 */
export function CloudAccess({
  access,
  options,
  share,
  canManage = true,
  names = {},
  notes = {},
  aside,
}: {
  access: GeneralAccess;
  options: readonly GeneralAccess[];
  share: Pick<ShareActions, 'change'>;
  canManage?: boolean;
  names?: Partial<Record<GeneralAccess, MessageKey>>;
  notes?: Partial<Record<GeneralAccess, MessageKey>>;
  aside?: ReactNode;
}) {
  const note = (option: GeneralAccess): string => t(notes[option] ?? ACCESS_NOTE[option]);
  const name = (option: GeneralAccess): string => t(names[option] ?? ACCESS_NAME[option]);
  return (
    <div className={cn(ROW, 'items-start')} data-share-access={access}>
      <Circle>{ACCESS_ICON[access]}</Circle>
      <div className="min-w-0 flex-1 pt-0.5">
        {canManage ? (
          <PanelMenu
            align="start"
            trigger={selectTrigger(name(access), { 'aria-label': t('generalAccess') }, true)}
            items={options.map((option) => ({
              key: option,
              label: name(option),
              sub: note(option),
              checked: option === access,
              run: () => {
                if (option !== access) void share.change(accessRequest(option));
              },
            }))}
          />
        ) : (
          <div className="flex min-h-7 items-center font-medium">{name(access)}</div>
        )}
        <div className="break-words text-note text-fg-muted">{note(access)}</div>
      </div>
      {aside ? <div className="shrink-0">{aside}</div> : null}
    </div>
  );
}
