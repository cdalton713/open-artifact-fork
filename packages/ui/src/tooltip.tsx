import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import { cloneElement, useCallback, useEffect, useId, useRef, useState, type MouseEvent, type ReactElement, type ReactNode, type RefObject } from 'react';
import { useControlLabels } from './control-language.ts';
import { onApplePlatform, shortcutHint, spokenShortcut } from './key-chord.ts';
import { isComposingKey } from './keys.ts';

/** Props of {@link Tooltip}. */
export interface TooltipProps {
  /** Tooltip text. */
  label: ReactNode;
  /** Optional keyboard shortcut, shown dimmed after the label. */
  shortcut?: string;
  /**
   * Optional second line under the label (and its shortcut): a sentence on what the control does. The tip then wraps
   * at a readable width that never passes the window's edges.
   */
  description?: ReactNode;
  /** Where the tooltip opens relative to its trigger. */
  side?: 'top' | 'bottom' | 'left' | 'right';
  /** The trigger element; it must accept a ref and DOM props. */
  children: ReactElement<Record<string, unknown>>;
}

/**
 * A press on a tooltip leaves focus where it was: the tip floats over a
 * field or text being edited, and a stray click on it must not end that.
 */
export function keepFocusOnTipPress(event: MouseEvent<HTMLElement>): void {
  event.preventDefault();
}

/** What {@link useTipClosesOnDialogEscape} hands the tooltip's root and trigger. */
export interface TipDialogEscape {
  actionsRef: RefObject<BaseTooltip.Root.Actions | null>;
  /** The trigger's ref. */
  triggerRef: (node: HTMLElement | null) => void;
  onOpenChange: (open: boolean) => void;
}

/**
 * An open tooltip goes away at once when Escape is pressed inside a dialog
 * anywhere but on its own trigger: the dialog is closing, or uses the key.
 */
export function useTipClosesOnDialogEscape(): TipDialogEscape {
  const actionsRef = useRef<BaseTooltip.Root.Actions | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const doc = trigger.current?.ownerDocument;
    if (!open || doc === undefined) return;
    const onKey = (event: KeyboardEvent): void => {
      const from = event.target;
      if (event.key !== 'Escape' || isComposingKey(event) || !(from instanceof Element)) return;
      if (trigger.current?.contains(from) || from.closest('[role="dialog"], [role="alertdialog"]') === null) return;
      actionsRef.current?.close();
      actionsRef.current?.unmount();
    };
    doc.addEventListener('keydown', onKey, true);
    return () => doc.removeEventListener('keydown', onKey, true);
  }, [open]);
  const triggerRef = useCallback((node: HTMLElement | null) => {
    trigger.current = node;
  }, []);
  return { actionsRef, triggerRef, onOpenChange: setOpen };
}

/**
 * A tooltip's trigger that says its shortcut to a screen reader without the tip being open: hidden text such as
 * "Bold (Command B)" describes it, after what already does. A trigger that can't be used says no shortcut.
 */
export function useShortcutHint(trigger: ReactElement<Record<string, unknown>>, label: ReactNode, shortcut: string | undefined): { trigger: ReactElement<Record<string, unknown>>; hint: ReactNode } {
  const id = useId();
  const { uiText } = useControlLabels();
  const { disabled, 'aria-disabled': unavailable, 'aria-label': named, 'aria-describedby': described } = trigger.props;
  if (!shortcut || disabled === true || unavailable === true || unavailable === 'true') return { trigger, hint: null };
  const name = typeof label === 'string' ? label : typeof named === 'string' ? named : '';
  return {
    trigger: cloneElement(trigger, { 'aria-describedby': typeof described === 'string' ? `${described} ${id}` : id }),
    hint: (
      <span id={id} hidden>
        {shortcutHint(name, shortcut, onApplePlatform(), uiText)}
      </span>
    ),
  };
}

/** Wraps any element with a hover tooltip. Put one {@link TooltipProvider} near the app root. */
export function Tooltip({ label, shortcut, description, side = 'bottom', children }: TooltipProps) {
  const escape = useTipClosesOnDialogEscape();
  const { trigger, hint } = useShortcutHint(children, label, shortcut);
  const keys = shortcut ? (
    <>
      <span aria-hidden="true" className="ml-2 opacity-60">
        {shortcut}
      </span>
      <span className="sr-only">{spokenShortcut(shortcut, onApplePlatform())}</span>
    </>
  ) : null;
  return (
    <BaseTooltip.Root actionsRef={escape.actionsRef} onOpenChange={escape.onOpenChange}>
      <BaseTooltip.Trigger ref={escape.triggerRef} render={trigger} />
      {hint}
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={6} collisionPadding={description ? 8 : undefined} className="z-[1000]">
          <BaseTooltip.Popup
            onMouseDown={keepFocusOnTipPress}
            data-tooltip-described={description ? '' : undefined}
            className={
              'rounded-md bg-fg px-2 py-1 text-xs text-surface shadow-popup data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 transition-opacity' +
              (description ? ' max-w-[min(18rem,calc(100vw-16px))] py-1.5' : '')
            }
          >
            {description ? (
              <>
                <span data-tooltip-title="" className="flex items-baseline justify-between font-medium">
                  <span>{label}</span>
                  {keys}
                </span>
                <span data-tooltip-description="" className="mt-0.5 block opacity-75">
                  {description}
                </span>
              </>
            ) : (
              <>
                {label}
                {keys}
              </>
            )}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}

/** Shares hover delays between neighbouring tooltips. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <BaseTooltip.Provider delay={500} closeDelay={0}>
      {children}
    </BaseTooltip.Provider>
  );
}
