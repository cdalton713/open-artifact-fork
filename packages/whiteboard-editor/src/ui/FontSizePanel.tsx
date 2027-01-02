/**
 * The small font size panel: a number field over the common sizes. A press
 * on the pixels shown in the text style button opens it; the rest of the
 * button, and the keyboard, open the whole style panel.
 */
import { Check } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ScrubNumberField, cn, isComposingKey } from '@openartifactsai/ui';
import { COMMITTED_FIELD_ATTRIBUTE } from '@openartifactsai/ui/number-entry';
import { restoreTextSelection, saveTextSelection, type SavedTextSelection } from '../find/find-focus.ts';
import { uiText } from '../i18n/locale.ts';
import { dropHeldKey } from '../lib/held-key.ts';
import { sizeRowForKey, textSizeChoices } from '../lib/text-size-choices.ts';
import { selectionEditable } from '../services/whole-text.ts';

/** The height the panel is placed for, px: the field, the gap, the list at its tallest and the padding. */
export const FONT_SIZE_PANEL_HEIGHT = 284;
export const FONT_SIZE_LABEL = uiText('Font size');
/** Marks the pixels in the text style button. */
export const SIZE_NUMBER_ATTRIBUTE = 'data-text-size-number';

const ROW = 'button[data-common-size]';

/** The text being typed in when the panel opened. */
interface TypedText {
  editor: HTMLElement;
  selection: SavedTextSelection | null;
}

/** What {@link useFontSizePanel} hands the popover around the panel. */
export interface FontSizePanelState {
  /** The popover shows the font size panel, not the whole style panel. */
  shown: boolean;
  /** It opened while text was being typed. */
  overText: boolean;
  body: RefObject<HTMLDivElement | null>;
  /** Called as the popover opens, with the event that opened it (undefined from the keyboard). */
  opening(event?: Event): void;
  /** Called as it closes: focus goes back to the text being typed in, at the same selection. */
  closing(event: Event): void;
}

function pressedOnNumber(event: Event | undefined): boolean {
  const pressed = event instanceof MouseEvent && event.detail > 0;
  return pressed && event.target instanceof Element && event.target.closest(`[${SIZE_NUMBER_ATTRIBUTE}]`) !== null;
}

/** The key that caused an event and may still be down (a button is clicked by Enter as it goes down). */
function keyBehind(event: Event): string | undefined {
  if (event instanceof KeyboardEvent) return event.key;
  return event instanceof MouseEvent && event.type === 'click' && event.detail === 0 ? 'Enter' : undefined;
}

export function useFontSizePanel(): FontSizePanelState {
  const [shown, setShown] = useState(false);
  const [overText, setOverText] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const typing = useRef<TypedText | null>(null);
  return {
    shown,
    overText,
    body,
    opening(event) {
      const onNumber = pressedOnNumber(event);
      const editor = onNumber ? selectionEditable() : null;
      typing.current = editor && { editor, selection: saveTextSelection(editor) };
      setShown(onNumber);
      setOverText(editor !== null);
    },
    closing(event) {
      if (!shown) return;
      const key = keyBehind(event);
      if (key !== undefined) dropHeldKey(key);
      const { activeElement } = document;
      const nowhereElse = activeElement === null || activeElement === document.body || body.current?.contains(activeElement);
      if (nowhereElse && typing.current?.editor.isConnected) returnTo(typing.current);
    },
  };
}

function returnTo({ editor, selection }: TypedText): void {
  editor.focus({ preventScroll: true });
  const range = document.getSelection();
  range?.selectAllChildren(editor);
  range?.collapseToEnd();
  if (selection) restoreTextSelection(editor, selection);
}

interface FontSizePanelProps {
  state: FontSizePanelState;
  /** The size now; undefined when the selection has several. */
  px: number | undefined;
  min: number;
  max: number;
  onSize(px: number): void;
  onClose(event: Event): void;
}

/** Props of {@link TextSizePanel}. */
export interface TextSizePanelProps extends FontSizePanelProps {
  stylePanel: RefObject<HTMLDivElement | null>;
  /** The whole style panel. */
  children: ReactNode;
}

/** The panel that was asked for: the font size panel, or the whole style panel. */
export function TextSizePanel({ stylePanel, children, ...fontSize }: TextSizePanelProps) {
  return fontSize.state.shown ? <FontSizePanel {...fontSize} /> : <div ref={stylePanel}>{children}</div>;
}

function FontSizePanel({ state: { body, overText }, px, min, max, onSize, onClose }: FontSizePanelProps) {
  const [openedAt] = useState(px);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = list.current;
    const row = box?.querySelector<HTMLElement>(`${ROW}[aria-pressed="true"]`);
    if (box && row) box.scrollTop = row.offsetTop - (box.clientHeight - row.offsetHeight) / 2;
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isComposingKey(event.nativeEvent)) return;
    const inField = event.target instanceof HTMLInputElement;
    if (event.key === 'Enter' && inField) return onClose(event.nativeEvent);
    const stops = [...event.currentTarget.querySelectorAll<HTMLElement>(`input, ${ROW}`)];
    const at = stops.indexOf(event.target as HTMLElement);
    if (event.key === 'Tab' && overText) {
      // Past either end, Tab goes back to the text, not on through the page.
      event.preventDefault();
      const next = stops[at + (event.shiftKey ? -1 : 1)];
      if (next) next.focus();
      else onClose(event.nativeEvent);
      return;
    }
    if (inField || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = sizeRowForKey(event.key, at - 1, stops.length - 1);
    if (row === undefined) return;
    event.preventDefault();
    stops[row + 1]?.focus();
  };

  return (
    <div
      ref={body}
      className="flex flex-col gap-1.5"
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        // Undo in the field is the board's, except over text being typed.
        if (!overText && event.target instanceof HTMLInputElement) event.target.setAttribute(COMMITTED_FIELD_ATTRIBUTE, '');
      }}
    >
      <ScrubNumberField
        aria-label={FONT_SIZE_LABEL}
        unit={px === undefined ? undefined : 'px'}
        units={['px']}
        value={px ?? null}
        mixed={px === undefined}
        min={min}
        max={max}
        smallStep={1}
        className="w-full"
        onCommit={onSize}
      />
      <div
        ref={list}
        role="group"
        aria-label={uiText('Common sizes')}
        className="relative -mb-1.5 max-h-[min(14.875rem,calc(var(--available-height,100vh)-3.5rem))] overflow-y-auto overscroll-contain pb-1.5"
      >
        {textSizeChoices('', [openedAt], min, max).map((size) => (
          <button
            key={size}
            type="button"
            data-common-size=""
            aria-pressed={size === px}
            className="flex h-7 w-full cursor-default select-none items-center gap-2 rounded-[8px] px-2.5 text-left outline-none hover:bg-chrome-hover focus-visible:bg-chrome-hover pointer-coarse:h-8"
            onClick={(event) => {
              onClose(event.nativeEvent);
              onSize(size);
            }}
          >
            <Check aria-hidden="true" className={cn('size-4 shrink-0 text-chrome-accent', size !== px && 'invisible')} strokeWidth={2.25} />
            <span className="tabular-nums">{size.toLocaleString('en-US')}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
