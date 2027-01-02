/** A select with a search field over its list, optional group headings and a row of its own under the list. */
import { Combobox } from '@base-ui/react/combobox';
import { Check, ChevronDown } from 'lucide-react';
import { useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { cn } from './cn.ts';
import { useControlLabels } from './control-language.ts';
import { useEscapeHandoffRef } from './escape-to-popup.ts';
import { INPUT_CLASS } from './fields.tsx';
import { POPUP_CLASS } from './menu.tsx';

/** One option of {@link SearchSelect}. */
export interface SearchSelectOption {
  value: string;
  label: ReactNode;
  /** Neighbouring options of the same group share a heading. */
  group?: string;
  style?: CSSProperties;
  /** Listed but not to be picked; `title` says why. */
  disabled?: boolean;
  title?: string;
  /** Small text after the label, and what it means. */
  detail?: { text: string; tip: string };
}

/** Class names for the parts of a {@link SearchSelect}, for an editor with its own look. */
export interface SearchSelectLook {
  trigger?: string;
  popup?: string;
  search?: string;
  empty?: string;
  heading?: string;
  item?: string;
  check?: string;
  detail?: string;
}

const LOOK: Required<SearchSelectLook> = {
  trigger: `${INPUT_CLASS} flex items-center justify-between gap-1 text-left`,
  popup: `${POPUP_CLASS} flex max-h-[min(420px,var(--available-height))] min-w-[max(var(--anchor-width),13rem)] max-w-[var(--available-width)] flex-col`,
  search: `${INPUT_CLASS} mb-1 shrink-0`,
  empty: 'px-2 py-1.5 text-fg-muted empty:hidden',
  heading: 'px-2 pb-1 pt-2 text-[11px] font-medium text-fg-subtle',
  item: 'flex min-h-7 cursor-default select-none items-center gap-2 rounded-md px-2 py-1 outline-none data-[highlighted]:bg-hover data-[disabled]:text-fg-subtle',
  check: 'size-3.5',
  detail: 'ml-auto shrink-0 pl-2 text-[11px] text-fg-subtle',
};

/** Props of {@link SearchSelect}. */
export interface SearchSelectProps {
  value: string | null;
  options: readonly SearchSelectOption[];
  onChange: (value: string) => void;
  placeholder?: ReactNode;
  /** Name and placeholder of the search field. */
  searchLabel?: string;
  /** Said when nothing matches the search. */
  noMatches?: string;
  /** An option for what was typed, listed last; `matching` counts the options that match it. */
  foundFor?: (typed: string, matching: number) => SearchSelectOption | null;
  /** Below the list, inside the popup. */
  footer?: ReactNode | ((menu: { close(): void }) => ReactNode);
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  /** Draws the trigger's content; the default is the label and a chevron. */
  face?: (current: SearchSelectOption | undefined, detailId: string) => ReactNode;
  look?: SearchSelectLook;
  className?: string;
  'aria-label'?: string;
}

const nameOf = (option: SearchSelectOption): string => (typeof option.label === 'string' ? option.label : option.value);

interface OptionGroup {
  value: string;
  items: string[];
}

/** The options' values under their headings, in order; null when no option has a group. */
function groupsOf(options: readonly SearchSelectOption[]): OptionGroup[] | null {
  if (!options.some((option) => option.group !== undefined)) return null;
  const groups: OptionGroup[] = [];
  for (const { group = '', value } of options) {
    const last = groups.at(-1);
    if (last?.value === group) last.items.push(value);
    else groups.push({ value: group, items: [value] });
  }
  return groups;
}

/**
 * A select whose list a search field narrows: typing keeps the options whose
 * name holds the text, arrow keys move, Enter picks.
 */
export function SearchSelect({
  value,
  options,
  onChange,
  placeholder = '\u2014',
  searchLabel,
  noMatches,
  foundFor,
  footer,
  onOpenChange,
  disabled,
  face,
  look,
  className,
  ...aria
}: SearchSelectProps) {
  const { uiText } = useControlLabels();
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const handoffRef = useEscapeHandoffRef();
  const classes = { ...LOOK, ...look };
  const query = typed.trim();
  const matching = query ? options.filter((option) => nameOf(option).toLowerCase().includes(query.toLowerCase())).length : 0;
  const found = query ? (foundFor?.(query, matching) ?? null) : null;
  const all = found ? [...options, found] : options;
  const byValue = new Map(all.map((option) => [option.value, option]));
  const groups = useMemo(() => groupsOf(all), [options, found?.value]);
  const current = value === null ? undefined : byValue.get(value);
  const label = searchLabel ?? uiText('Search');

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setTyped('');
    onOpenChange?.(next);
  };

  const row = (item: string) => {
    const option = byValue.get(item);
    return (
      <Combobox.Item key={item} value={item} disabled={option?.disabled} title={option?.title} className={classes.item}>
        <span className="flex size-4 shrink-0 items-center justify-center">
          <Combobox.ItemIndicator>
            <Check className={classes.check} strokeWidth={2.25} />
          </Combobox.ItemIndicator>
        </span>
        <span className="truncate" style={option?.style}>
          {option?.label ?? item}
        </span>
        {option?.detail ? (
          <span className={classes.detail} title={option.detail.tip}>
            {option.detail.text}
            <span className="sr-only">. {option.detail.tip}</span>
          </span>
        ) : null}
      </Combobox.Item>
    );
  };

  return (
    <Combobox.Root
      items={groups ?? all.map((option) => option.value)}
      value={current ? value : null}
      onValueChange={(next: string | null) => next !== null && onChange(next)}
      itemToStringLabel={(item: string) => {
        const option = byValue.get(item);
        return option ? nameOf(option) : item;
      }}
      inputValue={typed}
      onInputValueChange={(next) => setTyped(next)}
      open={open}
      onOpenChange={changeOpen}
      autoHighlight
      disabled={disabled}
    >
      <Combobox.Trigger
        aria-label={aria['aria-label']}
        aria-describedby={current?.detail ? detailId : undefined}
        data-ui-field={look ? undefined : ''}
        className={cn(classes.trigger, className)}
      >
        {face ? (
          face(current, detailId)
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate" style={current?.style}>
              {current?.label ?? <span className="text-fg-subtle">{value || placeholder}</span>}
            </span>
            {current?.detail ? (
              <span id={detailId} className="shrink-0 text-[11px] text-fg-subtle" title={current.detail.tip}>
                {current.detail.text}
                <span className="sr-only">. {current.detail.tip}</span>
              </span>
            ) : null}
            <ChevronDown className="size-3.5 shrink-0 text-fg-subtle" />
          </>
        )}
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} className="z-[1000]">
          <Combobox.Popup ref={handoffRef} className={classes.popup}>
            <Combobox.Input aria-label={label} placeholder={label} autoComplete="off" spellCheck={false} className={classes.search} />
            <Combobox.Empty className={classes.empty}>{noMatches ?? uiText('No matches')}</Combobox.Empty>
            <Combobox.List aria-label={aria['aria-label']} className="min-h-0 flex-1 overflow-y-auto">
              {groups
                ? (group: OptionGroup) => (
                    <Combobox.Group key={group.value} items={group.items}>
                      {group.value ? <Combobox.GroupLabel className={classes.heading}>{group.value}</Combobox.GroupLabel> : null}
                      <Combobox.Collection>{row}</Combobox.Collection>
                    </Combobox.Group>
                  )
                : row}
            </Combobox.List>
            {typeof footer === 'function' ? footer({ close: () => changeOpen(false) }) : footer}
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
