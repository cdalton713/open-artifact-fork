/**
 * The Share panel's small parts, used by every card and block: the layers over the panel (its menus and its confirm
 * box, so Escape closes the top one only), a menu with notes, the copy button, a row's circle, a section's label.
 */

import { Menu as BaseMenu } from '@base-ui/react/menu';
import type { GeneralAccess, ShareRole } from '@openartifactsai/protocol';
import { Check, ChevronDown, Eye, Globe, Link, Lock, MessageCircle, Pencil } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactElement, type ReactNode } from 'react';
import { Button, SwitchInput, cn } from '@openartifactsai/ui';
import { t, type MessageKey } from '../../../lib/i18n.ts';
import type { Said } from '../../../lib/publish.ts';
import { copyShareLink } from '../../actions.ts';
import { openExternal } from '../../bridge.ts';
import { useShell } from '../../store.ts';

export const ROLE_NAME: Record<ShareRole, MessageKey> = { editor: 'roleEditor', commenter: 'roleCommenter', viewer: 'roleViewer' };
export const LINK_TITLE: Record<ShareRole, MessageKey> = { editor: 'linkEditor', commenter: 'linkCommenter', viewer: 'linkViewer' };
export const ROLE_NOTE: Record<ShareRole, MessageKey> = { editor: 'noteEditor', commenter: 'noteCommenter', viewer: 'noteViewer' };
export const ROLE_ICON: Record<ShareRole, ReactNode> = {
  editor: <Pencil className="size-4" />,
  commenter: <MessageCircle className="size-4" />,
  viewer: <Eye className="size-4" />,
};

export const ACCESS_NAME: Record<GeneralAccess, MessageKey> = { restricted: 'accessRestricted', link: 'accessLink', public: 'accessPublic' };
export const ACCESS_NOTE: Record<GeneralAccess, MessageKey> = { restricted: 'accessRestrictedSub', link: 'accessLinkSub', public: 'accessPublicSub' };
export const ACCESS_ICON: Record<GeneralAccess, ReactNode> = {
  restricted: <Lock className="size-4" />,
  link: <Link className="size-4" />,
  public: <Globe className="size-4" />,
};

/** A message key and its values, as text. */
export const said = (what: Said): string => t(what.key, what.vars);

/** Opens an address outside the Shell (the declared host's way, else a new tab). */
export const openTab = (url: string): void => openExternal(url);

// ---- layers over the panel: menus and the confirm box ----------------------------------------------------------------

/** A confirm box over the panel. */
export interface AskSpec {
  title: string;
  body: string;
  ok: string;
  run: () => void;
  /** The OK button is not a danger (a change, not a loss). */
  plain?: boolean;
  /** A second answer beside OK (a choice between two ways of doing it), not a danger. */
  alt?: { label: string; run: () => void };
}

/** What the panel's menus and buttons tell the panel, so Escape closes the top layer only. */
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
  sub?: string;
  checked?: boolean;
  disabled?: boolean;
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
            data-share-menu=""
            className="min-w-[200px] max-w-[min(340px,calc(100vw-24px))] rounded-xl bg-surface p-1.5 text-[13px] text-fg shadow-popup outline-none transition-opacity duration-100 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0"
          >
            {items.map((item) => (
              <BaseMenu.Item
                key={item.key}
                disabled={item.disabled}
                onClick={item.run}
                {...(radio ? { role: 'menuitemradio', 'aria-checked': !!item.checked } : {})}
                className="flex w-full cursor-default select-none items-center gap-4 rounded-lg py-2 pl-3 pr-2.5 text-left outline-none data-[highlighted]:bg-hover data-[disabled]:opacity-45"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={cn('truncate', item.danger && 'text-danger')}>{item.label}</span>
                  {item.sub ? <span className="text-xs text-fg-muted">{item.sub}</span> : null}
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

/** The confirm box, over the whole panel. */
export function AskBox({ spec, onDone }: { spec: AskSpec; onDone: (yes: boolean | 'alt') => void }) {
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
      <div className="w-full max-w-[360px] rounded-xl bg-surface p-[18px] shadow-popup">
        <h3 className="m-0 mb-1.5 text-[15px] font-semibold">{spec.title}</h3>
        <p className="m-0 mb-4 text-fg-muted">{spec.body}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button ref={cancel} size="lg" data-ask-cancel="" onClick={() => onDone(false)}>
            {t('cancel')}
          </Button>
          {spec.alt ? (
            <Button size="lg" data-ask-alt="" onClick={() => onDone('alt')}>
              {spec.alt.label}
            </Button>
          ) : null}
          <Button size="lg" data-ask-ok="" variant={spec.plain ? 'primary' : 'danger'} onClick={() => onDone(true)}>
            {spec.ok}
          </Button>
        </div>
      </div>
    </div>
  );
}

// ---- small parts ---------------------------------------------------------------------------------------------------

export function Label({ children }: { children: ReactNode }) {
  return <div className="mb-2 mt-[18px] text-[13px] text-fg-muted">{children}</div>;
}

export function Circle({ children, dim }: { children: ReactNode; dim?: boolean }) {
  return <div className={cn('grid size-9 shrink-0 place-items-center rounded-full bg-surface-2 text-fg', dim && 'opacity-50')}>{children}</div>;
}

export const ROW = 'flex min-h-12 items-center gap-3 py-1';
export const PILL = 'border-transparent bg-surface-2 px-3 text-[13px] hover:bg-hover';

/**
 * "Copy link", then "Copied" in green for a moment. `which` names the button (a role's name for this network's links,
 * which opens it to the network when it is not yet). `onCopy` replaces the plain copy.
 */
export function CopyButton({ which, url, onCopy }: { which: string; url: string; onCopy?: () => void }) {
  const copied = useShell((state) => state.share.copied === which);
  return (
    <Button
      size="lg"
      variant="ghost"
      icon={copied ? <Check className="size-3.5" /> : <Link className="size-3.5" />}
      className={cn(PILL, copied && 'text-success')}
      disabled={!url}
      onClick={() => (onCopy ? onCopy() : void copyShareLink(which, url))}
    >
      {copied ? t('copied') : t('copyLink')}
    </Button>
  );
}

/** A select-looking button that opens a panel menu: its value and a chevron. */
export function selectTrigger(label: string, props: Record<string, unknown> = {}, wide = false): ReactElement<Record<string, unknown>> {
  return (
    <Button
      size="lg"
      variant="ghost"
      className={cn('gap-1.5 px-2.5 font-normal data-[popup-open]:bg-hover', wide && '-ml-2.5 max-w-full font-medium')}
      {...props}
    >
      <span className="truncate">{label}</span>
      <ChevronDown className="size-3.5 shrink-0 text-fg-muted" />
    </Button>
  );
}

/** One on/off setting, off while a change runs; `which` names it for tests and styles. */
export function SettingSwitch({ label, hint, checked, disabled, onChange, which }: { label: string; hint?: string | undefined; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void; which: string }) {
  return (
    <div data-share-setting={which} data-on={checked ? 'true' : 'false'}>
      <label className="flex min-h-9 cursor-default items-center gap-3 py-1">
        <span className="min-w-0 flex-1">{label}</span>
        <SwitchInput checked={checked} disabled={disabled} aria-label={label} onChange={onChange} />
      </label>
      {hint ? <div className="-mt-1 mb-1 text-xs text-fg-muted">{hint}</div> : null}
    </div>
  );
}

/** A link that opens outside the Shell. */
export function OutLink({ href, children, ...data }: { href: string; children: ReactNode } & Record<`data-${string}`, string>) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener"
      className="text-accent hover:underline"
      {...data}
      onClick={(event) => {
        event.preventDefault();
        openTab(href);
      }}
    >
      {children}
    </a>
  );
}
