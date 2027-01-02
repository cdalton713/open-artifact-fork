/**
 * The selection toolbar's style menus: the text style with its size (Styles and Custom), underline with the marks
 * behind it, line spacing with the room around paragraphs, and alignment with the indent.
 */
import {
  ChromeButton,
  ChromeMenu,
  ChromeMenuIconChoice,
  ChromeMenuIconDivider,
  ChromeMenuIconRow,
  ChromeMenuItem,
  ChromeMenuSegments,
  ChromeMenuSeparator,
  ChromeSubmenu,
  ToolButton,
} from '@openartifactsai/editor-kit/react';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { type DocFont, DOC_FONTS } from '@openartifactsai/docs-core';
import {
  ALargeSmall,
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  ChevronDown,
  IndentDecrease,
  IndentIncrease,
  Strikethrough,
  Subscript,
  Superscript,
  Underline,
} from 'lucide-react';
import type { Command } from 'prosemirror-state';
import { type CSSProperties, type KeyboardEvent, type ReactNode, useState } from 'react';
import { type BlockStyle, setBlockStyle, setValueMark, toBodyText, toggleQuote, toggleStrike, toggleUnderline } from '../editor/commands.ts';
import { type FormatState, runOnEditor, useEditor } from '../editor/format.ts';
import { fontCss, schema } from '../editor/schema.ts';
import {
  ALIGN_WORDS,
  SHIFT_IN_CODE,
  SHIFT_WORDS,
  SPACE_WORDS,
  SPACING_WORDS,
  WHILE_SUGGESTING,
  alignCommand,
  paragraphIndentCommand,
  shiftCommand,
  sizeCommand,
  spaceCommand,
  spacingCommand,
} from '../editor/style-keys.ts';
import {
  type Align,
  type Shift,
  type Space,
  BODY_POINTS,
  LINE_SPACINGS,
  SIZE_RANGE,
  SIZE_STEPS,
  alignAt,
  canIndentParagraphs,
  clampSize,
  canOutdentParagraphs,
  lineSpacingAt,
  shiftAt,
  shiftRefused,
  shownSize,
  spaceOn,
  typedSize,
} from '../editor/text-styles.ts';
import { useDisplay } from '../app/store.ts';
import { FontStylesSubmenu } from '../page/FontControl.tsx';
import { fontName } from '../page/font-lists.ts';
import { useProposedEdits } from '../suggest/mode.ts';
import { useResolvedDocTheme } from '../theme/store.ts';
import { formatChord } from './chords.ts';
import type { MenuHold } from './FormatControls.tsx';
import { ToolbarIcon } from './ToolbarIcon.tsx';

const ICON = { className: 'size-4', strokeWidth: 1.75 } as const;
const run = (command: Command) => () => void runOnEditor(command);
const sizeText = (size: number) => (Number.isInteger(size) ? String(size) : size.toFixed(1));

const STYLES = [
  { style: 'paragraph', label: uiText('Body'), chord: 'Mod-Alt-0', className: '', command: toBodyText },
  { style: 'h1', label: uiText('Heading 1'), chord: 'Mod-Alt-1', className: 'text-[20px] leading-6 font-semibold', command: setBlockStyle('h1') },
  { style: 'h2', label: uiText('Heading 2'), chord: 'Mod-Alt-2', className: 'text-[17px] leading-6 font-semibold', command: setBlockStyle('h2') },
  { style: 'h3', label: uiText('Heading 3'), chord: 'Mod-Alt-3', className: 'text-[15px] leading-6 font-semibold', command: setBlockStyle('h3') },
] as const satisfies ReadonlyArray<{ style: BlockStyle; label: string; chord: string; className: string; command: Command }>;

/** The font the page draws each style in, for its row in the menu. */
function useStyleFonts(): (style: (typeof STYLES)[number]['style']) => CSSProperties {
  const display = useDisplay();
  const { styles } = useResolvedDocTheme();
  const themed = display.theme ? styles : {};
  return style => ({
    fontFamily: fontCss(style === 'paragraph' ? (themed.body?.font ?? display.textFont) : (themed[style]?.font ?? themed.h1?.font ?? display.headingFont)),
  });
}

export const Chevron = () => <ChevronDown className="size-2.5 shrink-0 text-chrome-muted" strokeWidth={3} />;

// ---- text style and size -------------------------------------------------------------------------------------------

export function StyleMenu({ format, hold }: { format: FormatState; hold: MenuHold }): ReactNode {
  const view = useEditor(state => state.view);
  const suggesting = useProposedEdits();
  const [tab, setTab] = useState<'styles' | 'custom'>('styles');
  const [open, setOpen] = useState(false);
  const fonts = useStyleFonts();
  const state = useEditor(each => each.state);
  const current = STYLES.find(item => item.style === format.block);
  const quoted = format.quote === 'quote';
  const shown = quoted && format.block === 'paragraph' ? uiText('Quote') : current?.label ?? (format.block?.startsWith('h') ? uiFormat`Heading ${format.block.slice(1)}` : uiText('Body'));
  const size = view ? shownSize(view) : BODY_POINTS;
  return (
    <ChromeMenu
      tip={{ label: uiText('Text style'), side: hold.side }}
      open={open}
      onOpenChange={next => {
        setOpen(next);
        hold.onMenu('style', next);
      }}
      trigger={
        <ChromeButton aria-label={uiFormat`${shown}, ${sizeText(size)} point, text style`} className="!gap-0.5 !pl-2 !pr-1 !font-normal" data-testid="selbar-style">
          {format.block?.startsWith('h') ? (
            <>
              <span className="max-[680px]:hidden">{shown}</span>
              <span className="min-[680px]:hidden">{format.block.toUpperCase()}</span>
            </>
          ) : shown}
          <span className="ml-1 tabular-nums text-chrome-fg/65">{sizeText(size)}</span>
          <Chevron />
        </ChromeButton>
      }
    >
      <ChromeMenuSegments
        label={uiText('Text style')}
        value={tab}
        options={[
          { value: 'styles', label: uiText('Styles') },
          { value: 'custom', label: uiText('Custom') },
        ]}
        onChange={setTab}
      />
      {tab === 'styles' ? (
        <>
          {STYLES.map(item => (
            <ChromeMenuItem
              key={item.style}
              checked={item.style === format.block && !(quoted && item.style === 'paragraph')}
              checkAt="end"
              shortcut={formatChord(item.chord)}
              onSelect={run(item.command)}
            >
              <span className={item.className} style={fonts(item.style)}>
                {item.label}
              </span>
            </ChromeMenuItem>
          ))}
          <ChromeMenuItem
            checked={quoted}
            checkAt="end"
            shortcut={formatChord('Mod-Shift-b')}
            disabled={!state || format.quote === 'callout' || !toggleQuote(state)}
            onSelect={run(toggleQuote)}
          >
            <span className="border-s-2 border-chrome-line ps-2" style={fonts('paragraph')}>
              {uiText('Quote')}
            </span>
          </ChromeMenuItem>
          <ChromeMenuSeparator />
          <FontStylesSubmenu plain />
        </>
      ) : (
        <CustomStyle
          format={format}
          size={size}
          suggesting={suggesting}
          onDone={() => {
            setOpen(false);
            hold.onMenu('style', false);
          }}
        />
      )}
    </ChromeMenu>
  );
}

function CustomStyle({ format, size, suggesting, onDone }: { format: FormatState; size: number; suggesting: boolean; onDone(): void }): ReactNode {
  const [draft, setDraft] = useState(sizeText(size));
  const [wrong, setWrong] = useState(false);
  const display = useDisplay();
  const font = (format.font ?? null) as DocFont | null;
  const shownFont = font ?? (format.block?.startsWith('h') ? display.headingFont : display.textFont);
  const fontReason = suggesting
    ? WHILE_SUGGESTING.font
    : format.inCode
      ? uiText('Code keeps its own font.')
      : format.empty
        ? uiText('Select some text to change the font')
        : undefined;
  const sizeReason = suggesting ? WHILE_SUGGESTING.size : undefined;
  const hint = uiFormat`Type a size from ${SIZE_RANGE[0]} to ${SIZE_RANGE[1]}`;
  const commit = () => {
    const value = typedSize(draft);
    if (value === null) {
      setWrong(true);
      return;
    }
    setWrong(false);
    onDone();
    runOnEditor(sizeCommand(value));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' || event.key === 'Tab') return;
    event.stopPropagation();
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      setDraft(sizeText(clampSize((typedSize(draft) ?? size) + (event.key === 'ArrowUp' ? 1 : -1))));
      setWrong(false);
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    }
  };
  return (
    <>
      <ChromeSubmenu chevronDown label={fontName(shownFont)} triggerLabel={uiFormat`Font, ${fontName(shownFont)}`} disabled={!!fontReason}>
        <ChromeMenuItem checked={font === null} checkAt="end" onSelect={run(setValueMark(schema.marks.fontFamily!, null))}>
          {uiText('Default')}
        </ChromeMenuItem>
        {DOC_FONTS.map(each => (
          <ChromeMenuItem key={each} checked={font === each} checkAt="end" onSelect={run(setValueMark(schema.marks.fontFamily!, { font: each }))}>
            {fontName(each)}
          </ChromeMenuItem>
        ))}
      </ChromeSubmenu>
      {fontReason ? <div className="px-2 pb-1 text-[12px] text-chrome-muted">{fontReason}</div> : null}
      <div className="mx-1 mt-1 flex h-8 items-center gap-1.5 rounded-[6px] bg-chrome-hover pl-2" title={sizeReason}>
        <ALargeSmall className="size-3.5 shrink-0 text-chrome-muted" strokeWidth={1.75} aria-hidden="true" />
        <input
          aria-label={uiText('Size')}
          aria-invalid={wrong || undefined}
          title={wrong ? hint : sizeReason}
          disabled={!!sizeReason}
          inputMode="decimal"
          className="w-12 min-w-0 flex-1 bg-transparent text-[13px] tabular-nums outline-none"
          value={draft}
          onChange={event => {
            setDraft(event.target.value);
            setWrong(false);
          }}
          onKeyDown={onKeyDown}
          onFocus={event => event.currentTarget.select()}
          onBlur={() => (typedSize(draft) === null ? setDraft(sizeText(size)) : undefined)}
        />
        <ChromeSubmenu compact label={uiText('pt')} triggerLabel={uiText('Sizes')} disabled={!!sizeReason}>
          {SIZE_STEPS.map(step => (
            <ChromeMenuItem
              key={step}
              checked={step === size}
              checkAt="end"
              onSelect={() => {
                setDraft(String(step));
                runOnEditor(sizeCommand(step));
              }}
            >
              {step}
            </ChromeMenuItem>
          ))}
        </ChromeSubmenu>
      </div>
      {wrong ? (
        <div className="px-2 pt-1 text-[12px] text-danger">{hint}</div>
      ) : sizeReason ? (
        <div className="px-2 pt-1 text-[12px] text-chrome-muted">{sizeReason}</div>
      ) : null}
    </>
  );
}

// ---- underline and the marks behind it -------------------------------------------------------------------------

const SHIFT_ICONS: Record<Shift, ReactNode> = { super: <Superscript {...ICON} />, sub: <Subscript {...ICON} /> };
const SHIFT_CHORDS: Record<Shift, string> = { super: 'Mod-.', sub: 'Mod-,' };

export function UnderlineControls({ format, hold }: { format: FormatState; hold: MenuHold }): ReactNode {
  const state = useEditor(hold => hold.state);
  const suggesting = useProposedEdits();
  const shift = state ? shiftAt(state) : null;
  const shiftReason = suggesting ? WHILE_SUGGESTING.shift : state && shiftRefused(state) ? SHIFT_IN_CODE : undefined;
  const label = uiText('Strikethrough, superscript, and subscript');
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      <ToolButton
        size="md"
        tipSide={hold.side}
        label={uiText('Underline')}
        shortcut={formatChord('Mod-u')}
        icon={<ToolbarIcon name="underline" />}
        pressed={format.underline}
        onClick={run(toggleUnderline)}
      />
      <ChromeMenu
        tip={{ label, side: hold.side }}
        onOpenChange={open => hold.onMenu('marks', open)}
        trigger={
          <ChromeButton aria-label={label} pressed={format.strike || shift !== null} className="w-3.5 !px-0" data-testid="selbar-more-marks">
            <Chevron />
          </ChromeButton>
        }
      >
        <ChromeMenuItem icon={<Underline {...ICON} />} checked={format.underline} checkAt="end" shortcut={formatChord('Mod-u')} onSelect={run(toggleUnderline)}>
          {uiText('Underline')}
        </ChromeMenuItem>
        <ChromeMenuItem
          icon={<Strikethrough {...ICON} />}
          checked={format.strike}
          checkAt="end"
          shortcut={formatChord('Mod-Shift-x')}
          onSelect={run(toggleStrike)}
        >
          {uiText('Strikethrough')}
        </ChromeMenuItem>
        {(['super', 'sub'] as const).map(each => (
          <ChromeMenuItem
            key={each}
            icon={SHIFT_ICONS[each]}
            checked={shift === each}
            checkAt="end"
            disabled={!!shiftReason}
            reason={shiftReason}
            shortcut={formatChord(SHIFT_CHORDS[each])}
            onSelect={run(shiftCommand(each))}
          >
            {SHIFT_WORDS[each].name}
          </ChromeMenuItem>
        ))}
      </ChromeMenu>
    </span>
  );
}

// ---- line spacing --------------------------------------------------------------------------------------------------

export function SpacingMenu({ hold }: { hold: MenuHold }): ReactNode {
  const state = useEditor(each => each.state);
  const suggesting = useProposedEdits();
  const reason = suggesting ? WHILE_SUGGESTING.spacing : undefined;
  const spacing = state ? lineSpacingAt(state) : null;
  return (
    <ChromeMenu
      tip={{ label: reason ?? uiText('Line spacing'), side: hold.side }}
      onOpenChange={open => hold.onMenu('spacing', open)}
      trigger={
        <ChromeButton aria-label={uiText('Line spacing')} className="w-10 !gap-0 !px-0" data-testid="selbar-spacing">
          <ToolbarIcon name="spacing" />
          <Chevron />
        </ChromeButton>
      }
    >
      {LINE_SPACINGS.map(each => (
        <ChromeMenuItem key={each} checked={spacing === each} checkAt="end" disabled={!!reason} reason={reason} onSelect={run(spacingCommand(each))}>
          {SPACING_WORDS[each]!.row}
        </ChromeMenuItem>
      ))}
      <ChromeMenuSeparator />
      {(['spaceBefore', 'spaceAfter'] as const satisfies readonly Space[]).map(key => (
        <ChromeMenuItem
          key={key}
          checked={state ? spaceOn(state, key) : false}
          checkAt="end"
          disabled={!!reason}
          reason={reason}
          onSelect={run(spaceCommand(key))}
        >
          {SPACE_WORDS[key].row}
        </ChromeMenuItem>
      ))}
    </ChromeMenu>
  );
}

// ---- alignment and indent ------------------------------------------------------------------------------------------

const ALIGN_ICONS: Record<Align, typeof AlignLeft> = { left: AlignLeft, center: AlignCenter, right: AlignRight, justify: AlignJustify };

export function AlignMenu({
  hold,
  inList,
  canIndent,
  canOutdent,
  listIndent,
  listOutdent,
}: {
  hold: MenuHold;
  inList: boolean;
  canIndent: boolean;
  canOutdent: boolean;
  listIndent: Command;
  listOutdent: Command;
}): ReactNode {
  const state = useEditor(each => each.state);
  const suggesting = useProposedEdits();
  const reason = suggesting ? WHILE_SUGGESTING.alignOrIndent : undefined;
  const align = state ? alignAt(state) : 'left';
  const Icon = ALIGN_ICONS[align];
  const indentOn = inList ? canIndent : !!state && canIndentParagraphs(state);
  const outdentOn = inList ? canOutdent : !!state && canOutdentParagraphs(state);
  const indentReason = suggesting && !inList ? WHILE_SUGGESTING.indent : undefined;
  return (
    <ChromeMenu
      tip={{ label: uiText('Align'), side: hold.side }}
      onOpenChange={open => hold.onMenu('align', open)}
      trigger={
        <ChromeButton aria-label={uiText('Align')} className="w-10 !gap-0 !px-0" data-testid="selbar-align">
          {align === 'left' ? <ToolbarIcon name="left" /> : <Icon className="size-[18px]" strokeWidth={1.5} />}
          <Chevron />
        </ChromeButton>
      }
    >
      <ChromeMenuIconRow label={uiText('Align')}>
        {(Object.keys(ALIGN_WORDS) as Align[]).map(each => {
          const ItemIcon = ALIGN_ICONS[each];
          return (
            <ChromeMenuIconChoice
              key={each}
              label={ALIGN_WORDS[each].row}
              shortcut={formatChord(ALIGN_WORDS[each].chord)}
              checked={align === each}
              disabled={!!reason}
              reason={reason}
              onSelect={run(alignCommand(each))}
            >
              <ItemIcon {...ICON} />
            </ChromeMenuIconChoice>
          );
        })}
        <ChromeMenuIconDivider />
        <ChromeMenuIconChoice
          label={uiText('Increase indent')}
          shortcut={formatChord('Tab')}
          disabled={!indentOn || !!indentReason}
          reason={indentReason}
          onSelect={run(inList ? listIndent : paragraphIndentCommand(1))}
        >
          <IndentIncrease {...ICON} />
        </ChromeMenuIconChoice>
        <ChromeMenuIconChoice
          label={uiText('Decrease indent')}
          shortcut={formatChord('Shift-Tab')}
          disabled={!outdentOn || !!indentReason}
          reason={indentReason}
          onSelect={run(inList ? listOutdent : paragraphIndentCommand(-1))}
        >
          <IndentDecrease {...ICON} />
        </ChromeMenuIconChoice>
      </ChromeMenuIconRow>
    </ChromeMenu>
  );
}
