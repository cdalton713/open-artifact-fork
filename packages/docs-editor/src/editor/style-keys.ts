/**
 * The styling the toolbar's menus and the keys share: each one said aloud when it is done, and refused, with the reason
 * said, while the doc is in Suggesting (these changes can't be suggested yet).
 */
import { announce } from '@openartifactsai/editor-kit';
import type { Command, EditorState } from 'prosemirror-state';
import { suggestingNow } from '../suggest/mode.ts';
import {
  type Align,
  type Shift,
  type Space,
  BODY_POINTS,
  alignAt,
  nextSize,
  setAlign,
  setFontSize,
  setLineSpacing,
  shiftAt,
  shiftRefused,
  shownSize,
  spaceOn,
  stepParagraphIndent,
  toggleShift,
  toggleSpace,
} from './text-styles.ts';
import { uiText, uiFormat } from '@openartifactsai/ui/language';

/** Why each kind of change waits for Editing. */
export const WHILE_SUGGESTING = {
  size: uiText('Switch to Editing to change font size.'),
  font: uiText('Switch to Editing to change the font.'),
  shift: uiText('Switch to Editing to change superscript or subscript.'),
  spacing: uiText('Switch to Editing to change line spacing.'),
  indent: uiText('Switch to Editing to change indent.'),
  alignOrIndent: uiText('Switch to Editing to change alignment or indent.'),
} as const;

export const SHIFT_IN_CODE = uiText('Code can’t be superscript or subscript.');

export const SHIFT_WORDS: Record<Shift, { name: string; on: string; off: string }> = {
  super: { name: uiText('Superscript'), on: uiText('Superscript on'), off: uiText('Superscript off') },
  sub: { name: uiText('Subscript'), on: uiText('Subscript on'), off: uiText('Subscript off') },
};

export const SPACING_WORDS: Record<number, { row: string; said: string }> = {
  100: { row: uiText('Single'), said: uiText('Line spacing single') },
  115: { row: '1.15', said: uiText('Line spacing 1.15') },
  150: { row: '1.5', said: uiText('Line spacing 1.5') },
  200: { row: uiText('Double'), said: uiText('Line spacing double') },
};

export const SPACE_WORDS: Record<Space, { row: string; added: string; removed: string }> = {
  spaceBefore: { row: uiText('Space before paragraph'), added: uiText('Space before added'), removed: uiText('Space before removed') },
  spaceAfter: { row: uiText('Space after paragraph'), added: uiText('Space after added'), removed: uiText('Space after removed') },
};

export const ALIGN_WORDS: Record<Align, { row: string; chord: string }> = {
  left: { row: uiText('Align left'), chord: 'Mod-Shift-l' },
  center: { row: uiText('Align center'), chord: 'Mod-Shift-e' },
  right: { row: uiText('Align right'), chord: 'Mod-Shift-r' },
  justify: { row: uiText('Justify'), chord: 'Mod-Shift-j' },
};

export const suggesting = (): boolean => suggestingNow();

/** Runs `command` when editing and says `said` once done; while suggesting it does nothing but say why. */
function guarded(refusal: string, command: Command, said: (before: EditorState) => string | null): Command {
  return (state, dispatch, view) => {
    if (suggesting()) {
      if (!command(state, undefined, view)) return false;
      if (dispatch) announce(refusal);
      return !!dispatch;
    }
    const words = said(state);
    const done = command(state, dispatch, view);
    if (done && dispatch && words) announce(words);
    return done;
  };
}

export const shiftCommand =
  (shift: Shift): Command =>
  (state, dispatch, view) => {
    if (!suggesting() && shiftRefused(state)) {
      if (dispatch) announce(SHIFT_IN_CODE);
      return !!dispatch;
    }
    return guarded(WHILE_SUGGESTING.shift, toggleShift(shift), before => (shiftAt(before) === shift ? SHIFT_WORDS[shift].off : SHIFT_WORDS[shift].on))(
      state,
      dispatch,
      view,
    );
  };

export const sizeCommand = (size: number | null): Command => guarded(WHILE_SUGGESTING.size, setFontSize(size), () => (size === null ? null : uiFormat`${size} pt`));

export const stepSizeCommand =
  (direction: 1 | -1): Command =>
  (state, dispatch, view) => {
    const now = view ? shownSize(view) : BODY_POINTS;
    return sizeCommand(nextSize(now, direction))(state, dispatch, view);
  };

export const spacingCommand = (spacing: number): Command =>
  guarded(WHILE_SUGGESTING.spacing, setLineSpacing(spacing), () => SPACING_WORDS[spacing]?.said ?? null);

export const spaceCommand = (key: Space): Command =>
  guarded(WHILE_SUGGESTING.spacing, toggleSpace(key), before => (spaceOn(before, key) ? SPACE_WORDS[key].removed : SPACE_WORDS[key].added));

export const alignCommand = (align: Align): Command =>
  guarded(WHILE_SUGGESTING.alignOrIndent, setAlign(align), before =>
    alignAt(before) === align ? null : align === 'left' && alignAt(before) !== 'left' ? uiText('Alignment removed') : ALIGN_WORDS[align].row,
  );

export const paragraphIndentCommand = (direction: 1 | -1): Command =>
  guarded(WHILE_SUGGESTING.indent, stepParagraphIndent(direction), () => (direction > 0 ? uiText('Indent increased') : uiText('Indent decreased')));

/** The keys, for the editor's keymap. */
export const STYLE_KEYS: Record<string, Command> = {
  'Mod-.': shiftCommand('super'),
  'Mod-,': shiftCommand('sub'),
  'Mod-Shift-.': stepSizeCommand(1),
  'Mod-Shift-,': stepSizeCommand(-1),
  ...Object.fromEntries((Object.keys(ALIGN_WORDS) as Align[]).map(align => [ALIGN_WORDS[align].chord, alignCommand(align)])),
};
