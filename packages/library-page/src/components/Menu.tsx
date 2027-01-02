/**
 * The page's menus: one that hangs from the button that opened it ({@link Menu}), a row with its choices beside it
 * ({@link SubMenu}), and the keys they share.
 */
import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon, ICON } from '../look.tsx';

/** What a menu's items are. */
export const ITEMS = '[role^=menuitem]';

/** Up and down move among a menu's items; right and left go in and out of a submenu; Escape closes. */
export function menuKeys(event: ReactKeyboardEvent<HTMLElement>, close: () => void): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
    return;
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  event.stopPropagation();
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEMS)].filter((item) => item.closest('[role=menu]') === event.currentTarget);
  const at = items.indexOf(document.activeElement as HTMLElement);
  items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
}

/**
 * A menu that hangs from the button that opened it, right edges together (left ones with `align="start"`), or above it
 * when there is no room below. `scroll`: one that can be longer than the window scrolls (not one with a {@link SubMenu},
 * which scrolling would cut off).
 */
export function Menu({ anchor, label, align = 'end', scroll = false, onClose, onKey, children }: { anchor: HTMLElement; label: string; align?: 'start' | 'end'; scroll?: boolean; onClose(): void; onKey?(key: string): boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({ visibility: 'hidden' });
  useLayoutEffect(() => {
    const box = anchor.getBoundingClientRect();
    const height = ref.current?.offsetHeight ?? 0;
    const width = ref.current?.offsetWidth ?? 0;
    const right = Math.max(8, window.innerWidth - (align === 'start' ? box.left + width : box.right));
    const fits = box.bottom + 6 + height <= window.innerHeight - 8;
    setPlace({
      right: window.innerWidth - right - width < 8 ? window.innerWidth - width - 8 : right,
      ...(fits ? { top: box.bottom + 6 } : { bottom: Math.max(8, window.innerHeight - box.top + 6) }),
    });
  }, [anchor, align]);
  // It can grow while open (the filter menu's "Folder from project" once a project is picked): kept inside the window,
  // moved as little as it needs, not flipped to the anchor's other side under the pointer.
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const fit = () => {
      if (menu.style.visibility === 'hidden') return;
      const box = menu.getBoundingClientRect();
      const top = Math.max(8, Math.min(box.top, window.innerHeight - 8 - box.height));
      if (top === box.top) return;
      // Keep the open list at the same height under the pointer as its parent moves.
      const panel = menu.querySelector<HTMLElement>('.oa-submenu');
      if (panel) panel.style.marginTop = `${(parseFloat(panel.style.marginTop) || 0) + box.top - top}px`;
      setPlace((was) => ({ ...was, top, bottom: undefined }));
    };
    // Place new rows before the next press. The observer also catches changes such as fonts loading later.
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(fit);
    watch.observe(menu);
    return () => watch.disconnect();
  }, [children]);
  // Once it is placed (a hidden element takes no focus), so its keys work however it was opened.
  const placed = place.visibility !== 'hidden';
  useEffect(() => {
    if (placed) ref.current?.querySelector<HTMLElement>(ITEMS)?.focus({ preventScroll: true });
  }, [placed]);
  useEffect(() => {
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!ref.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    const gone = () => onClose();
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('resize', gone);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      window.removeEventListener('resize', gone);
    };
  }, [anchor, onClose]);
  return (
    <div
      ref={ref}
      className="oa-menu"
      role="menu"
      aria-label={label}
      {...(scroll ? { 'data-scroll': 'true' } : {})}
      style={place}
      onKeyDown={(event) => {
        if (onKey && !event.metaKey && !event.ctrlKey && !event.altKey && onKey(event.key.toLowerCase())) {
          event.preventDefault();
          return;
        }
        menuKeys(event, () => {
          onClose();
          anchor.focus();
        });
      }}
    >
      {children}
    </div>
  );
}

/** A row of the filter menu with its choices beside it: open while hovered or clicked. */
export function SubMenu({ id, label, value, open, setOpen, children, icon, testId, panelClass }: {
  id: string;
  label: string;
  value: string;
  open: string | null;
  setOpen(id: string | null): void;
  children: ReactNode;
  /** The row's icon (a 16×16 path), as a menu item has. */
  icon?: ReactNode | string;
  testId?: string;
  /** A class of the panel's own, beside `oa-submenu`. */
  panelClass?: string;
}) {
  const isOpen = open === id;
  const panel = useRef<HTMLDivElement>(null);
  const [flip, setFlip] = useState(false);
  useLayoutEffect(() => {
    if (!isOpen || !panel.current) return;
    panel.current.style.marginTop = '';
    const box = panel.current.getBoundingClientRect();
    setFlip(box.right + (flip ? panel.current.offsetWidth : 0) > window.innerWidth - 8);
    // A long project list can start near the bottom of a short window. Keep every choice reachable.
    const top = Math.max(8, Math.min(box.top, window.innerHeight - 8 - box.height));
    panel.current.style.marginTop = `${top - box.top}px`;
    // Only when it opens: flipping moves it, which would decide the other way.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);
  return (
    <div className="oa-menu-row" onMouseEnter={() => setOpen(id)}>
      <button
        type="button"
        className="oa-menu-item"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        data-testid={testId}
        // Opens, never closes: the mouse on its way to the click has already opened it.
        onClick={() => setOpen(id)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setOpen(id);
            requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>(ITEMS)?.focus());
          }
        }}
      >
        {icon !== undefined && <Icon d={icon} />}
        <span className="oa-menu-label">{label}</span>
        {value && <span className="oa-menu-value">{value}</span>}
        <span className="oa-menu-chev">
          <Icon d={ICON.chevron} size={12} />
        </span>
      </button>
      {isOpen && (
        <div
          ref={panel}
          className={panelClass ? `oa-submenu ${panelClass}` : 'oa-submenu'}
          role="menu"
          aria-label={label}
          data-flip={flip}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft' || event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setOpen(null);
              (event.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
              return;
            }
            menuKeys(event, () => setOpen(null));
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

