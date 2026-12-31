/** The selection toolbar's formatting: text style and size, marks, colour and highlight, clearing them, lists, spacing, alignment and indent, and link. */
import {
  ChromeButton,
  ChromeMenu,
  ChromeMenuIconChoice,
  ChromeMenuIconRow,
  ChromeMenuItem,
  ChromeMenuLabel,
  ChromeMenuSegments,
  ChromeMenuSeparator,
  type ChromeSide,
  ToolButton,
} from '@openartifactsai/editor-kit/react';
import { Braces, Eraser, Link, Link2, List, ListCollapse, ListOrdered, ListTodo } from 'lucide-react';
import type { Command } from 'prosemirror-state';
import { colorParts, themeSwatches } from '@openartifactsai/docs-core';
import { announce } from '@openartifactsai/editor-kit';
import { type ReactElement, type ReactNode, useRef, useState } from 'react';
import { uiText } from '@openartifactsai/ui/language';
import {
  type ListKind,
  canClearFormatting,
  clearFormatting,
  indent,
  outdent,
  selectedListItems,
  setHighlight,
  setTextColor,
  toggleBold,
  toggleCode,
  toggleItalic,
  toggleList,
} from '../editor/commands.ts';
import { type FormatState, currentView, runOnEditor, useEditor } from '../editor/format.ts';
import { isToggle, toggleToggleList } from '../editor/toggles.ts';
import { ColorItems } from '../tables/CellMenu.tsx';
import { FILL_SEED } from '../tables/CustomFill.tsx';
import { cellInkOn } from '../tables/custom-fill.ts';
import { type SwatchModel, cellMenu, selectionCell } from '../tables/table-menu.ts';
import { CELL_COLORS } from '../tables/table-ops.ts';
import {
  DEFAULT_TEXT_ROW,
  HIGHLIGHT_OFF,
  HIGHLIGHT_ROWS,
  TEXT_COLOR_ROWS,
  fillCss,
  groundBehind,
  inkCss,
  inkOn,
  ownHighlight,
  ownTextColor,
  saidOwnHighlight,
  saidOwnText,
} from './colors.ts';
import { CustomColorInMenu } from './CustomColor.tsx';
import { formatChord } from './chords.ts';
import { startLinkEdit } from './links.ts';
import { copyPlaceLink } from './place-link.ts';
import { AlignMenu, Chevron, SpacingMenu, StyleMenu, UnderlineControls } from './StyleControls.tsx';
import { ToolbarIcon } from './ToolbarIcon.tsx';
import { useDarkMode, useResolvedDocTheme } from '../theme/store.ts';

const ICON = { className: 'size-[18px]', strokeWidth: 1.5 } as const;

const MARKS = {
  bold: { label: uiText('Bold'), chord: 'Mod-b', icon: <ToolbarIcon name="bold" />, command: toggleBold },
  italic: { label: uiText('Italic'), chord: 'Mod-i', icon: <ToolbarIcon name="italic" />, command: toggleItalic },
  code: { label: uiText('Code'), chord: 'Mod-e', icon: <Braces {...ICON} />, command: toggleCode },
};

const LISTS: ReadonlyArray<{ kind: ListKind; label: string; chord: string; Icon: typeof List }> = [
  { kind: 'bullet', label: uiText('Bulleted list'), chord: 'Mod-Shift-8', Icon: List },
  { kind: 'ordered', label: uiText('Numbered list'), chord: 'Mod-Shift-7', Icon: ListOrdered },
  { kind: 'check', label: uiText('Checklist'), chord: 'Mod-Shift-9', Icon: ListTodo },
];

/** Which of the bar's menus is open, so the bar stays while the editor has lost the focus to it. */
export interface MenuHold {
  onMenu(name: string, open: boolean): void;
  side: ChromeSide;
}

const run = (command: Command) => () => void runOnEditor(command);

const MIXED = 'linear-gradient(to right, transparent 50%, var(--doc-rule) 50%)';

/** A colour's row: a square of it, and a struck-out one for none. */
function RowSwatch({ css }: { css: string | null }): ReactNode {
  return (
    <span aria-hidden="true" className="block size-4 overflow-hidden rounded-[4px] ring-1 ring-inset ring-chrome-line" style={{ background: css ?? undefined }}>
      {css === null ? (
        <svg viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round">
          <path d="M4 12l8-8" />
        </svg>
      ) : null}
    </span>
  );
}

const SWATCH = 'flex size-5 items-center justify-end overflow-hidden rounded-[4px] border border-chrome-fg/20';

function TextSample({ color }: { color: FormatState['textColor'] }): ReactNode {
  const dark = useDarkMode();
  return (
    <span aria-hidden="true" className={SWATCH} style={{ background: color === undefined ? MIXED : undefined }}>
      <svg viewBox="0 0 18 18" fill="none" stroke={color ? inkCss(color, dark) : 'currentColor'} strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 13.5 9 4.5l4 9M6.5 10.5h5" />
      </svg>
    </span>
  );
}

/** Show a cell's background alongside the highlighted words when both are set. */
function FillSample({ format }: { format: FormatState }): ReactNode {
  const cell = useEditor(({ state }) => (state && format.inTable ? (selectionCell(state)?.cell.attrs.background as string | null) : null));
  const custom = cell && !CELL_COLORS.some(color => color.value === cell);
  const highlight = format.highlightColor;
  const dark = useDarkMode();
  return (
    <span aria-hidden="true" className={SWATCH} data-cell-swatch={cell ?? undefined} style={{ backgroundColor: custom ? cell : undefined }}>
      {highlight !== null ? (
        <span className={cell ? 'h-full w-1/2' : 'size-full'} style={{ background: highlight === undefined ? MIXED : fillCss(highlight, dark) }} />
      ) : !cell ? (
        <svg viewBox="0 0 18 18" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="opacity-50">
          <path d="M4.5 13.5l9-9" />
        </svg>
      ) : null}
    </span>
  );
}

/** Runs a colour choice and says what it set; choosing what the words already have does nothing. */
const choose = (command: Command, said: string, already: boolean) => () => {
  if (!already && runOnEditor(command)) announce(said);
};

type ColorTab = 'colors' | 'custom';

/** A colour menu: the menu's colours under one tab and a colour of one's own under the other, open on the one in use. */
function ColorMenu({ name, label, sample, own, custom, hold, children }: { name: string; label: string; sample: ReactNode; own: boolean; custom: ReactNode; hold: MenuHold; children: ReactNode }): ReactNode {
  const [tab, setTab] = useState<ColorTab>('colors');
  return (
    <ChromeMenu
      tip={{ label, side: hold.side }}
      onOpenChange={open => {
        if (open) setTab(own ? 'custom' : 'colors');
        hold.onMenu(name, open);
      }}
      trigger={
        <ChromeButton square aria-label={label}>
          {sample}
        </ChromeButton>
      }
    >
      <div data-kit="color-selector">
        <ChromeMenuSegments
          label={uiText('Color source')}
          value={tab}
          options={[
            { value: 'colors', label: uiText('Colors') },
            { value: 'custom', label: uiText('Custom') },
          ]}
          onChange={setTab}
        />
        {tab === 'colors' ? children : custom}
      </div>
    </ChromeMenu>
  );
}

/** Dark pages draw the named colour nearest to one's own, so nothing can be said there of how it reads. */
const darkNote = () => uiText('Dark pages show the closest standard color.');

/** The cell's fill, first in the menu while the selection is in a table. */
function CellColors({ model }: { model: SwatchModel }): ReactNode {
  return (
    <>
      <ChromeMenuLabel>{uiText('Cell')}</ChromeMenuLabel>
      <ColorItems
        current={model.current}
        onPick={value => {
          const view = currentView();
          if (view) model.pick(view, value);
        }}
      />
      <ChromeMenuSeparator />
    </>
  );
}

function TextColorMenu({ format, hold }: { format: FormatState; hold: MenuHold }): ReactNode {
  const theme = useResolvedDocTheme();
  const swatches = themeSwatches(theme.colors);
  const dark = useDarkMode();
  const { hex } = colorParts(format.textColor);
  const pickOwn = (picked: string) => {
    if (runOnEditor(setTextColor(ownTextColor(picked)), { keepFocus: true })) announce(saidOwnText(picked));
  };
  return (
    <ColorMenu
      name="textColor"
      label={uiText('Text color')}
      sample={<TextSample color={format.textColor} />}
      own={hex !== null}
      hold={hold}
      custom={
        <CustomColorInMenu
          of="ink"
          current={hex}
          seed={theme.colors.text}
          against={() => {
            const view = currentView();
            return view && !dark ? groundBehind(view, theme.colors.background) : null;
          }}
          note={dark ? darkNote() : undefined}
          onPick={pickOwn}
        />
      }
    >
      <ChromeMenuLabel>{uiText('Theme')}</ChromeMenuLabel>
      <div className="mb-1 flex items-center gap-1 px-2 py-1" role="group" aria-label={uiText('Theme text colors')}>
        {(
          [
            { label: uiText('Text'), said: uiText('Text color text'), key: null },
            { label: uiText('Muted text'), said: uiText('Text color muted text'), key: 'theme-muted' },
            { label: uiText('Accent (Light)'), said: uiText('Text color accent (light)'), key: 'theme-accent-light' },
            { label: uiText('Accent'), said: uiText('Text color accent'), key: 'theme-accent' },
            { label: uiText('Accent (Dark)'), said: uiText('Text color accent (dark)'), key: 'theme-accent-dark' },
          ] as const
        ).map(swatch => (
          <button
            key={swatch.label}
            type="button"
            title={swatch.label}
            aria-label={swatch.label}
            aria-pressed={format.textColor === swatch.key}
            onClick={choose(setTextColor(swatch.key), swatch.said, format.textColor === swatch.key)}
            className="size-5 rounded-full border border-chrome-line transition-transform hover:scale-110"
            style={{ background: swatch.key ? swatches[swatch.key] : theme.colors.text }}
          />
        ))}
      </div>
      <ChromeMenuSeparator />
      <ChromeMenuItem
        icon={<RowSwatch css={inkCss(null, dark)} />}
        checked={format.textColor === null}
        checkAt="end"
        onSelect={choose(setTextColor(null), DEFAULT_TEXT_ROW.said, format.textColor === null)}
      >
        {DEFAULT_TEXT_ROW.label}
      </ChromeMenuItem>
      {TEXT_COLOR_ROWS.map(row => (
        <ChromeMenuItem
          key={row.key}
          icon={<RowSwatch css={inkCss(row.key, dark)} />}
          checked={format.textColor === row.key}
          checkAt="end"
          onSelect={choose(setTextColor(row.key), row.said, format.textColor === row.key)}
        >
          {row.label}
        </ChromeMenuItem>
      ))}
    </ColorMenu>
  );
}

function FillColorMenu({ format, hold }: { format: FormatState; hold: MenuHold }): ReactNode {
  const state = useEditor(each => each.state);
  const cell = state && format.inTable ? (cellMenu(state, announce)?.color ?? null) : null;
  const off = format.highlightColor === null;
  const theme = useResolvedDocTheme();
  const swatches = themeSwatches(theme.colors);
  const dark = useDarkMode();
  const { hex } = colorParts(format.highlightColor);
  // The words have a colour of their own, which no fill changes.
  const colored = format.textColor !== null || format.link !== null;
  const ownCell = typeof cell?.current === 'string' && !CELL_COLORS.some(color => color.value === cell.current);
  const pickOwn = (picked: string) => {
    if (runOnEditor(setHighlight(ownHighlight(picked)), { keepFocus: true })) announce(saidOwnHighlight(picked));
  };
  return (
    <ColorMenu
      name="fill"
      label={uiText('Fill color')}
      sample={<FillSample format={format} />}
      own={cell ? ownCell : hex !== null}
      hold={hold}
      custom={
        cell ? (
          <CustomColorInMenu
            of="fill"
            current={ownCell ? cell.current! : null}
            seed={FILL_SEED}
            against={fill => {
              const view = currentView();
              return view && inkOn(view, fill, colored, cellInkOn(fill));
            }}
            onPick={picked => {
              const view = currentView();
              if (view) cell.pick(view, picked);
            }}
          />
        ) : (
          <CustomColorInMenu
            of="fill"
            current={hex}
            seed={FILL_SEED}
            against={fill => {
              const view = currentView();
              return view && !dark ? inkOn(view, fill, colored, theme.colors.text) : null;
            }}
            note={dark ? darkNote() : undefined}
            onPick={pickOwn}
          />
        )
      }
    >
      {cell ? <CellColors model={cell} /> : null}
      <ChromeMenuLabel>{uiText('Theme')}</ChromeMenuLabel>
      <div className="mb-1 flex items-center gap-1 px-2 py-1" role="group" aria-label={uiText('Theme fill colors')}>
        {(
          [
            { label: uiText('Surface'), said: uiText('Highlight surface'), key: 'theme-surface' },
            { label: uiText('Table header'), said: uiText('Highlight table header'), key: 'theme-header' },
            { label: uiText('Accent tint'), said: uiText('Highlight accent tint'), key: 'theme-accent-tint' },
          ] as const
        ).map(swatch => (
          <button
            key={swatch.label}
            type="button"
            title={swatch.label}
            aria-label={swatch.label}
            aria-pressed={format.highlightColor === swatch.key}
            onClick={choose(setHighlight(swatch.key), swatch.said, format.highlightColor === swatch.key)}
            className="size-5 rounded-[4px] border border-chrome-line transition-transform hover:scale-110"
            style={{ background: swatches[swatch.key] }}
          />
        ))}
      </div>
      <ChromeMenuSeparator />
      {cell ? <ChromeMenuLabel>{uiText('Highlight')}</ChromeMenuLabel> : null}
      <ChromeMenuItem icon={<RowSwatch css={null} />} checked={off} checkAt="end" onSelect={choose(setHighlight(null), HIGHLIGHT_OFF, off)}>
        {uiText('None')}
      </ChromeMenuItem>
      {HIGHLIGHT_ROWS.map(row => (
        <ChromeMenuItem
          key={row.key}
          icon={<RowSwatch css={fillCss(row.key, dark)} />}
          checked={format.highlightColor === row.key}
          checkAt="end"
          onSelect={choose(setHighlight(row.key), row.said, format.highlightColor === row.key)}
        >
          {row.label}
        </ChromeMenuItem>
      ))}
    </ColorMenu>
  );
}

function ListMenu({ format, hold }: { format: FormatState; hold: MenuHold }): ReactNode {
  const state = useEditor(each => each.state);
  const items = state ? selectedListItems(state) : [];
  const toggles = items.length > 0 && items.every(({ node }) => isToggle(node));
  const Icon = toggles ? ListCollapse : (LISTS.find(item => item.kind === format.list)?.Icon ?? List);
  return (
    <ChromeMenu
      tip={{ label: uiText('List'), side: hold.side }}
      onOpenChange={open => hold.onMenu('list', open)}
      trigger={
        <ChromeButton aria-label={uiText('List')} pressed={format.list !== null} className="w-10 !gap-0 !px-0">
          {Icon === List ? <ToolbarIcon name="list" /> : <Icon {...ICON} />}
          <Chevron />
        </ChromeButton>
      }
    >
      <ChromeMenuIconRow label={uiText('List')}>
        {LISTS.map(({ kind, label, chord, Icon: ItemIcon }) => (
          <ChromeMenuIconChoice key={kind} label={label} shortcut={formatChord(chord)} checked={format.list === kind && !toggles} onSelect={run(toggleList(kind))}>
            <ItemIcon className="size-4" strokeWidth={1.75} />
          </ChromeMenuIconChoice>
        ))}
        <ChromeMenuIconChoice label={uiText('Toggle list')} checked={toggles} disabled={!state || !toggleToggleList(state)} onSelect={run(toggleToggleList)}>
          <ListCollapse className="size-4" strokeWidth={1.75} />
        </ChromeMenuIconChoice>
      </ChromeMenuIconRow>
    </ChromeMenu>
  );
}

/** Takes the formatting off the selected words; off when they have none. */
function ClearButton({ hold }: { hold: MenuHold }): ReactNode {
  const state = useEditor(each => each.state);
  return (
    <ToolButton
      size="md"
      tipSide={hold.side}
      label={uiText('Clear formatting')}
      shortcut={formatChord('Mod-\\')}
      icon={<Eraser {...ICON} />}
      disabled={!state || !canClearFormatting(state)}
      onClick={run(clearFormatting)}
    />
  );
}

export interface FormatControlsProps {
  format: FormatState;
  hold: MenuHold;
  /** The selection touches a list item: indenting applies. */
  inList: boolean;
  canIndent: boolean;
  canOutdent: boolean;
}

/** Each entry occupies one position in the row, including a split button. Null separates groups. */
export function formatControls({ format, hold, inList, canIndent, canOutdent }: FormatControlsProps): Array<ReactElement | null> {
  const mark = (key: keyof typeof MARKS) => {
    const item = MARKS[key];
    return (
      <ToolButton
        key={key}
        size="md"
        tipSide={hold.side}
        label={item.label}
        shortcut={formatChord(item.chord)}
        icon={item.icon}
        pressed={format[key]}
        onClick={run(item.command)}
      />
    );
  };
  return [
    ...(format.inTable ? [] : [<StyleMenu key="style" format={format} hold={hold} />]),
    mark('bold'),
    mark('italic'),
    <UnderlineControls key="underline" format={format} hold={hold} />,
    mark('code'),
    <TextColorMenu key="text" format={format} hold={hold} />,
    <FillColorMenu key="fill" format={format} hold={hold} />,
    <ClearButton key="clear" hold={hold} />,
    null,
    <ListMenu key="list" format={format} hold={hold} />,
    <SpacingMenu key="spacing" hold={hold} />,
    <AlignMenu key="align" hold={hold} inList={inList} canIndent={canIndent} canOutdent={canOutdent} listIndent={indent} listOutdent={outdent} />,
    <LinkControls key="link" format={format} hold={hold} />,
  ];
}

/** Link, with its options beside it: add or edit the link, or copy a link to the selected words. */
function LinkControls({ format, hold }: { format: FormatState; hold: MenuHold }): ReactNode {
  const tab = useEditor(state => state.tab);
  // The link box opens once the menu has closed: the menu would take the focus back from it.
  const openBox = useRef(false);
  const label = uiText('Link options');
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      <ToolButton size="md" tipSide={hold.side} label={uiText('Link')} shortcut={formatChord('Mod-k')} className="[&_svg]:!size-4" icon={<Link strokeWidth={1.5} />} pressed={format.link !== null} onClick={() => void startLinkEdit()} />
      <ChromeMenu
        tip={{ label, side: hold.side }}
        onOpenChange={open => {
          if (open) openBox.current = false;
          hold.onMenu('link', open);
        }}
        onClosed={() => {
          if (!openBox.current) return;
          openBox.current = false;
          void startLinkEdit();
        }}
        trigger={
          <ChromeButton aria-label={label} className="w-3.5 !px-0" data-testid="selbar-link-options">
            <Chevron />
          </ChromeButton>
        }
      >
        <ChromeMenuItem
          icon={<Link2 {...ICON} />}
          shortcut={formatChord('Mod-k')}
          onSelect={() => {
            openBox.current = true;
          }}
        >
          {format.link !== null ? uiText('Edit link') : uiText('Add link')}
        </ChromeMenuItem>
        <ChromeMenuItem icon={<Link {...ICON} />} shortcut={formatChord('Mod-Alt-l')} disabled={!tab} onSelect={() => void copyPlaceLink()}>
          {uiText('Copy link to selection')}
        </ChromeMenuItem>
      </ChromeMenu>
    </span>
  );
}
