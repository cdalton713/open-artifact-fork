/**
 * Popover and dialog wrappers.
 */
import { useControlLabels } from './control-language.ts';
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { Popover as BasePopover } from '@base-ui/react/popover';
import { X } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Button } from './button.tsx';
import { cn } from './cn.ts';
import { noteDialogLeft, noteDialogShown } from './dialog-backdrop.ts';
import { createFocusReturn, landOnFirstStop } from './dialog-focus.ts';
import { useDialogRoom, type DialogAnchor } from './dialog-room.ts';
import { fullyInView } from './focusables.ts';
import { createEscapeHandoff, EscapeHandoffContext, handEscapeToPopup, useEscapeHandoffRef } from './escape-to-popup.ts';
import { hiddenByPage, hideBeside } from './hide-beside.ts';
import { blocksEarlyPress, guardUntilReleased, isSelectAllLetter, preventRepeatedActivation, type EarlyPressTimes } from './keys.ts';
import { POPUP_CLASS } from './menu.tsx';
import { watchPopup } from './popup-back.ts';
import { ignoreOpeningClicks } from './popup-clicks.ts';
import type { PopoverSubject } from './popover-slide.ts';
import { usePopoverSlide } from './use-popover-slide.ts';

/** Props of {@link Popover}. */
export interface PopoverProps {
  trigger: ReactElement<Record<string, unknown>>;
  children: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  /** Where focus goes as it opens (`false`: it stays where it was) and as it closes. */
  initialFocus?: BasePopover.Popup.Props['initialFocus'];
  finalFocus?: BasePopover.Popup.Props['finalFocus'];
  /** What the popover changes, asked for as it opens: when it would hide most of it, it moves sideways off it. */
  subject?: () => PopoverSubject | null;
}

/** A floating panel anchored to a trigger, on any of its four sides. A held Enter opens it once. */
export function Popover({ trigger, children, side = 'bottom', align = 'center', open, onOpenChange, className, initialFocus, finalFocus, subject }: PopoverProps) {
  const slide = usePopoverSlide(subject);
  return (
    <BasePopover.Root open={open} onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined}>
      <BasePopover.Trigger ref={slide.button} render={trigger} onKeyDown={preventRepeatedActivation} />
      <BasePopover.Portal>
        <BasePopover.Positioner {...slide.positioner} side={side} align={align} sideOffset={8} className="z-[1000]">
          <PopoverPopup className={className} initialFocus={initialFocus} finalFocus={finalFocus}>
            {children}
          </PopoverPopup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

/** A popover's panel: inside a dialog, it takes the Escapes typed outside it while it is open. */
function PopoverPopup({
  className,
  children,
  initialFocus,
  finalFocus,
}: {
  className?: string;
  children: ReactNode;
  initialFocus?: BasePopover.Popup.Props['initialFocus'];
  finalFocus?: BasePopover.Popup.Props['finalFocus'];
}) {
  const handoffRef = useEscapeHandoffRef();
  return (
    <BasePopover.Popup ref={handoffRef} initialFocus={initialFocus} finalFocus={finalFocus} className={cn(POPUP_CLASS, 'p-3', className)}>
      {children}
    </BasePopover.Popup>
  );
}

/** Marks the part of a dialog that Select All selects (the whole dialog when none does). */
export const SELECT_ALL_ATTRIBUTE = 'data-select-all';

/**
 * Select All in an open dialog selects the dialog, not the page behind it: a selection that would start on the page
 * body is replaced by the dialog's `[data-select-all]` part (or all of it), and a selection left outside the dialog
 * is cleared before ⌘A / Ctrl+A. Only the topmost dialog (no nested one open over it) does this.
 */
function useDialogSelectAll(popupRef: RefObject<HTMLElement | null>, open: boolean): void {
  useEffect(() => {
    const popup = popupRef.current;
    if (!open || popup === null) return;
    const doc = popup.ownerDocument;
    const topmost = (): boolean => popup.isConnected && popup.hasAttribute('data-open') && !popup.hasAttribute('data-nested-dialog-open');
    const onSelectStart = (event: Event): void => {
      if (event.target !== doc.body || !topmost()) return;
      event.preventDefault();
      doc.getSelection()?.selectAllChildren(popup.querySelector(`[${SELECT_ALL_ATTRIBUTE}]`) ?? popup);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || !isSelectAllLetter(event) || !topmost()) return;
      const selection = doc.getSelection();
      const anchor = selection?.anchorNode ?? null;
      const anchorElement = anchor === null ? null : anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor.parentElement;
      if (anchorElement !== null && !popup.contains(anchorElement)) selection?.removeAllRanges();
    };
    doc.addEventListener('selectstart', onSelectStart);
    doc.addEventListener('keydown', onKeyDown, true);
    return () => {
      doc.removeEventListener('selectstart', onSelectStart);
      doc.removeEventListener('keydown', onKeyDown, true);
    };
  }, [popupRef, open]);
}

interface DialogBoxOptions {
  open: boolean;
  anchor?: DialogAnchor;
  onKeyCapture?: (event: KeyboardEvent<HTMLElement>) => void;
  finalFocus?: BaseDialog.Popup.Props['finalFocus'];
}

/**
 * What every modal dialog does: Select All stays in it, it keeps clear of an on-screen keyboard, screen readers hear
 * only it and the page's notices, the rest of the double click or held Enter that opened or closed it presses nothing,
 * and the focus goes back where it came from. For the popup: its ref, its key handler and its `finalFocus`.
 */
function useDialogBox({ open, anchor = 'middle', onKeyCapture, finalFocus }: DialogBoxOptions) {
  const enterHeld = useRef(false);
  const hiddenBefore = useRef<ReadonlySet<Element>>(new Set());
  const [focusReturn] = useState(createFocusReturn);
  const popup = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);
  const popupRef = useCallback((element: HTMLDivElement | null) => {
    if (element !== null) {
      noteDialogShown(element, performance.now());
      focusReturn.shows(element);
    } else if (popup.current !== null) noteDialogLeft(popup.current);
    popup.current = element;
    setMounted(element !== null);
  }, [focusReturn]);
  const shown = open && mounted;
  // Before the dialog's own effects hide the page and take the focus.
  useLayoutEffect(() => {
    if (!open) return;
    hiddenBefore.current = hiddenByPage(document);
    focusReturn.opens(document);
    return () => focusReturn.closes();
  }, [open, focusReturn]);
  useEffect(() => {
    const element = popup.current;
    if (!shown || element === null) return;
    const portal = element.closest('[data-base-ui-portal]') ?? element;
    const ends = [watchPopup(element), ignoreOpeningClicks(element), landOnFirstStop(element), hideBeside(portal, hiddenBefore.current)];
    return () => ends.forEach((end) => end?.());
  }, [shown]);
  useDialogSelectAll(popup, shown);
  useDialogRoom(popup, shown, anchor);
  useEffect(() => {
    if (!open) return;
    return () => {
      if (enterHeld.current) guardUntilReleased(window, 'Enter');
      enterHeld.current = false;
    };
  }, [open]);
  const keyCapture = (event: KeyboardEvent<HTMLElement>): void => {
    onKeyCapture?.(event);
    if (event.key === 'Enter') enterHeld.current = event.type === 'keydown';
  };
  return { popupRef, keyCapture, finalFocus: finalFocus ?? (() => focusReturn.target(document) as HTMLElement | boolean) };
}

/** Props of {@link Dialog}. */
export interface DialogProps {
  open: boolean;
  /** The reason lets forms distinguish clicking away from cancelling a draft. */
  onOpenChange: (open: boolean, reason?: string) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Footer buttons; defaults to none. */
  footer?: ReactNode;
  className?: string;
  /** Called once the dialog has finished appearing or disappearing. */
  onOpenChangeComplete?: (open: boolean) => void;
  /** Sees every keydown and keyup inside the dialog first (capture phase). */
  onKeyCapture?: (event: KeyboardEvent<HTMLElement>) => void;
  /** The element focused when the dialog opens; by default the first one that takes focus. */
  initialFocus?: BaseDialog.Popup.Props['initialFocus'];
  /** The element focused when the dialog closes; by default the one focused before it opened. */
  finalFocus?: BaseDialog.Popup.Props['finalFocus'];
  /** A click outside leaves it open. */
  keepOnOutsideClick?: boolean;
  /**
   * Shrinks the dialog onto this box of the page (viewport pixels): the page stays visible around it with a busy
   * pointer, the title is kept for screen readers only, and the children fill the box.
   */
  place?: DialogPlace | null;
}

/** A box of the page, in viewport pixels. */
export interface DialogPlace {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * A modal dialog. Closed by a held Enter, the Enter's repeats don't press
 * what gets the focus next. With a menu or popover open in it, Escape closes
 * that first, wherever the focus is.
 */
export function Dialog({ open, onOpenChange, title, description, children, footer, className, onOpenChangeComplete, onKeyCapture, initialFocus, finalFocus, keepOnOutsideClick, place }: DialogProps) {
  const { uiText } = useControlLabels();
  const [handoff] = useState(createEscapeHandoff);
  const box = useDialogBox({ open, onKeyCapture, finalFocus });
  return (
    <EscapeHandoffContext.Provider value={handoff}>
    <BaseDialog.Root
      open={open}
      disablePointerDismissal={keepOnOutsideClick === true || (place ?? null) !== null}
      onOpenChange={(next, details) => {
        if (!handEscapeToPopup(handoff, details)) onOpenChange(next, details.reason);
      }}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <BaseDialog.Portal>
        {place != null ? (
          <BaseDialog.Backdrop data-dialog-backdrop="" className="fixed inset-0 z-[900] cursor-progress" />
        ) : (
          <BaseDialog.Backdrop data-dialog-backdrop="" className="fixed inset-0 z-[900] bg-black/30 transition-opacity data-[starting-style]:opacity-0 data-[ending-style]:opacity-0" />
        )}
        <BaseDialog.Popup
          data-modal-dialog=""
          ref={box.popupRef}
          className={
            place != null
              ? 'fixed z-[901] flex overflow-hidden rounded-md bg-surface/95 text-fg shadow-popup outline-none'
              : cn(
                  'fixed left-1/2 top-1/2 z-[901] max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto overscroll-contain rounded-xl bg-surface p-5 text-fg shadow-popup outline-none',
                  'transition-[opacity,transform] data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0',
                  className,
                )
          }
          style={place != null ? { left: place.left, top: place.top, width: place.width, height: place.height } : undefined}
          data-placed={place != null ? '' : undefined}
          onKeyDownCapture={box.keyCapture}
          onKeyUpCapture={box.keyCapture}
          initialFocus={initialFocus}
          finalFocus={box.finalFocus}
        >
          {place != null ? (
            <>
              <BaseDialog.Title className="sr-only">{title}</BaseDialog.Title>
              {children}
            </>
          ) : (
          <>
          <div className="mb-3 flex items-start gap-3">
            <div className="flex-1">
              <BaseDialog.Title className="text-[15px] font-semibold">{title}</BaseDialog.Title>
              {description ? <BaseDialog.Description className="mt-1 text-fg-muted">{description}</BaseDialog.Description> : null}
            </div>
            <BaseDialog.Close aria-label={uiText('Close')} className="rounded-md p-1 text-fg-muted hover:bg-hover">
              <X className="size-4" />
            </BaseDialog.Close>
          </div>
          {children}
          {footer ? <div className="mt-4 flex justify-end gap-2">{footer}</div> : null}
          </>
          )}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
    </EscapeHandoffContext.Provider>
  );
}

/** How the person closed a {@link DialogPanel}. */
export type DialogCloseReason = 'escape-key' | 'outside-press';

/** Props of {@link DialogPanel}. */
export interface DialogPanelProps extends Partial<Record<`data-${string}`, string>> {
  open: boolean;
  onClose: (reason: DialogCloseReason) => void;
  /** The dialog's accessible name: its title row is its children's. */
  label: string;
  children: ReactNode;
  className?: string;
  initialFocus?: BaseDialog.Popup.Props['initialFocus'];
  finalFocus?: BaseDialog.Popup.Props['finalFocus'];
}

/**
 * A modal dialog of several pages, all of it drawn by its children (a column: a title row, a part that scrolls, a
 * foot). It hangs from a line above the middle of the window and grows down, so its title row stays put from one page
 * to the next whatever their heights. It goes at once when it closes.
 */
export const DialogPanel = forwardRef<HTMLDivElement, DialogPanelProps>(function DialogPanel({ open, onClose, label, children, className, initialFocus, finalFocus, ...data }, ref) {
  const [handoff] = useState(createEscapeHandoff);
  const box = useDialogBox({ open, anchor: 'top', finalFocus });
  const { popupRef } = box;
  const setPopup = useCallback(
    (element: HTMLDivElement | null) => {
      popupRef(element);
      if (typeof ref === 'function') ref(element);
      else if (ref) ref.current = element;
    },
    [popupRef, ref],
  );
  return (
    <EscapeHandoffContext.Provider value={handoff}>
      <BaseDialog.Root
        open={open}
        onOpenChange={(next, details) => {
          if (next || handEscapeToPopup(handoff, details)) return;
          if (details.reason === 'escape-key' || details.reason === 'outside-press') onClose(details.reason);
        }}
      >
        <BaseDialog.Portal>
          <BaseDialog.Backdrop data-dialog-backdrop="" className="fixed inset-0 z-[900] bg-(--open-artifacts-scrim,rgb(0_0_0/0.4)) transition-opacity duration-200 ease-out data-[ending-style]:transition-none data-[starting-style]:opacity-0 motion-reduce:transition-none" />
          <BaseDialog.Popup
            data-modal-dialog=""
            {...data}
            ref={setPopup}
            aria-label={label}
            className={cn(
              '[--panel-top:max(calc(1rem_+_env(safe-area-inset-top,0px)),calc(50vh_-_19rem))] [--panel-room:calc(100dvh_-_var(--panel-top)_-_1rem)]',
              'fixed inset-x-0 top-(--panel-top) z-[901] mx-auto flex max-h-[max(min(var(--panel-room),15rem),calc(var(--panel-room)_-_5rem))] w-[min(520px,calc(100vw-24px))] flex-col overflow-clip rounded-2xl bg-surface text-sm text-fg shadow-popup outline-none [@media(max-height:30em)]:max-h-(--panel-room)',
              'transition-[opacity,scale] duration-200 ease-out data-[ending-style]:transition-none data-[starting-style]:scale-[0.98] data-[starting-style]:opacity-0 motion-reduce:transition-none',
              className,
            )}
            onKeyDownCapture={box.keyCapture}
            onKeyUpCapture={box.keyCapture}
            initialFocus={initialFocus}
            finalFocus={box.finalFocus}
          >
            {children}
          </BaseDialog.Popup>
        </BaseDialog.Portal>
      </BaseDialog.Root>
    </EscapeHandoffContext.Provider>
  );
});

/** Props of {@link ConfirmDialog}. */
export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  /** The Cancel button's words (default `Cancel`): the page's language. */
  cancelLabel?: string;
  danger?: boolean;
  /**
   * With `danger`: while the dialog appears, Enter and Space from the
   * keyboard do nothing in it, so the press that opened it (a held Enter or
   * Delete) can't also confirm. Pointer clicks and Escape work as usual.
   */
  guardEarlyPress?: boolean;
  /**
   * The element focused when it opens: `'cancel'` for the Cancel button; `'confirm'` for the confirm button, or the
   * dialog itself while that button is scrolled out of view; else as {@link DialogProps.initialFocus}.
   */
  initialFocus?: 'cancel' | 'confirm' | DialogProps['initialFocus'];
  /** The element focused when it closes, as {@link DialogProps.finalFocus}. */
  finalFocus?: DialogProps['finalFocus'];
  onConfirm: () => void;
}

/** The nearest box between `el` and `dialog` (the dialog included) that scrolls up and down. */
function verticalScroller(el: HTMLElement, dialog: HTMLElement): HTMLElement {
  for (let at = el.parentElement; at && at !== dialog; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if ((overflowY === 'auto' || overflowY === 'scroll') && at.scrollHeight > at.clientHeight) return at;
  }
  return dialog;
}

/** The confirm button, or its dialog while the button is not wholly in view there (the dialog shows no focus ring). */
function confirmFocusTarget(button: HTMLElement | null): HTMLElement | true {
  const dialog = button?.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]');
  if (!button || !dialog) return true;
  return fullyInView(button.getBoundingClientRect(), verticalScroller(button, dialog).getBoundingClientRect()) ? button : dialog;
}

/** A yes/no dialog. */
export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel, cancelLabel, danger, guardEarlyPress, initialFocus, finalFocus, onConfirm }: ConfirmDialogProps) {
  const { uiText } = useControlLabels();
  const times = useRef<EarlyPressTimes | null>(null);
  const cancel = useRef<HTMLButtonElement | null>(null);
  const confirm = useRef<HTMLButtonElement | null>(null);
  const guarded = Boolean(danger && guardEarlyPress);
  if (!open) times.current = null;
  else if (guarded && !times.current) times.current = { opened: performance.now(), shown: null };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      initialFocus={initialFocus === 'cancel' ? cancel : initialFocus === 'confirm' ? () => confirmFocusTarget(confirm.current) : initialFocus}
      finalFocus={finalFocus}
      onOpenChangeComplete={guarded ? (shown) => {
        if (shown && times.current && times.current.shown === null) times.current = { ...times.current, shown: performance.now() };
      } : undefined}
      onKeyCapture={guarded ? (event) => {
        if (times.current && blocksEarlyPress(times.current, performance.now(), { key: event.key, repeat: event.repeat, isTrusted: event.nativeEvent.isTrusted })) event.preventDefault();
      } : undefined}
      footer={
        <>
          <Button ref={cancel} onClick={() => onOpenChange(false)}>{cancelLabel ?? uiText('Cancel')}</Button>
          <Button
            ref={confirm}
            variant={danger ? 'danger' : 'primary'}
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            {confirmLabel ?? uiText('Confirm')}
          </Button>
        </>
      }
    />
  );
}
