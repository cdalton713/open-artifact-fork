/** The font menu at the foot of the page: a Headings list and a Text list, each with its chosen font and, when long, a search. */
import { ChromeButton, ChromeMenu, ChromeMenuItem, ChromeMenuLabel, ChromeMenuSeparator, ChromeSubmenu } from '@openartifactsai/editor-kit/react';
import type { DocFont } from '@openartifactsai/docs-core';
import { Search, Type } from 'lucide-react';
import { Fragment, type KeyboardEvent, type ReactNode, useState } from 'react';
import { type DocDisplay, useDisplay, useDocs } from '../app/store.ts';
import { writeDisplay } from './display.ts';
import { type FontChoice, fontLists, fontName, isSearchable, matchFonts } from './font-lists.ts';

type FontKey = 'headingFont' | 'textFont';

const GROUPS: ReadonlyArray<{ key: FontKey; label: string; testid: string }> = [
  { key: 'headingFont', label: 'Headings', testid: 'doc-font-headings' },
  { key: 'textFont', label: 'Text', testid: 'doc-font-text' },
];

const KIND_CLASS: Partial<Record<DocFont, string>> = {
  sans: 'font-[family-name:var(--doc-sans)]',
  serif: 'font-[family-name:var(--doc-serif)]',
  mono: 'font-[family-name:var(--doc-mono)]',
};

function FontLabel({ font }: { font: FontChoice }): ReactNode {
  return font.stack ? (
    <span className="leading-none" style={{ fontFamily: font.stack, fontSizeAdjust: 'cap-height 0.7' }}>
      {font.name}
    </span>
  ) : (
    <span className={KIND_CLASS[font.font]}>{font.name}</span>
  );
}

export function FontControl(): ReactNode {
  const writable = useDocs(state => state.writable);
  const display = useDisplay();
  // What each list offers, fixed while the menu is open so picking a font doesn't move the rows.
  const [listed, setListed] = useState<Pick<DocDisplay, FontKey>>(display);
  if (!writable) return null;
  const trigger = (
    <ChromeButton square aria-label="Font" className="data-[popup-open]:bg-chrome-hover" data-testid="doc-font-button">
      <Type className="size-4" strokeWidth={1.75} />
    </ChromeButton>
  );
  return (
    <ChromeMenu
      trigger={trigger}
      tip={{ label: 'Font', side: 'top' }}
      side="top"
      align="start"
      onOpenChange={open => {
        if (open) setListed({ headingFont: display.headingFont, textFont: display.textFont });
      }}
    >
      {GROUPS.map(({ key, label, testid }) => (
        <FontSubmenu key={key} label={label} lists={fontLists(listed[key])} chosen={display[key]} onPick={font => void writeDisplay(key, font)} testid={testid} />
      ))}
    </ChromeMenu>
  );
}

interface FontSubmenuProps {
  label: string;
  lists: FontChoice[][];
  chosen: DocFont;
  onPick(font: DocFont): void;
  testid: string;
}

function FontSubmenu({ label, lists, chosen, onPick, testid }: FontSubmenuProps): ReactNode {
  const [query, setQuery] = useState('');
  const searchable = isSearchable(lists);
  const item = (font: FontChoice) => (
    <ChromeMenuItem key={font.font} checked={font.font === chosen} closeOnClick={false} onSelect={() => onPick(font.font)}>
      <FontLabel font={font} />
    </ChromeMenuItem>
  );
  const matched = query.trim() ? matchFonts(lists, query) : null;
  return (
    <ChromeSubmenu
      label={
        <span className="flex min-w-0 items-center gap-3" data-testid={testid}>
          <span className="flex-1">{label}</span>
          <span className="max-w-30 truncate text-[12px] text-chrome-muted">{fontName(chosen)}</span>
        </span>
      }
      className="max-h-[min(420px,var(--available-height))] min-w-[200px] overflow-y-auto"
    >
      {searchable ? <FontSearch query={query} onQuery={setQuery} /> : null}
      {matched ? (
        matched.length ? (
          <div role="group">{matched.map(item)}</div>
        ) : (
          <div role="status">
            <ChromeMenuLabel>No fonts match</ChromeMenuLabel>
          </div>
        )
      ) : (
        <div role="group" aria-label={label}>
          {lists
            .filter(list => list.length > 0)
            .map((list, index) => (
              <Fragment key={list[0]!.font}>
                {index > 0 ? <ChromeMenuSeparator /> : null}
                {list.map(item)}
              </Fragment>
            ))}
        </div>
      )}
    </ChromeSubmenu>
  );
}

/** Typing filters the list; the arrow keys, Tab and Escape still move through and close the menu. */
function FontSearch({ query, onQuery }: { query: string; onQuery(query: string): void }): ReactNode {
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (['ArrowDown', 'ArrowUp', 'Escape', 'Tab'].includes(event.key)) return;
    event.stopPropagation();
  };
  return (
    <div className="mb-1 flex h-8 items-center gap-2 rounded-[8px] bg-chrome-hover px-2.5">
      <Search className="size-4 shrink-0 text-chrome-muted" strokeWidth={1.75} aria-hidden />
      <input
        type="text"
        value={query}
        placeholder="Search fonts"
        aria-label="Search fonts"
        className="min-w-0 flex-1 bg-transparent text-[14px] text-chrome-fg outline-none placeholder:text-chrome-muted"
        onChange={event => onQuery(event.target.value)}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}
