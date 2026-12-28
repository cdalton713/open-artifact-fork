import { Menu as BaseMenu } from '@base-ui/react/menu';
import type { BaseUIEvent } from '@base-ui/react/types';
import { Check, ChevronRight } from 'lucide-react';
import { createContext, useContext, useId, useMemo, useState, type KeyboardEvent, type ReactElement, type ReactNode, type WheelEvent } from 'react';
import { flushSync } from 'react-dom';
import { swallowFollowUpClicks } from './clicks.ts';
import { cn } from './cn.ts';
import { useEscapeHandoffRef } from './escape-to-popup.ts';
import { chordAriaKeys, chordLabel, chordSpoken, holdChord, menuTakesChord, onApplePlatform, type KeyChord } from './key-chord.ts';
import { createMenuLanding } from './menu-landing.ts';
import { MENU_SHORTCUT_ATTRIBUTE, MENU_TREE_ATTRIBUTE, pressMenuShortcut } from './menu-shortcuts.ts';
import { preventRepeatedActivation } from './keys.ts';

/** Shared popup look of menus, popovers and selects. */
export const POPUP_CLASS =
  'rounded-lg bg-surface p-1 text-[13px] text-fg shadow-popup outline-none origin-[var(--transform-origin)] transition-[opacity,transform] duration-100 data-[starting-style]:opacity-0 data-[starting-style]:scale-95 data-[ending-style]:opacity-0';

/** A popup that scrolls what does not fit; its height is the caller's. */
export const SCROLLING_POPUP =
  'overflow-y-auto overscroll-contain [scrollbar-width:thin] [scrollbar-color:color-mix(in_srgb,var(--color-fg)_22%,transparent)_transparent]';

/** Shared look of a menu's rows. */
export const MENU_ITEM_CLASS =
  'flex h-7 min-w-40 cursor-default select-none items-center gap-2 rounded-md px-2 outline-none data-[highlighted]:bg-hover data-[disabled]:opacity-40';
/** A row with a check mark, or with a note under its name: it takes more than one line, the mark stays by the first. */
const CHECK_ITEM_CLASS =
  'flex min-h-7 min-w-40 cursor-default select-none items-start gap-2 rounded-md px-2 py-1 leading-5 outline-none data-[highlighted]:bg-hover data-[disabled]:opacity-40';

const MenuTreeContext = createContext<string | null>(null);

/** The props of a menu popup that acts on its rows' chords. */
export interface MenuShortcutPopupProps {
  [MENU_TREE_ATTRIBUTE]: string;
  onKeyDown: (event: BaseUIEvent<KeyboardEvent<HTMLDivElement>>) => void;
}

/** The props a menu popup takes to act on its rows' chords; a submenu joins the tree of the menu it opens from. */
export function useMenuShortcutPopup(): { tree: string; popupProps: MenuShortcutPopupProps } {
  const parent = useContext(MenuTreeContext);
  const own = useId();
  const tree = parent ?? own;
  return {
    tree,
    popupProps: {
      [MENU_TREE_ATTRIBUTE]: tree,
      onKeyDown: (event) => pressMenuShortcut(event, flushSync),
    },
  };
}

/** Provides a menu tree's id to its submenus. */
export const MenuTreeProvider = MenuTreeContext.Provider;

/**
 * The chord parts of a menu row: the shown label (hidden from screen readers, which read the chord's words instead),
 * `aria-keyshortcuts`, and the mark that lets the open menu press the row.
 */
export function menuChordParts(keys: KeyChord | undefined, hintOnly = false): { label: string; spoken: string; rowProps: Record<string, string> } | null {
  if (keys === undefined) return null;
  const apple = onApplePlatform();
  const rowProps: Record<string, string> = { 'aria-keyshortcuts': chordAriaKeys(keys, apple) };
  if (!hintOnly && menuTakesChord(holdChord(keys, apple), apple)) rowProps[MENU_SHORTCUT_ATTRIBUTE] = '';
  return { label: chordLabel(keys, apple), spoken: chordSpoken(keys, apple), rowProps };
}

/** Props of {@link Menu}. */
export interface MenuProps {
  /** The element that opens the menu (rendered via Base UI's `render`). */
  trigger: ReactElement<Record<string, unknown>>;
  children: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Restore the text selection in an editor instead of focusing the trigger. */
  finalFocus?: BaseMenu.Popup.Props['finalFocus'];
  /**
   * Whether the open menu holds the page (outside clicks and scrolling blocked, focus kept in it). Left out: as a
   * menu does by default.
   */
  modal?: boolean;
  /**
   * A point in the viewport (px) to open at, as a menu opened by a right-click does, or with a size the box to open
   * beside (a button in a framed page); left out: by the trigger.
   */
  at?: { x: number; y: number; width?: number; height?: number };
  /** A wheel turned over the open menu. */
  onPopupWheel?: (event: WheelEvent<HTMLDivElement>) => void;
  /** Keeps a long menu in the window: it scrolls where it does not fit. */
  scrolls?: boolean;
}

/** The spot or box at `at`, for the menu to open from. */
function pointAnchor(at: { x: number; y: number; width: number; height: number }): { getBoundingClientRect: () => DOMRect } {
  return { getBoundingClientRect: () => new DOMRect(at.x, at.y, at.width, at.height) };
}

/**
 * A dropdown menu. Base UI gives it keyboard navigation and typeahead (a
 * Space typed mid-search is part of the search). A held Enter or Space
 * presses the trigger and each row once.
 */
export function Menu({ trigger, children, side = 'bottom', align = 'start', open, onOpenChange, finalFocus, modal, at, onPopupWheel, scrolls = false }: MenuProps) {
  const handoffRef = useEscapeHandoffRef();
  const { tree, popupProps } = useMenuShortcutPopup();
  const x = at?.x;
  const y = at?.y;
  const width = at?.width ?? 0;
  const height = at?.height ?? 0;
  const anchor = useMemo(() => (x === undefined || y === undefined ? undefined : pointAnchor({ x, y, width, height })), [x, y, width, height]);
  const [landing] = useState(createMenuLanding);
  return (
    <BaseMenu.Root
      open={open}
      onOpenChange={(next, details) => {
        landing.opened(next, details.event);
        onOpenChange?.(next);
      }}
      {...(modal === undefined ? {} : { modal })}
    >
      <BaseMenu.Trigger render={trigger} onKeyDown={preventRepeatedActivation} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner side={side} align={align} sideOffset={anchor === undefined ? 6 : 2} className="z-[1000]" {...(anchor === undefined ? {} : { anchor })}>
          <BaseMenu.Popup
            ref={handoffRef}
            finalFocus={finalFocus}
            className={scrolls ? cn(POPUP_CLASS, SCROLLING_POPUP, 'max-h-[var(--available-height)]') : POPUP_CLASS}
            {...popupProps}
            onFocus={(event) => landing.focused(event.currentTarget, event.target, event.relatedTarget)}
            {...(onPopupWheel === undefined ? {} : { onWheel: onPopupWheel })}
          >
            <MenuTreeProvider value={tree}>{children}</MenuTreeProvider>
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

/** Props of {@link MenuItem}. */
export interface MenuItemProps {
  children: ReactNode;
  onSelect?: () => void;
  icon?: ReactNode;
  /** Text shown at the end of the row (display only). */
  shortcut?: string;
  /** The row's key chord: shown at the end of the row, announced, and pressed while the menu is open. */
  keys?: KeyChord;
  /** Shows and announces `keys` without the open menu acting on them: the key goes where the focus was. */
  hintOnly?: boolean;
  disabled?: boolean;
  danger?: boolean;
  /** Shown on hover: why a disabled row is unavailable, for one. */
  title?: string;
  /** Read after the row's name and never shown: why a disabled row is unavailable, for one. */
  description?: string;
  /** The menu stays open and the row keeps focus, for an action pressed several times in a row. */
  stays?: boolean;
  /** The one picked last: marked as current. */
  current?: boolean;
  /** `data-*` attributes it carries. */
  data?: Readonly<Record<`data-${string}`, string>>;
  /** What it means, in small under its name. */
  note?: string;
}

/** A row's icon, beside the first line of a name with a note. */
const rowIcon = (icon: ReactNode, note: string | undefined) => <span className={cn('flex items-center justify-center text-fg-muted', note ? 'h-5 w-4 shrink-0' : 'size-4')}>{icon}</span>;
/** A row's name, and the note under it. */
const rowName = (name: ReactNode, note: string | undefined) => (
  <span className={cn('min-w-0 flex-1', note && 'max-w-64')}>
    {name}
    {note ? <span className="block text-xs leading-4 text-fg-muted">{note}</span> : null}
  </span>
);

/** One action row. The rest of a double click on it does not reach what the closed menu uncovers. */
export function MenuItem({ children, onSelect, icon, shortcut, keys, hintOnly, disabled, danger, title, description, stays = false, current, data, note }: MenuItemProps) {
  const chord = menuChordParts(keys, hintOnly);
  return (
    <BaseMenu.Item
      className={cn(note ? CHECK_ITEM_CLASS : MENU_ITEM_CLASS, danger && 'text-danger', current && 'bg-accent-soft')}
      disabled={disabled}
      title={title}
      aria-description={description}
      closeOnClick={!stays}
      onClick={(event) => {
        const row = event.currentTarget;
        if (!stays) swallowFollowUpClicks(event.nativeEvent);
        onSelect?.();
        if (stays) row.focus({ preventScroll: true });
      }}
      onKeyDown={preventRepeatedActivation}
      aria-current={current || undefined}
      {...data}
      {...chord?.rowProps}
    >
      {rowIcon(icon, note)}
      {rowName(children, note)}
      {chord ? (
        <span className="ml-4 text-xs text-fg-subtle">
          <span aria-hidden="true">{chord.label}</span>
          <span className="sr-only">{chord.spoken}</span>
        </span>
      ) : shortcut ? (
        <span className="ml-4 text-xs text-fg-subtle">{shortcut}</span>
      ) : null}
    </BaseMenu.Item>
  );
}

/** Props of {@link MenuGrid}. */
export interface MenuGridProps {
  /** What the grid holds, read out as its name. */
  label: string;
  /** Items in a row. */
  across?: number;
  children: ReactNode;
}

/** Icon items laid out as a grid inside a menu. */
export function MenuGrid({ label, across = 4, children }: MenuGridProps) {
  return (
    <BaseMenu.Group aria-label={label} className="grid gap-0.5 p-0.5" style={{ gridTemplateColumns: `repeat(${across}, 2rem)` }}>
      {children}
    </BaseMenu.Group>
  );
}

/** Props of {@link MenuGridItem}. */
export interface MenuGridItemProps {
  /** Its name, read out and shown on hover. */
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  /** The one picked last: drawn pressed. */
  current?: boolean;
  /** Its key, shown with the name on hover. */
  shortcut?: string;
  /** `data-*` attributes it carries. */
  data?: Readonly<Record<`data-${string}`, string>>;
}

/** One icon item of a {@link MenuGrid}. */
export function MenuGridItem({ label, icon, onSelect, current = false, shortcut, data }: MenuGridItemProps) {
  return (
    <BaseMenu.Item
      aria-label={label}
      title={shortcut === undefined ? label : `${label} (${shortcut})`}
      aria-keyshortcuts={shortcut}
      aria-current={current || undefined}
      className="flex size-8 cursor-default select-none items-center justify-center rounded-md text-fg-muted outline-none data-[highlighted]:bg-hover aria-[current=true]:bg-accent-soft aria-[current=true]:text-fg [&_svg]:size-4"
      onClick={(event) => {
        swallowFollowUpClicks(event.nativeEvent);
        onSelect();
      }}
      onKeyDown={preventRepeatedActivation}
      {...data}
    >
      {icon}
    </BaseMenu.Item>
  );
}

/** Props of {@link MenuLinkItem}. */
export interface MenuLinkItemProps {
  children: ReactNode;
  href: string;
  icon?: ReactNode;
  /** Where it opens; `_blank` for a new tab. */
  target?: string;
  /** The link's `rel` (e.g. `noopener noreferrer nofollow` for another site's address). */
  rel?: string;
  /** What it means, in small under its name. */
  note?: string;
}

/** One row that is a link (an `<a>`: it opens, middle-clicks and copies as a link does). The menu closes on it. */
export function MenuLinkItem({ children, href, icon, target, rel, note }: MenuLinkItemProps) {
  return (
    <BaseMenu.LinkItem className={note ? CHECK_ITEM_CLASS : MENU_ITEM_CLASS} href={href} target={target} rel={rel} closeOnClick>
      {rowIcon(icon, note)}
      {rowName(children, note)}
    </BaseMenu.LinkItem>
  );
}

/** A toggle row with a check mark. */
export function MenuCheckboxItem({
  children,
  checked,
  onCheckedChange,
  closeOnClick = false,
  disabled,
}: {
  children: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Close the menu on click (for a pick among options rather than a toggle). */
  closeOnClick?: boolean;
  disabled?: boolean;
}) {
  return (
    <BaseMenu.CheckboxItem className={CHECK_ITEM_CLASS} checked={checked} closeOnClick={closeOnClick} disabled={disabled} onCheckedChange={(next) => onCheckedChange(next)} onKeyDown={preventRepeatedActivation}>
      <span className="flex h-5 w-4 shrink-0 items-center justify-center">
        <BaseMenu.CheckboxItemIndicator>
          <Check className="size-3.5" />
        </BaseMenu.CheckboxItemIndicator>
      </span>
      <span className="line-clamp-2 min-w-0 flex-1 break-words">{children}</span>
    </BaseMenu.CheckboxItem>
  );
}

/** A set of rows of which one is picked; `onValueChange` gets the picked row's value. */
export function MenuRadioGroup<Value extends string>({
  value,
  onValueChange,
  children,
  label,
}: {
  value: Value;
  onValueChange: (value: Value) => void;
  children: ReactNode;
  label?: string;
}) {
  return (
    <BaseMenu.RadioGroup value={value} onValueChange={(next: Value) => onValueChange(next)} {...(label === undefined ? {} : { 'aria-label': label })}>
      {children}
    </BaseMenu.RadioGroup>
  );
}

/** One pick of a {@link MenuRadioGroup}, with a check mark when it is the picked one. Closes the menu when chosen. */
export function MenuRadioItem({ children, value, disabled, disabledReason, wrap }: {
  children: ReactNode;
  value: string;
  disabled?: boolean;
  disabledReason?: string;
  /** Allow an option with its own description to take more than two lines. */
  wrap?: boolean;
}) {
  return (
    <BaseMenu.RadioItem
      className={CHECK_ITEM_CLASS}
      value={value}
      disabled={disabled}
      title={disabled ? disabledReason : undefined}
      aria-description={disabled ? disabledReason : undefined}
      closeOnClick
      onKeyDown={preventRepeatedActivation}
    >
      <span className="flex h-5 w-4 shrink-0 items-center justify-center">
        <BaseMenu.RadioItemIndicator>
          <Check className="size-3.5" />
        </BaseMenu.RadioItemIndicator>
      </span>
      <span className={wrap ? 'min-w-0 flex-1 break-words' : 'line-clamp-2 min-w-0 flex-1 break-words'}>{children}</span>
    </BaseMenu.RadioItem>
  );
}

/**
 * One pick of a {@link MenuRadioGroup} with a line about it (`note`) under its name: its icon first, the check mark at
 * the end. Closes the menu when chosen.
 */
export function MenuChoiceItem({ children, value, note, icon, data }: {
  children: ReactNode;
  value: string;
  note?: string;
  icon?: ReactNode;
  /** `data-*` attributes it carries. */
  data?: Readonly<Record<`data-${string}`, string>>;
}) {
  return (
    <BaseMenu.RadioItem
      className="flex min-h-8 cursor-default select-none items-center gap-2 rounded-md px-2 py-1 leading-[18px] outline-none data-[checked]:bg-accent-soft data-[highlighted]:bg-hover"
      value={value}
      closeOnClick
      onClick={(event) => swallowFollowUpClicks(event.nativeEvent)}
      onKeyDown={preventRepeatedActivation}
      {...data}
    >
      {icon ? <span className="flex size-4 shrink-0 items-center justify-center text-fg-muted">{icon}</span> : null}
      <span className="min-w-0 flex-1">
        <span className="block truncate" dir="auto">{children}</span>
        {note ? <span className="block truncate text-xs leading-4 text-fg-muted" dir="auto">{note}</span> : null}
      </span>
      <BaseMenu.RadioItemIndicator>
        <Check className="size-3.5 shrink-0 text-accent" />
      </BaseMenu.RadioItemIndicator>
    </BaseMenu.RadioItem>
  );
}

/** Rows under a heading that names them. */
export function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <BaseMenu.Group>
      <BaseMenu.GroupLabel className="px-2 pb-0.5 pt-2 text-xs font-medium text-fg-muted">{label}</BaseMenu.GroupLabel>
      {children}
    </BaseMenu.Group>
  );
}

/**
 * An on/off row: its label (a `description` under it), then a switch that shows the state (the row itself is the
 * checkbox, so the switch is only drawn). The menu stays open unless `closeOnClick`.
 */
export function MenuSwitchItem({
  children,
  checked,
  onCheckedChange,
  icon,
  disabled,
  description,
  closeOnClick = false,
}: {
  children: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  icon?: ReactNode;
  disabled?: boolean;
  /** Why the row is off, or what it does, in smaller type under the label. */
  description?: ReactNode;
  /** Close the menu on click (when the click asks something rather than flips the switch). */
  closeOnClick?: boolean;
}) {
  return (
    <BaseMenu.CheckboxItem
      className={description === undefined ? MENU_ITEM_CLASS : cn(MENU_ITEM_CLASS, 'h-auto min-h-7 py-1')}
      checked={checked}
      disabled={disabled}
      closeOnClick={closeOnClick}
      onCheckedChange={(next) => onCheckedChange(next)}
      onKeyDown={preventRepeatedActivation}
    >
      <span className="flex size-4 items-center justify-center text-fg-muted">{icon}</span>
      <span className="flex-1">
        {children}
        {description === undefined ? null : <span className="block text-[11px] leading-4 text-fg-muted">{description}</span>}
      </span>
      <span
        aria-hidden="true"
        data-checked={checked ? '' : undefined}
        className="relative ml-4 inline-flex h-4 w-7 shrink-0 items-center rounded-full bg-line-strong p-0.5 transition-colors data-[checked]:bg-accent"
      >
        <span className={cn('size-3 rounded-full bg-white shadow transition-transform', checked && 'translate-x-3')} />
      </span>
    </BaseMenu.CheckboxItem>
  );
}

/** A thin rule between groups of items. */
export function MenuSeparator() {
  return <BaseMenu.Separator className="mx-1 my-1 h-px bg-line" />;
}

/** A non-interactive heading or note inside a menu. */
export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-2 py-1 text-xs text-fg-subtle">{children}</div>;
}

/** A nested menu opened from a row. */
export function MenuSubmenu({ label, icon, children }: { label: ReactNode; icon?: ReactNode; children: ReactNode }) {
  const handoffRef = useEscapeHandoffRef();
  const { popupProps } = useMenuShortcutPopup();
  return (
    <BaseMenu.SubmenuRoot>
      <BaseMenu.SubmenuTrigger className={MENU_ITEM_CLASS} onKeyDown={preventRepeatedActivation}>
        <span className="flex size-4 items-center justify-center text-fg-muted">{icon}</span>
        <span className="flex-1">{label}</span>
        <ChevronRight className="size-3.5 text-fg-subtle" />
      </BaseMenu.SubmenuTrigger>
      <BaseMenu.Portal>
        <BaseMenu.Positioner sideOffset={4} className="z-[1000]">
          <BaseMenu.Popup ref={handoffRef} className={POPUP_CLASS} {...popupProps}>
            {children}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.SubmenuRoot>
  );
}
