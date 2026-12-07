/**
 * A dialog over the page: a scrim that closes it on a click outside or on Escape, and the panel. The page's own
 * dialogs (rename, delete, the changelog) and the settings view's use it.
 *
 * It keeps the keyboard while it is open: on opening the keyboard moves into it (unless what it shows has taken it
 * already), Tab and Shift+Tab go round its controls, and on closing the keyboard goes back to what had it before (or to
 * `returnFocus`, when that is gone, as a menu's item is). Escape closes it, except while an input method is composing:
 * that Escape drops the candidates. Only the main button on the scrim closes it.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const TABBABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The controls in `panel` Tab stops at, in order: shown and not taken out of the order. */
export function tabbablesIn(panel: HTMLElement): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>(TABBABLE)].filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0);
}

/** An input method is composing: its keys are its own. */
export const composing = (event: { isComposing?: boolean; keyCode?: number }): boolean => event.isComposing === true || event.keyCode === 229;

/** The dialogs open now, the newest last: only it answers keys that reach the document. */
const open: HTMLElement[] = [];

export function Dialog({
  label,
  onClose,
  children,
  wide = false,
  testId,
  initialFocus = 'first',
  returnFocus,
}: {
  label: string;
  onClose(): void;
  children: ReactNode;
  wide?: boolean;
  testId?: string;
  /** Where the keyboard goes on opening, when what the dialog shows has not taken it: its first control (not a link), or the panel itself (for reading, as the changelog). */
  initialFocus?: 'first' | 'panel';
  /** Where the keyboard goes on closing when what had it before is gone. */
  returnFocus?: HTMLElement | null;
}) {
  const panel = useRef<HTMLDivElement>(null);
  // Read while rendering, before this render's changes: a menu's item still has the keyboard then.
  const [opener] = useState(() => (typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null)));
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const backTo = useRef(returnFocus);
  backTo.current = returnFocus;

  useLayoutEffect(() => {
    const node = panel.current;
    if (node === null) return;
    open.push(node);
    return () => {
      open.splice(open.indexOf(node), 1);
      // Give the keyboard back, unless the person has put it somewhere else on the page since.
      const active = document.activeElement;
      if (active !== null && active !== document.body && !node.contains(active)) return;
      const to = [opener, backTo.current].find((element) => element?.isConnected && element !== document.body);
      to?.focus({ preventScroll: true });
    };
  }, []);

  // After what the dialog shows has had its turn (its effects run first) and before its owner's (they run after).
  useEffect(() => {
    const node = panel.current;
    if (node === null || node.contains(document.activeElement)) return;
    const first = initialFocus === 'first' ? tabbablesIn(node).find((element) => !element.matches('a[href]')) : undefined;
    (first ?? node).focus({ preventScroll: initialFocus === 'panel' });
  }, []);

  // Keys with nothing focused (a control that had the keyboard was turned off, or removed): Tab goes into the dialog
  // and Escape still closes it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const node = panel.current;
      if (node === null || open[open.length - 1] !== node || event.defaultPrevented || composing(event)) return;
      const active = document.activeElement;
      if (active !== null && active !== document.body && active !== document.documentElement) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        const stops = tabbablesIn(node);
        (stops[event.shiftKey ? stops.length - 1 : 0] ?? node).focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div
      className="oa-scrim"
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return;
        // No mouse down after it, so a press on the scrim does not take the keyboard off the dialog (or, when it
        // closes it, off the button the keyboard goes back to).
        event.preventDefault();
        if (event.button === 0) onClose();
      }}
      onKeyDown={(event) => {
        if (composing(event.nativeEvent)) return;
        if (event.key === 'Escape') {
          event.stopPropagation();
          if (event.defaultPrevented) return;
          event.preventDefault();
          onClose();
        } else if (event.key === 'Tab' && panel.current) {
          const stops = tabbablesIn(panel.current);
          if (stops.length === 0) {
            event.preventDefault();
            return;
          }
          const at = stops.indexOf(document.activeElement as HTMLElement);
          const last = stops.length - 1;
          if (event.shiftKey ? at <= 0 : at === last || at === -1) {
            event.preventDefault();
            stops[event.shiftKey ? last : 0]!.focus();
          }
        }
      }}
    >
      <div ref={panel} className="oa-dialog" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} data-testid={testId} {...(wide ? { 'data-wide': 'true' } : {})}>
        {children}
      </div>
    </div>
  );
}
