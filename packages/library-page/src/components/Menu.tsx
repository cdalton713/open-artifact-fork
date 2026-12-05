/**
 * A menu that hangs from the button that opened it, and its keys: the library's filter, New and More menus, and the
 * settings view's menus, use it.
 */
import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** What a menu's items are. */
export const ITEMS = '[role^=menuitem]';

/** Up and down move among a menu's items (passing over those turned off); right and left go in and out of a submenu; Escape closes. */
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
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEMS)].filter(
    (item) => item.closest('[role=menu]') === event.currentTarget && !item.matches(':disabled,[aria-disabled=true]'),
  );
  const at = items.indexOf(document.activeElement as HTMLElement);
  items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
}

/** A menu that hangs from the button that opened it, right edges together, or above it when there is no room below. */
export function Menu({ anchor, label, onClose, onKey, children }: { anchor: HTMLElement; label: string; onClose(): void; onKey?(key: string): boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({ visibility: 'hidden' });
  useLayoutEffect(() => {
    const box = anchor.getBoundingClientRect();
    const height = ref.current?.offsetHeight ?? 0;
    const width = ref.current?.offsetWidth ?? 0;
    const right = Math.max(8, window.innerWidth - box.right);
    const fits = box.bottom + 6 + height <= window.innerHeight - 8;
    setPlace({
      right: window.innerWidth - right - width < 8 ? window.innerWidth - width - 8 : right,
      ...(fits ? { top: box.bottom + 6 } : { bottom: Math.max(8, window.innerHeight - box.top + 6) }),
    });
  }, [anchor]);
  // Once it is placed (a hidden element takes no focus), so its keys work however it was opened.
  const placed = place.visibility !== 'hidden';
  useEffect(() => {
    if (placed) ref.current?.querySelector<HTMLElement>(`${ITEMS}:not(:disabled):not([aria-disabled=true])`)?.focus({ preventScroll: true });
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
