/** The strip's Text style button: the style and size of the texts it acts on, each opening a list of its own. */

import { Popover as BasePopover } from '@base-ui/react/popover';
import { Check, ChevronDown } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react';
import { pathKey, type NodePath, type SlideNode } from '@openartifactsai/slides-core';
import { cn, isComposingKey, watchPopup } from '@openartifactsai/ui';
import { ChromeButton, ChromeMenu, ChromeMenuItem, ChromeMenuSeparator, POPUP } from '@openartifactsai/editor-kit/react';
import { uiText } from '../i18n/locale.ts';
import type { TextSpan } from '../lib/caret-offset.ts';
import { readoutName, shownSize } from '../lib/text-controls.ts';
import { sizeChoices, typedSize } from '../lib/text-keys.ts';
import { patchNodes } from '../services/commands.ts';
import { isCoarsePointer } from '../services/pointer.ts';
import { flushTyping } from '../services/typing.ts';
import { useDeck } from '../state/deck.ts';
import { TextInput } from './properties/kit.tsx';
import { shownFontSize, useResolvedText } from './properties/resolve.ts';
import { pxOf, useTextStyleMenu, type Target } from './properties/shared.tsx';
import { FontRow, SizeRow, SpacingRow, WeightRow } from './properties/TextSection.tsx';
import { activeEditor, focusEditor, focusEditorAt, showSavedMarks, sizeSelectedWords } from './TextEditor.tsx';

/**
 * Puts the focus back into the text being typed after a menu or popover
 * closes; with `span`, the same words are selected again after a change that
 * redraws the text.
 */
export function refocusEditor(span: TextSpan | null = null): void {
  // After the popup has handed the focus back to its trigger.
  setTimeout(() => {
    if (!activeEditor()) return;
    if (span === null) focusEditor();
    else focusEditorAt(span);
  }, 0);
}

type Size = number | 'mixed' | null;

/** The size of these texts: the one set on each, else the one it is drawn at. */
function useTextSize({ paths, nodes }: Target): Size {
  const revision = useDeck((s) => s.revision);
  const [size, setSize] = useState<Size>(null);
  const key = paths.map(pathKey).join('|');
  useLayoutEffect(() => {
    const read = (): void => {
      const sizes = nodes.map((node, i) => pxOf(node.style['font-size']) ?? shownFontSize(paths[i]!)).filter((px) => px !== null);
      const [first = null, ...others] = sizes.map(shownSize).map(Number);
      setSize(others.some((px) => px !== first) ? 'mixed' : first);
    };
    read();
    // The fit pass settles after the first frame.
    const frame = requestAnimationFrame(read);
    return () => cancelAnimationFrame(frame);
    // `key` and `revision` stand for `paths` and `nodes`, new arrays on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, revision]);
  return size;
}

/** Sets the words selected in a text in `px`, or else all of these texts; null leaves them to their style. */
function putSize(paths: readonly NodePath[], px: number | null): void {
  if (px !== null && sizeSelectedWords(px)) return;
  flushTyping();
  patchNodes(paths, uiText('Font size'), { 'font-size': px === null ? undefined : `${px}px` });
  showSavedMarks();
}

/** The one size set on all of these texts, if there is one. */
function sizeSet(nodes: readonly SlideNode[]): number | null {
  const [first = null, ...others] = nodes.map((node) => pxOf(node.style['font-size']));
  return others.every((px) => px === first) ? first : null;
}

interface SizeChange {
  /** The size as it is drawn. */
  size: Size;
  /** The one that is set, if one is. */
  own: number | null;
  /** Sets it; null takes off what is set. */
  put: (px: number | null) => void;
}

/** A size to type over the common ones. */
function SizePanel({ size, own, put, close }: SizeChange & { close: () => void }): ReactNode {
  const [current] = useState(size === 'mixed' ? null : size);
  const [set] = useState(size === 'mixed' || own === null ? '' : shownSize(own));
  const [typed, setTyped] = useState(set);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const choices = sizeChoices([current ?? undefined]);
  const landing = Math.max(0, choices.indexOf(current ?? Number.NaN));

  useLayoutEffect(() => {
    list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
  }, []);

  const pick = (px: number | null): void => {
    put(px);
    close();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (isComposingKey(event.nativeEvent)) return;
    const typing = event.target === input.current;
    if (typing && event.key === 'Enter') {
      event.preventDefault();
      if (typed.trim() === set) return close();
      const next = typedSize(typed);
      if (next === undefined) input.current?.select();
      else pick(next);
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const rows = [...(list.current?.querySelectorAll('button') ?? [])];
    const at = rows.findIndex((row) => row === event.target);
    const next = typing ? landing : at + (event.key === 'ArrowDown' ? 1 : -1);
    (next < 0 ? input.current : rows[Math.min(next, rows.length - 1)])?.focus();
  };

  return (
    <div className="flex flex-col gap-1" onKeyDown={onKeyDown}>
      <div className="relative" title={uiText('Font size (px); clear it for the style\u2019s own')}>
        <TextInput
          ref={input}
          aria-label={uiText('Font size')}
          inputMode="decimal"
          className="pr-7 tabular-nums"
          value={typed}
          placeholder={size === 'mixed' ? uiText('Mixed') : current === null ? undefined : shownSize(current)}
          onFocus={(event) => event.target.select()}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={() => setTyped(set)}
        />
        <span aria-hidden className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-[12px] text-chrome-muted">
          px
        </span>
      </div>
      <div ref={list} role="group" aria-label={uiText('Common sizes')} className="flex max-h-[14.875rem] flex-col overflow-y-auto tabular-nums">
        {choices.map((px, i) => (
          <button
            key={px}
            type="button"
            aria-pressed={px === current}
            tabIndex={i === landing ? 0 : -1}
            className="flex h-7 shrink-0 items-center gap-2 rounded-[8px] px-2 text-left text-[13px] outline-none hover:bg-chrome-hover focus-visible:bg-chrome-hover pointer-coarse:h-9"
            onClick={() => (px === current ? close() : pick(px))}
          >
            <Check aria-hidden className={cn('size-4 shrink-0 text-chrome-accent', px !== current && 'invisible')} strokeWidth={2.25} />
            {shownSize(px)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Font, weight, size and spacing. */
function CustomPanel({ target }: { target: Target }): ReactNode {
  const resolved = useResolvedText(target.paths);
  return (
    <>
      <FontRow target={target} resolved={resolved} isSlide={false} />
      <WeightRow target={target} resolved={resolved} />
      <SizeRow target={target} resolved={resolved} put={(px) => putSize(target.paths, px)} />
      <SpacingRow target={target} resolved={resolved} />
    </>
  );
}

const SIZE_POPUP = 'w-32 pointer-coarse:w-40';

/** A size that opens the list of sizes on its own: the one of the cells picked in a table. */
export function SizeButton(change: SizeChange): ReactNode {
  const [open, setOpen] = useState(false);
  const { size } = change;
  const shown = size === 'mixed' || size === null ? '\u2014' : shownSize(size);
  const turn = (next: boolean): void => {
    setOpen(next);
    if (!next) refocusEditor();
  };
  return (
    <BasePopover.Root open={open} onOpenChange={turn}>
      <BasePopover.Trigger
        render={
          <ChromeButton aria-label={readoutName(uiText('Font size'), shown)} title={uiText('Font size')} className="gap-0 pl-2 pr-0.5">
            <span className="tabular-nums">{shown}</span>
            <ChevronDown className="size-3.5 not-in-disabled:text-chrome-muted" strokeWidth={1.5} />
          </ChromeButton>
        }
      />
      <BasePopover.Portal>
        <BasePopover.Positioner side="bottom" align="start" sideOffset={10} collisionPadding={8} className="z-[1000]">
          <BasePopover.Popup ref={watchPopup} data-open-artifacts-format-bar="" aria-label={uiText('Font size')} initialFocus={() => !isCoarsePointer()} className={cn(POPUP, SIZE_POPUP)}>
            <SizePanel {...change} close={() => turn(false)} />
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

const stop = (event: SyntheticEvent): void => event.stopPropagation();

/** The Text style button. */
export function TextStyleControl({ target }: { target: Target }): ReactNode {
  const styles = useTextStyleMenu(target);
  const size = useTextSize(target);
  const [panel, setPanel] = useState<'size' | 'custom'>('custom');
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const sizePart = useRef<HTMLSpanElement>(null);
  const customNext = useRef(false);
  const styleName = styles.options.find(({ value }) => value === styles.value)?.label ?? (styles.mixed ? uiText('Mixed') : uiText('Custom'));
  const sizeText = size === 'mixed' ? '\u2014' : size === null ? '' : shownSize(size);

  const show = (next: 'size' | 'custom'): void => {
    flushTyping();
    setPanel(next);
    setOpen(true);
  };
  const close = (): void => {
    setOpen(false);
    refocusEditor();
  };

  return (
    <>
      <ChromeMenu
        tip={{ label: uiText('Text style') }}
        onClosed={() => {
          if (customNext.current) show('custom');
          customNext.current = false;
        }}
        trigger={
          <ChromeButton
            ref={button}
            aria-label={readoutName(uiText('Text style'), `${styleName} ${sizeText}`.trim())}
            {...(open ? { 'aria-expanded': true } : {})}
            className="max-w-[188px] gap-1.5 pl-2 pr-1"
          >
            <span className="min-w-0 truncate">{styleName}</span>
            {sizeText ? (
              <span
                ref={sizePart}
                data-size-part=""
                className="relative isolate shrink-0 cursor-text tabular-nums text-chrome-muted before:absolute before:-inset-x-1 before:-inset-y-0.5 before:-z-10 before:rounded-sm hover:text-chrome-fg hover:before:bg-chrome-hover pointer-coarse:before:-inset-y-2"
                onPointerDown={stop}
                onMouseDown={(event) => {
                  event.stopPropagation();
                  // The text being typed keeps the focus until the panel takes it.
                  event.preventDefault();
                }}
                onClick={(event) => {
                  event.stopPropagation();
                  if (open && panel === 'size') close();
                  else show('size');
                }}
              >
                {sizeText}
              </span>
            ) : null}
            <ChevronDown className="size-4 shrink-0 not-in-disabled:text-chrome-muted" strokeWidth={1.5} />
          </ChromeButton>
        }
      >
        {styles.options.map((option) => (
          <ChromeMenuItem
            key={option.value}
            checked={option.value === styles.value}
            onSelect={() => {
              styles.apply(option.value);
              refocusEditor();
            }}
          >
            {option.label}
          </ChromeMenuItem>
        ))}
        <ChromeMenuSeparator />
        <ChromeMenuItem
          checked={!styles.mixed && styles.value === null}
          onSelect={() => {
            customNext.current = true;
          }}
        >
          {uiText('Custom')}
        </ChromeMenuItem>
      </ChromeMenu>
      <BasePopover.Root
        open={open}
        onOpenChange={(next, { reason, event }) => {
          // A press on the size closes its panel by itself.
          if (!next && !(reason === 'outside-press' && event.target instanceof Node && sizePart.current?.contains(event.target))) close();
        }}
      >
        <BasePopover.Portal>
          <BasePopover.Positioner anchor={panel === 'size' ? sizePart : button} side="bottom" align="start" sideOffset={panel === 'size' ? 10 : 6} collisionPadding={8} className="z-[1000]">
            <BasePopover.Popup
              ref={watchPopup}
              data-open-artifacts-format-bar=""
              aria-label={panel === 'size' ? uiText('Font size') : uiText('Text style')}
              initialFocus={() => panel !== 'size' || !isCoarsePointer()}
              className={cn(POPUP, panel === 'size' ? SIZE_POPUP : 'w-72 !px-0')}
            >
              {panel === 'size' ? <SizePanel size={size} own={sizeSet(target.nodes)} put={(px) => putSize(target.paths, px)} close={close} /> : <CustomPanel target={target} />}
            </BasePopover.Popup>
          </BasePopover.Positioner>
        </BasePopover.Portal>
      </BasePopover.Root>
    </>
  );
}
