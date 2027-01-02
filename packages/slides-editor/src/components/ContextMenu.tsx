/**
 * A right-click menu around any element, built on Base UI's context menu.
 * Items are the UI kit's menu items (they share Base UI's menu parts).
 */

import { ContextMenu as BaseContextMenu } from '@base-ui/react/context-menu';
import { useEffect, useRef, type HTMLAttributes, type ReactNode } from 'react';
import { MenuTreeProvider, POPUP_CLASS, useMenuShortcutPopup, watchPopup } from '@openartifactsai/ui';
import { startsInField } from '../lib/context-click.ts';
import { menuOpened } from '../lib/open-menu.ts';

/** How a context menu closed: the Escape key, a row chosen, or anything else (an outside press, the focus leaving). */
export type MenuCloseReason = 'escape' | 'pick' | undefined;

/** Props of {@link ContextMenu}. */
export interface ContextMenuProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** The area that opens the menu on right-click (or long press). */
  children: ReactNode;
  /** Menu items; nothing opens when null. */
  menu: ReactNode | null;
  /** The slides the menu acts on, asked as it opens: slides pasted while it is open follow the last of them. */
  slides?: () => readonly string[];
  /** Called as the menu opens, with the element that was pressed (e.g. to select what was right-clicked). */
  onOpen?: (pressed: Element | null) => void;
  /** Whether a press on `pressed` opens the menu. Where it does not, the browser's own menu stays closed too. */
  opensOn?: (pressed: Element) => boolean;
  /** A finger held on the area is the area's own: it opens neither this menu nor, outside a field, the browser's. */
  ownsHold?: boolean;
  /** Called as the menu opens and closes. */
  onOpenChange?: (open: boolean) => void;
  /**
   * Where the focus goes as the menu closes, told how it closed: an element,
   * null to leave the focus alone, or undefined for where it was before.
   */
  finalFocus?: (reason: MenuCloseReason) => HTMLElement | null | undefined;
}

/** A finger on the area: whether it went down in a field, and whether the menu has opened under it. */
interface Touch {
  inField: boolean;
  held: boolean;
}

/**
 * Back to `before`, which had the focus as the menu opened. Nothing had it, or it has gone somewhere else since: it
 * stays there. An element that is gone leaves the choice to Base UI.
 */
function focusBefore(before: Element | null): HTMLElement | boolean {
  const now = document.activeElement;
  if (!before || before === document.body || (now && now !== document.body && !now.closest('[role="menu"]'))) return false;
  return before instanceof HTMLElement && before.isConnected ? before : true;
}

const pressedElement = (target: EventTarget): Element | null => (target instanceof Element ? target : null);

/**
 * Wraps `children` in an area with a context menu. Its rows' chords work while
 * it is open. A long press in a field is left to the browser's own menu.
 */
export function ContextMenu({ children, menu, slides, onOpen, opensOn, ownsHold = false, onOpenChange, finalFocus, ...rest }: ContextMenuProps): ReactNode {
  const { tree, popupProps } = useMenuShortcutPopup();
  const closed = useRef<MenuCloseReason>(undefined);
  const pressed = useRef<Element | null>(null);
  const before = useRef<Element | null>(null);
  const touch = useRef<Touch | null>(null);
  const actions = useRef<BaseContextMenu.Root.Actions | null>(null);
  const settle = useRef<() => void>(undefined);
  useEffect(() => () => settle.current?.(), []);
  if (!menu) return <div {...rest}>{children}</div>;
  return (
    <BaseContextMenu.Root
      actionsRef={actions}
      onOpenChange={(open, details) => {
        settle.current?.();
        settle.current = open ? menuOpened({ close: () => actions.current?.close(), slides: slides?.() }) : undefined;
        if (open) {
          closed.current = undefined;
          before.current = document.activeElement;
          if (touch.current) touch.current.held = true;
          onOpen?.(pressed.current);
        } else closed.current = details.reason === 'escape-key' ? 'escape' : details.reason === 'item-press' ? 'pick' : undefined;
        onOpenChange?.(open);
      }}
    >
      <BaseContextMenu.Trigger
        {...rest}
        onTouchStart={(event) => {
          rest.onTouchStart?.(event);
          if (event.touches.length !== 1) return;
          const element = pressedElement(event.target);
          const inField = startsInField(element);
          pressed.current = element;
          touch.current = { inField, held: false };
          if (inField || ownsHold || (element && opensOn?.(element) === false)) event.preventBaseUIHandler();
        }}
        onTouchEnd={(event) => {
          rest.onTouchEnd?.(event);
          // The finger that opened the menu does not also click what is under it.
          if (touch.current?.held) event.preventDefault();
          if (event.touches.length === 0) touch.current = null;
        }}
        onTouchCancel={(event) => {
          rest.onTouchCancel?.(event);
          touch.current = null;
        }}
        onContextMenu={(event) => {
          rest.onContextMenu?.(event);
          const element = pressedElement(event.target);
          if (touch.current?.inField && startsInField(element)) {
            // The menu's own listener on the document would keep the browser's from opening.
            event.stopPropagation();
            event.preventBaseUIHandler();
            return;
          }
          pressed.current = element;
          if (!(ownsHold && touch.current) && (!element || opensOn?.(element) !== false)) return;
          event.preventDefault();
          event.preventBaseUIHandler();
        }}
      >
        {children}
      </BaseContextMenu.Trigger>
      <BaseContextMenu.Portal>
        <BaseContextMenu.Positioner className="z-[1000]">
          <BaseContextMenu.Popup
            ref={watchPopup}
            className={POPUP_CLASS}
            {...popupProps}
            onContextMenu={(event) => event.preventDefault()}
            finalFocus={() => {
              const target = finalFocus?.(closed.current);
              return target === undefined ? focusBefore(before.current) : target ?? false;
            }}
          >
            <MenuTreeProvider value={tree}>{menu}</MenuTreeProvider>
          </BaseContextMenu.Popup>
        </BaseContextMenu.Positioner>
      </BaseContextMenu.Portal>
    </BaseContextMenu.Root>
  );
}
