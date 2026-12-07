/**
 * A searchable model picker for a tier model: a field that opens a list under it with a search box, the count, the
 * "default" row, and "Use “typed”" for a model the list does not have yet. Arrow keys move, Enter picks, Escape
 * closes; either gives the keyboard back to the field. The logic is `pickerRows` (logic/model-picker.ts).
 */
import type { ModelCatalogEntry } from '@openartifactsai/protocol';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Icon, ICON } from '../look.tsx';
import { pickerRows, type PickerRow } from './logic/model-picker.ts';
import { useSettings } from './shared.tsx';

/** The most rows drawn at once: a long list is narrowed by the search. */
const ROWS_SHOWN = 200;

/** Props of {@link ModelPicker}. */
export interface ModelPickerProps {
  /** The chosen model, or `''`: the default row. */
  value: string;
  onChange(value: string): void;
  label: string;
  models: readonly ModelCatalogEntry[];
  /** The `''` row's words (`The app’s default`, `Same as the default`); none: a model must be picked. */
  defaultLabel?: string;
  loading?: boolean;
  /** Why the list could not be read (a name can still be typed). */
  error?: string;
  onRefresh?(): void;
  /** On the trigger, for tests (`data-model-picker`). */
  name?: string;
  /** The field's id, for its `<label htmlFor>`. */
  id?: string;
}

export function ModelPicker({ value, onChange, label, models, defaultLabel, loading, error, onRefresh, name, id }: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLButtonElement>(null);
  /** Closes the list from its keys or a pick: the keyboard goes back to the field (a press outside keeps where it went). */
  const closeToField = () => {
    setOpen(false);
    field.current?.focus();
  };
  const entry = value ? models.find((m) => m.id === value) : undefined;
  const text = value ? (entry?.label ?? value) : (defaultLabel ?? '');

  // A press outside closes the list.
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [open]);

  return (
    <div className="oa-set-picker" ref={box}>
      <button
        ref={field}
        id={id}
        type="button"
        className="oa-set-picker-field"
        aria-label={`${label}: ${text}`}
        aria-expanded={open}
        data-model-picker={name}
        data-value={value}
        onClick={() => setOpen((was) => !was)}
      >
        <span className="oa-set-picker-text" data-empty={!value}>
          {text}
        </span>
        {entry?.label && <span className="oa-set-picker-id">{value}</span>}
        <span className="oa-set-picker-chev" aria-hidden="true">
          <Icon d={ICON.chevron} size={12} />
        </span>
      </button>
      {open && (
        <ModelList
          label={label}
          value={value}
          models={models}
          defaultLabel={defaultLabel}
          loading={loading}
          error={error}
          onRefresh={onRefresh}
          onClose={closeToField}
          onPick={(next) => {
            onChange(next);
            closeToField();
          }}
        />
      )}
    </div>
  );
}

function ModelList({
  label,
  value,
  models,
  defaultLabel,
  loading,
  error,
  onRefresh,
  onClose,
  onPick,
}: Pick<ModelPickerProps, 'label' | 'value' | 'models' | 'defaultLabel' | 'loading' | 'error' | 'onRefresh'> & { onClose(): void; onPick(value: string): void }) {
  const { t, lang } = useSettings();
  const id = useId();
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => pickerRows(models, query, { allowDefault: defaultLabel !== undefined }).slice(0, ROWS_SHOWN), [models, query, defaultLabel]);
  const valueOf = (row: PickerRow): string => (row.kind === 'default' ? '' : row.id);
  const selected = rows.findIndex((row) => valueOf(row) === value);
  const [active, setActive] = useState(Math.max(0, selected));
  useEffect(() => input.current?.focus(), []);
  // After a search the first row is the closest.
  const searched = useRef(false);
  useEffect(() => {
    if (searched.current) setActive(0);
    searched.current = true;
  }, [rows]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // An input method's keys belong to its candidates.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 };
    const by = moves[event.key];
    if (by !== undefined) {
      event.preventDefault();
      if (rows.length) setActive((at) => Math.min(rows.length - 1, Math.max(0, at + by)));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const row = rows[active];
      if (row) onPick(valueOf(row));
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };
  const optionId = (index: number) => `${id}-opt-${index}`;

  return (
    <div className="oa-set-picker-pop" aria-label={label} data-model-picker-list="">
      <div className="oa-set-picker-search">
        <Icon d={ICON.search} size={13} />
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={rows[active] ? optionId(active) : undefined}
          aria-label={t('pickerSearch')}
          placeholder={t('pickerSearch')}
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>
      <div className="oa-set-picker-status">
        <span role="status">
          {loading ? (
            <>
              <span className="oa-spinner" aria-hidden="true" />
              {t('pickerLoading')}
            </>
          ) : error ? (
            <span data-tone="warning">{t('pickerListFailed', { error })}</span>
          ) : models.length ? (
            t('pickerCount', { count: new Intl.NumberFormat(lang).format(models.length) })
          ) : null}
        </span>
        {onRefresh && (
          <button
            type="button"
            className="oa-set-icon-btn"
            aria-label={t('pickerRefresh')}
            title={t('pickerRefresh')}
            disabled={loading}
            data-model-picker-refresh=""
            onClick={() => {
              onRefresh();
              input.current?.focus();
            }}
          >
            <Icon d={ICON.refresh} size={12} />
          </button>
        )}
      </div>
      <div ref={list} id={`${id}-list`} role="listbox" aria-label={t('pickerSearch')} className="oa-set-picker-list">
        {rows.map((row, index) => (
          <div
            key={row.key}
            id={optionId(index)}
            role="option"
            aria-selected={index === active}
            data-index={index}
            data-active={index === active}
            data-model-option={valueOf(row)}
            className="oa-set-picker-row"
            onPointerMove={() => index !== active && setActive(index)}
            onClick={() => onPick(valueOf(row))}
          >
            <span className="oa-set-picker-tick">{index === selected && <Icon d={ICON.tick} size={12} />}</span>
            {row.kind === 'default' ? (
              <span className="oa-set-picker-name" data-muted="true">
                {defaultLabel}
              </span>
            ) : row.kind === 'typed' ? (
              <span className="oa-set-picker-name">{t('pickerUseTyped', { model: row.id })}</span>
            ) : (
              <>
                <span className="oa-set-picker-name">{row.label ?? row.id}</span>
                {row.label && <span className="oa-set-picker-id">{row.id}</span>}
              </>
            )}
          </div>
        ))}
        {!rows.length && <div className="oa-set-picker-none">{t('pickerNoMatch')}</div>}
      </div>
    </div>
  );
}
