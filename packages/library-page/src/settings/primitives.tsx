/**
 * The settings view's building blocks: a group (a title over a card of rows), a row (its words on the left, its control
 * on the right), and the controls. The shared sections are drawn with them, and so is a host's own section, so that
 * one looks like the others. Every block passes other attributes (`data-*`, `id`, `aria-*`) to its element.
 */
import type { ButtonHTMLAttributes, HTMLAttributes, KeyboardEvent, ReactNode, SelectHTMLAttributes } from 'react';

/** A group: a small title (with an action on its right) over a card. */
export function SettingsGroup({ title, action, children, className, ...rest }: { title?: ReactNode; action?: ReactNode; children: ReactNode } & Omit<HTMLAttributes<HTMLElement>, 'title'>) {
  return (
    <section className={className ? `oa-set-group ${className}` : 'oa-set-group'} {...rest}>
      {(title || action) && (
        <div className="oa-set-group-head">
          {title && <h3>{title}</h3>}
          {action && <div className="oa-set-group-action">{action}</div>}
        </div>
      )}
      <div className="oa-set-card">{children}</div>
    </section>
  );
}

/**
 * A row of a group's card: the label and a hint on the left, under them anything else (`detail`: a note, a list), and
 * the control (`children`) on the right. `labelFor` makes the label a `<label>` of that control.
 */
export function SettingsRow({
  label,
  hint,
  detail,
  labelFor,
  labelId,
  children,
  className,
  ...rest
}: { label?: ReactNode; hint?: ReactNode; detail?: ReactNode; labelFor?: string; labelId?: string; children?: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={className ? `oa-set-row ${className}` : 'oa-set-row'} {...rest}>
      {(label || hint || detail) && (
        <div className="oa-set-row-text">
          {label &&
            (labelFor ? (
              <label className="oa-set-label" htmlFor={labelFor} id={labelId}>
                {label}
              </label>
            ) : (
              <span className="oa-set-label" id={labelId}>
                {label}
              </span>
            ))}
          {hint && <span className="oa-set-hint">{hint}</span>}
          {detail}
        </div>
      )}
      {children !== undefined && children !== null && children !== false && <div className="oa-set-row-control">{children}</div>}
    </div>
  );
}

/** An on/off switch. */
export function SettingsSwitch({
  checked,
  onChange,
  className,
  ...rest
}: { checked: boolean; onChange(next: boolean): void } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'role' | 'type'>) {
  return (
    <button type="button" role="switch" aria-checked={checked} className={className ? `oa-set-switch ${className}` : 'oa-set-switch'} onClick={() => onChange(!checked)} {...rest}>
      <span aria-hidden="true" />
    </button>
  );
}

/** One choice of a {@link SettingsSegmented} or a {@link SettingsSelect}. */
export interface SettingsChoice<T extends string = string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
}

/** Arrow keys step to the next choice (or the one before), Home and End to the first and last. */
const SEGMENT_STEPS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * A row of choices, one of them on (a radio group). Each button carries its value as `data-value`. Tab stops once, at
 * the choice that is on (the first one that can be chosen when none is); the arrow keys, Home and End move to another
 * choice and choose it, passing over those that are off.
 */
export function SettingsSegmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
  className,
  ...rest
}: { value: T; options: readonly SettingsChoice<T>[]; onChange(next: T): void; disabled?: boolean } & Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'role'>) {
  const usable = options.filter((option) => !disabled && !option.disabled);
  const stop = usable.find((option) => option.value === value) ?? usable[0];
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    rest.onKeyDown?.(event);
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || usable.length === 0) return;
    const at = usable.findIndex((option) => option.value === value);
    const step = SEGMENT_STEPS[event.key];
    let next: SettingsChoice<T> | undefined;
    if (step !== undefined) next = usable[at < 0 ? 0 : (at + step + usable.length) % usable.length];
    else if (event.key === 'Home') next = usable[0];
    else if (event.key === 'End') next = usable[usable.length - 1];
    if (next === undefined) return;
    event.preventDefault();
    event.currentTarget.querySelector<HTMLElement>(`[role="radio"][data-value="${CSS.escape(next.value)}"]`)?.focus();
    if (next.value !== value) onChange(next.value);
  };
  return (
    <div role="radiogroup" className={className ? `oa-set-segmented ${className}` : 'oa-set-segmented'} {...rest} onKeyDown={onKeyDown}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          tabIndex={option === stop ? 0 : -1}
          data-value={option.value}
          disabled={disabled || option.disabled}
          onClick={() => option.value !== value && onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** A drop-down: its choices (`options`, or `<option>`s as children), and the value picked. */
export function SettingsSelect({
  options,
  onChange,
  children,
  className,
  ...rest
}: { options?: readonly SettingsChoice[]; onChange(next: string): void; children?: ReactNode } & Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange'>) {
  return (
    <select className={className ? `oa-set-select ${className}` : 'oa-set-select'} onChange={(event) => onChange(event.target.value)} {...rest}>
      {options?.map((option) => (
        <option key={option.value} value={option.value} disabled={option.disabled}>
          {typeof option.label === 'string' ? option.label : String(option.value)}
        </option>
      ))}
      {children}
    </select>
  );
}

/** A button: `default` (outlined), `primary` (the accent), `quiet` (no border) or `danger`. */
export function SettingsButton({
  variant = 'default',
  className,
  type = 'button',
  ...rest
}: { variant?: 'default' | 'primary' | 'quiet' | 'danger' } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} className={className ? `oa-set-btn ${className}` : 'oa-set-btn'} data-variant={variant} {...rest} />;
}

/** A line of small text: a remark (`info`), or how something went (`success`, `warning`, `danger`, which is an alert). */
export function SettingsNote({ tone = 'info', className, children, ...rest }: { tone?: 'info' | 'success' | 'warning' | 'danger'; children: ReactNode } & HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p className={className ? `oa-set-note ${className}` : 'oa-set-note'} data-tone={tone} {...(tone === 'danger' ? { role: 'alert' } : {})} {...rest}>
      {children}
    </p>
  );
}
