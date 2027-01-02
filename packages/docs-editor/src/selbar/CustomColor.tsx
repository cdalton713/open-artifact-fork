/** Picking a colour of one's own, and whether the words read with it: the Custom tab of the colour menus. */
import { ChromeButton } from '@openartifactsai/editor-kit/react';
import { ColorPickerPanel } from '@openartifactsai/ui';
import { readableShade } from '@openartifactsai/ui/color';
import { uiText } from '@openartifactsai/ui/language';
import { type FocusEvent, type KeyboardEvent, type ReactNode, useEffect, useState } from 'react';
import { fillHex, readableFill, readsWell } from '../tables/custom-fill.ts';

export interface CustomColorProps {
  /** Whether the colour is the words' or what lies behind them. */
  of: 'ink' | 'fill';
  /** The colour set now (`#rrggbb`), if there is one. */
  current: string | null;
  /** Where the picker starts when there is none. */
  seed: string;
  /** What the colour is read against: the fill behind the words, or the words on the fill. Null when nothing can be said. */
  against(hex: string): string | null;
  /** A line under the picker. */
  note?: string;
  onPick(hex: string): void;
}

export function CustomColor({ of, current, seed, against, note, onPick }: CustomColorProps): ReactNode {
  const [value, setValue] = useState<string | null>(current);
  useEffect(() => setValue(current), [current]);
  const take = (picked: string) => {
    const hex = fillHex(picked);
    if (!hex) return;
    setValue(hex);
    onPick(hex);
  };
  const other = value ? against(value) : null;
  const good = value && other ? (of === 'ink' ? readsWell(other, value) : readsWell(value, other)) : null;
  return (
    <>
      <ColorPickerPanel value={value} fallback={current ?? seed} onChange={setValue} onCommit={take} alpha={false} format="hex" recent={false} />
      {good !== null && value && other ? (
        <div className="mt-1.5 flex min-h-6 flex-wrap items-center justify-between gap-x-2 text-xs">
          <span role="status" className={`inline-flex items-center gap-1.5 ${good ? 'text-chrome-fg' : 'text-warning'}`}>
            <span
              aria-hidden="true"
              className="inline-flex size-4 items-center justify-center rounded-[4px] font-medium leading-none ring-1 ring-inset ring-chrome-line"
              style={of === 'ink' ? { background: other, color: value } : { background: value, color: other }}
            >
              A
            </span>
            {good ? uiText('Good contrast') : uiText('Poor contrast')}
          </span>
          {good ? null : (
            <ChromeButton
              className="-ms-1.5 text-xs"
              onClick={() => {
                const shade = of === 'ink' ? readableShade(value, other) : readableFill(value, other);
                if (shade) take(shade);
              }}
            >
              {uiText('Use a readable shade')}
            </ChromeButton>
          )}
        </div>
      ) : null}
      {note ? <p className="mt-1.5 text-xs text-chrome-muted">{note}</p> : null}
    </>
  );
}

/**
 * A picker in a menu: the menu's own keys (its rows' letters and arrows) stay out of it, and Escape and Tab still reach
 * the menu. The picker's field lets the keyboard go on Enter and Escape; the menu takes it, and gives it back as it closes.
 */
export function CustomColorInMenu(props: CustomColorProps): ReactNode {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
  };
  const onBlur = (event: FocusEvent<HTMLElement>) => {
    if (event.relatedTarget !== null || !document.hasFocus()) return;
    // The toolbar goes when the keyboard leaves it, which this is not.
    event.stopPropagation();
    event.currentTarget.closest<HTMLElement>('[role="menu"]')?.focus({ preventScroll: true });
  };
  return (
    <div className="w-[252px] p-1.5" onKeyDown={onKeyDown} onBlur={onBlur}>
      <CustomColor {...props} />
    </div>
  );
}
