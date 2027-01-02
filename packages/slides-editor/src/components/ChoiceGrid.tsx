/** One of several choices, each a picture with its name in a tip: a radio group whose arrow keys move and choose. */

import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn, isComposingKey } from '@openartifactsai/ui';
import { Tip, TipGroup } from '@openartifactsai/editor-kit/react';
import { nextChoice } from '../lib/choice-steps.ts';

export interface PictureChoice<T extends string> {
  value: T;
  label: string;
  picture: ReactNode;
}

export interface ChoiceGridProps<T extends string> {
  'aria-label': string;
  /** Null while none of the choices is the current one. */
  value: T | null;
  options: readonly PictureChoice<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}

export function ChoiceGrid<T extends string>({ value, options, onChange, disabled = false, className, ...aria }: ChoiceGridProps<T>): ReactNode {
  const group = useRef<HTMLDivElement>(null);
  const current = options.findIndex((option) => option.value === value);

  const choose = (index: number): void => {
    const option = options[index];
    if (option && option.value !== value) onChange(option.value);
  };

  const step = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || isComposingKey(event.nativeEvent)) return;
    const next = nextChoice(event.key, index, options.length, getComputedStyle(event.currentTarget).direction === 'rtl');
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    group.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
    choose(next);
  };

  return (
    <TipGroup>
      <div ref={group} role="radiogroup" aria-label={aria['aria-label']} aria-disabled={disabled || undefined} className={cn('flex flex-wrap gap-0.5', className)}>
        {options.map((option, index) => (
          <Tip key={option.value} label={option.label}>
            <button
              type="button"
              role="radio"
              aria-checked={index === current}
              aria-label={option.label}
              tabIndex={index === Math.max(current, 0) ? 0 : -1}
              disabled={disabled}
              className={cn(
                'flex size-7 shrink-0 items-center justify-center rounded-[6px] outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-chrome-accent disabled:opacity-40 [@media(pointer:coarse)]:size-8',
                index === current ? 'bg-chrome-pressed text-chrome-pressed-fg' : 'text-chrome-fg hover:bg-chrome-hover',
              )}
              onClick={() => choose(index)}
              onKeyDown={(event) => step(event, index)}
            >
              {option.picture}
            </button>
          </Tip>
        ))}
      </div>
    </TipGroup>
  );
}
