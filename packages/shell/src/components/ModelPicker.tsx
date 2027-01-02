/**
 * A searchable model picker for a source's tier models: a field that opens a popover with a search box and the list
 * (virtualized: an agent app may list hundreds), its count, the "default" row, and "Use “typed”" for a model the list
 * does not have yet. Arrow keys move, Enter picks, Escape closes. The logic is in `lib/model-picker.ts`.
 */

import { Popover as BasePopover } from '@base-ui/react/popover';
import type { ModelCatalogEntry } from '@openartifactsai/protocol';
import { POPUP_CLASS, cn, isComposingKey, preventRepeatedActivation, watchPopupBack } from '@openartifactsai/ui';
import { Check, ChevronDown, LoaderCircle, RefreshCw, Search } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { t } from '../lib/i18n.ts';
import { pickerRows, type PickerRow } from '../lib/model-picker.ts';

const ROW_HEIGHT = 30;
const LIST_MAX = 300;
const OVERSCAN = 6;

/** Props of {@link ModelPicker}. */
export interface ModelPickerProps {
  /** The chosen model, or `''`: the default row. */
  value: string;
  onChange(value: string): void;
  'aria-label': string;
  /** The models to offer. */
  models: readonly ModelCatalogEntry[];
  /** The `''` row's words (`The app’s default`, `Same as default`); none: a model must be picked. */
  defaultLabel?: string;
  /** The list is being read. */
  loading?: boolean;
  /** Why the list could not be read (a name can still be typed). */
  error?: string;
  /** Read the list again. */
  onRefresh?(): void;
  /** Called as the list opens (to read a list only when it is wanted). */
  onOpen?(): void;
  /** Set on the trigger, for tests (`data-model-picker`). */
  name?: string;
  className?: string;
}

/** The field and its popover. */
export function ModelPicker({ value, onChange, models, defaultLabel, loading, error, onRefresh, onOpen, name, className, ...aria }: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const label = aria['aria-label'];
  const entry = value ? models.find((m) => m.id === value) : undefined;
  const text = value ? (entry?.label ? `${entry.label}` : value) : (defaultLabel ?? '');
  return (
    <BasePopover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) onOpen?.();
      }}
    >
      <BasePopover.Trigger
        data-model-picker={name}
        data-value={value}
        onKeyDown={preventRepeatedActivation}
        render={
          <button
            type="button"
            aria-label={`${label}: ${text}`}
            className={cn(
              'flex h-8 w-full min-w-0 items-center gap-1 rounded-control border border-line bg-surface-2 pl-2 pr-1.5 text-left text-[13px] text-fg outline-none',
              'focus-visible:border-accent data-[popup-open]:border-accent',
              className,
            )}
          >
            <span className={cn('min-w-0 flex-1 truncate', !value && 'text-fg-muted')}>{text}</span>
            {entry?.label ? <span className="shrink-0 truncate text-[11px] text-fg-subtle">{value}</span> : null}
            <ChevronDown className="size-3.5 shrink-0 text-fg-subtle" />
          </button>
        }
      />
      <BasePopover.Portal>
        <BasePopover.Positioner side="bottom" align="start" sideOffset={6} collisionPadding={8} className="z-[1000]">
          <BasePopover.Popup ref={watchPopupBack} aria-label={label} className={cn(POPUP_CLASS, 'w-[min(22rem,calc(100vw-2rem))] p-0')}>
            {open ? (
              <ModelList
                value={value}
                models={models}
                defaultLabel={defaultLabel}
                loading={loading}
                error={error}
                onRefresh={onRefresh}
                onPick={(next) => {
                  onChange(next);
                  setOpen(false);
                }}
              />
            ) : null}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}

/** The popover's body. */
function ModelList({
  value,
  models,
  defaultLabel,
  loading,
  error,
  onRefresh,
  onPick,
}: Pick<ModelPickerProps, 'value' | 'models' | 'defaultLabel' | 'loading' | 'error' | 'onRefresh'> & { onPick(value: string): void }) {
  const id = useId();
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const rows = useMemo(() => pickerRows(models, query, { allowDefault: defaultLabel !== undefined }), [models, query, defaultLabel]);
  const valueOf = (row: PickerRow): string => (row.kind === 'default' ? '' : row.id);
  const selectedIndex = rows.findIndex((row) => valueOf(row) === value && (row.kind !== 'default' || defaultLabel !== undefined));
  const [active, setActive] = useState(0);
  const height = Math.min(LIST_MAX, Math.max(1, rows.length) * ROW_HEIGHT + 8);

  useEffect(() => inputRef.current?.focus(), []);

  const scrollToRow = (index: number, mode: 'nearest' | 'center' = 'nearest'): void => {
    const list = listRef.current;
    if (!list || index < 0) return;
    const top = index * ROW_HEIGHT;
    const view = list.clientHeight || height;
    if (mode === 'center') list.scrollTop = Math.max(0, top - view / 2 + ROW_HEIGHT / 2);
    else if (top < list.scrollTop) list.scrollTop = top;
    else if (top + ROW_HEIGHT > list.scrollTop + view) list.scrollTop = top + ROW_HEIGHT - view;
    setScrollTop(list.scrollTop);
  };

  // Start on the current model; after a search, on the first row.
  const started = useRef(false);
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      const start = selectedIndex >= 0 ? selectedIndex : 0;
      setActive(start);
      requestAnimationFrame(() => scrollToRow(start, 'center'));
      return;
    }
    setActive(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  const move = (by: number): void => {
    if (!rows.length) return;
    const next = Math.min(rows.length - 1, Math.max(0, active + by));
    setActive(next);
    scrollToRow(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (isComposingKey(event.nativeEvent)) return;
    const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 };
    const by = moves[event.key];
    if (by !== undefined) {
      event.preventDefault();
      move(by);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const row = rows[active];
      if (row) onPick(valueOf(row));
    }
  };

  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scrollTop + LIST_MAX) / ROW_HEIGHT) + OVERSCAN);
  const listId = `${id}-list`;
  const optionId = (index: number): string => `${id}-opt-${index}`;
  const count = models.length;

  return (
    <div className="flex flex-col" data-model-picker-list="">
      <div className="flex items-center gap-1.5 border-b border-line px-2.5">
        <Search className="size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
        <input
          ref={inputRef}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={rows[active] ? optionId(active) : undefined}
          aria-label={t('pickerSearch')}
          placeholder={t('pickerSearch')}
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (listRef.current) listRef.current.scrollTop = 0;
            setScrollTop(0);
          }}
          onKeyDown={onKeyDown}
          className="h-9 min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-subtle"
        />
      </div>
      <div className="flex min-h-7 items-center gap-2 border-b border-line px-2.5 py-1 text-[11px] text-fg-muted">
        <span className="min-w-0 flex-1" role="status">
          {loading ? (
            <span className="inline-flex items-center gap-1">
              <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" />
              {t('pickerLoading')}
            </span>
          ) : error ? (
            <span className="text-warning">{t('pickerListFailed', { error })}</span>
          ) : count ? (
            t('pickerCount', { count })
          ) : null}
        </span>
        {onRefresh ? (
          <button
            type="button"
            aria-label={t('pickerRefresh')}
            title={t('pickerRefresh')}
            disabled={loading}
            data-model-picker-refresh=""
            onClick={() => {
              onRefresh();
              inputRef.current?.focus();
            }}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle outline-none hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent disabled:opacity-45"
          >
            <RefreshCw className="size-3" />
          </button>
        ) : null}
      </div>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={t('pickerSearch')}
        tabIndex={-1}
        className="relative overflow-y-auto p-1"
        style={{ height }}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      >
        <div style={{ height: rows.length * ROW_HEIGHT, position: 'relative' }}>
          {rows.slice(first, last).map((row, offset) => {
            const index = first + offset;
            const selected = index === selectedIndex;
            return (
              <div
                key={row.key}
                id={optionId(index)}
                role="option"
                aria-selected={index === active}
                aria-checked={selected}
                data-model-option={valueOf(row)}
                style={{ position: 'absolute', top: index * ROW_HEIGHT, left: 0, right: 0, height: ROW_HEIGHT }}
                onPointerMove={() => index !== active && setActive(index)}
                onClick={() => onPick(valueOf(row))}
                className={cn('flex cursor-default select-none items-center gap-2 rounded-md px-2 text-[13px]', index === active && 'bg-hover')}
              >
                <span className="flex size-4 shrink-0 items-center justify-center">{selected ? <Check className="size-3.5 text-accent" /> : null}</span>
                {row.kind === 'default' ? (
                  <span className="min-w-0 flex-1 truncate text-fg-muted">{defaultLabel}</span>
                ) : row.kind === 'typed' ? (
                  <span className="min-w-0 flex-1 truncate">{t('pickerUseTyped', { model: row.id })}</span>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate">{row.label ?? row.id}</span>
                    {row.label ? <span className="max-w-[45%] shrink-0 truncate text-[11px] text-fg-subtle">{row.id}</span> : null}
                  </>
                )}
              </div>
            );
          })}
        </div>
        {!rows.length ? <div className="px-3 py-1.5 text-center text-xs text-fg-subtle">{t('pickerNoMatch')}</div> : null}
      </div>
    </div>
  );
}
