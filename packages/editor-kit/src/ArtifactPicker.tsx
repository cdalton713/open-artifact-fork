/**
 * The artifact picker: a search field over the reader's artifacts, which also takes a pasted link. It fills the
 * popover or dialog it is put in; what it finds and when Enter takes it is `artifact-picker.ts`.
 */

import { Autocomplete } from '@base-ui/react/autocomplete';
import { ChevronLeft, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { cn, isComposingKey } from '@openartifactsai/ui';
import { ArtifactTypeIcon } from './artifact-icons.tsx';
import { createArtifactPicker, type ArtifactChoice, type ArtifactPickerSource } from './artifact-picker.ts';
import { uiText } from './language.ts';

/** How a choice was made: a person at the keyboard goes on from there. */
export type ArtifactPickedBy = 'pointer' | 'keyboard';

export interface ArtifactPickerProps {
  /** Read once, as the picker opens. */
  source: ArtifactPickerSource;
  onPick(choice: ArtifactChoice, by: ArtifactPickedBy): void;
  /** The search field, for the popup's first focus. */
  inputRef?: RefObject<HTMLInputElement | null>;
  /** The way back to what the picker took the place of, above the field. */
  back?: { label: string; go(): void };
  className?: string;
}

export function ArtifactPicker({ source, onPick, inputRef, back, className }: ArtifactPickerProps): ReactNode {
  const [picker] = useState(() => createArtifactPicker(source));
  const ownInput = useRef<HTMLInputElement>(null);
  const field = inputRef ?? ownInput;
  const backButton = useRef<HTMLButtonElement>(null);
  useEffect(() => () => picker.close(), [picker]);
  const { text, choices, searching, nothing } = useSyncExternalStore(picker.subscribe, picker.state);
  // Tab goes between the field and the way back only: the rows are the arrow keys'.
  const holdTab = (event: KeyboardEvent): void => {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    (document.activeElement === field.current ? backButton.current ?? field.current : field.current)?.focus();
  };
  const label = source.search ? uiText('Search by title or paste a link') : uiText('Paste a link to an artifact');
  return (
    <Autocomplete.Root
      inline
      open
      mode="none"
      autoHighlight="always"
      items={choices}
      itemToStringValue={(choice: ArtifactChoice) => choice.title}
      value={text}
      onValueChange={(next, details) => {
        if (details.reason !== 'item-press') picker.type(next);
      }}
    >
      <div className={cn('flex min-h-0 flex-col', className)} data-open-artifacts-artifact-picker="" onKeyDownCapture={holdTab}>
        {back ? (
          <button
            ref={backButton}
            type="button"
            className="mb-1.5 flex h-7 items-center gap-1 self-start rounded-[8px] pl-1 pr-2 text-[13px] text-chrome-secondary outline-none hover:bg-chrome-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-chrome-accent"
            onClick={back.go}
          >
            <ChevronLeft aria-hidden="true" className="size-4" strokeWidth={1.5} />
            {back.label}
          </button>
        ) : null}
        <Autocomplete.Input
          ref={field}
          aria-label={label}
          placeholder={label}
          autoComplete="off"
          spellCheck={false}
          className="h-8 w-full shrink-0 rounded-[8px] bg-chrome-hover px-2.5 text-[13px] text-chrome-fg outline-none placeholder:text-chrome-muted focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-chrome-accent"
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.repeat || isComposingKey(event.nativeEvent)) return;
            // A highlighted row is the list's own to take.
            if (event.currentTarget.getAttribute('aria-activedescendant')) return;
            event.preventDefault();
            event.preventBaseUIHandler();
            picker.takeFirst((choice) => onPick(choice, 'keyboard'));
          }}
        />
        <div aria-busy={searching} className="mt-1 min-h-0 overflow-y-auto" style={{ maxHeight: 320 }}>
          <Autocomplete.List aria-label={uiText('Search results')} className="outline-none">
            {(choice: ArtifactChoice) => (
              <Autocomplete.Item
                key={choice.href}
                value={choice}
                className="flex cursor-default select-none items-start gap-2.5 rounded-[8px] px-2.5 py-1.5 text-[13px] leading-5 text-chrome-fg outline-none data-[highlighted]:bg-chrome-hover"
                onClick={(event) => onPick(choice, event.detail === 0 ? 'keyboard' : 'pointer')}
              >
                <ArtifactTypeIcon type={choice.type} className="mt-0.5 text-chrome-secondary" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{choice.title}</span>
              </Autocomplete.Item>
            )}
          </Autocomplete.List>
          {searching && choices.length === 0 ? (
            <div className="flex justify-center py-6">
              <Loader2 aria-hidden="true" className="size-4 animate-spin text-chrome-muted motion-reduce:animate-none" />
            </div>
          ) : null}
          <div role="status">
            {nothing ? <p className="px-2.5 py-1.5 text-[13px] leading-5 text-chrome-muted">{uiText('No matches. Try a link to the artifact.')}</p> : null}
          </div>
        </div>
      </div>
    </Autocomplete.Root>
  );
}
