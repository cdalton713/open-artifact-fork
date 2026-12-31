/** The keyboard shortcuts sheet's contents: every key the editor answers, and what typing turns into. Pure. */

import { uiText, uiFormat } from '@openartifactsai/ui/language';

/** One row: what it does, and the keys (any of which works). */
export interface ShortcutRow {
  label: string;
  /** Where it works, shown muted after the label ("on a list line"). */
  where?: string;
  /** Chords as the editor's keymap writes them ("Mod-Alt-1"), or typed text when `typed`. */
  keys: readonly string[];
  /** The keys are characters typed in the text, not a chord. */
  typed?: boolean;
  /** The keys are the two ends of a range ("⌘⌥1 to ⌘⌥6"), not alternatives. */
  range?: boolean;
}

export interface ShortcutGroup {
  title: string;
  rows: readonly ShortcutRow[];
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: uiText('General'),
    rows: [
      { label: uiText('Keyboard shortcuts'), keys: ['Mod-/', '?'] },
      { label: uiText('Find in document'), keys: ['Mod-f'] },
      { label: uiText('Find and replace'), keys: ['Mod-Shift-h'] },
      { label: uiText('Leave the document for the toolbar'), keys: ['Escape'] },
      { label: uiText('Undo'), keys: ['Mod-z'] },
      { label: uiText('Redo'), keys: ['Mod-Shift-z', 'Mod-y'] },
      { label: uiText('Move between the title and the body'), keys: ['Tab', 'Shift-Tab'] },
      { label: uiText('Next tab'), keys: ['Ctrl-Shift-PageDown'] },
      { label: uiText('Previous tab'), keys: ['Ctrl-Shift-PageUp'] },
      { label: uiText('Resize a panel'), where: uiText('with focus on its edge'), keys: ['ArrowLeft', 'ArrowRight'] },
    ],
  },
  {
    title: uiText('Text'),
    rows: [
      { label: uiText('Bold'), keys: ['Mod-b'] },
      { label: uiText('Italic'), keys: ['Mod-i'] },
      { label: uiText('Underline'), keys: ['Mod-u'] },
      { label: uiText('Strikethrough'), keys: ['Mod-Shift-s', 'Mod-Shift-x'] },
      { label: uiText('Superscript'), keys: ['Mod-.'] },
      { label: uiText('Increase font size'), keys: ['Mod-Shift-.'] },
      { label: uiText('Decrease font size'), keys: ['Mod-Shift-,'] },
      { label: uiText('Code'), keys: ['Mod-e'] },
      { label: uiText('Link'), keys: ['Mod-k'] },
      { label: uiText('Open the link'), where: uiText('on a link'), keys: ['Alt-Enter'] },
      { label: uiText('Copy link to selection or current paragraph'), keys: ['Mod-Alt-l'] },
      { label: uiText('Open a mentioned tab'), where: uiText('on the mention'), keys: ['Alt-Enter'] },
      { label: uiText('Clear formatting'), keys: ['Mod-\\'] },
      { label: uiText('Move to the formatting bar, or the bar of the block the cursor is in'), keys: ['F6', 'Mod-F6', 'Alt-F10'] },
      { label: uiText('Select all'), keys: ['Mod-a'] },
    ],
  },
  {
    title: uiText('Blocks'),
    rows: [
      { label: uiText('Normal text'), keys: ['Mod-Alt-0'] },
      ...[1, 2, 3, 4, 5, 6].map(level => ({ label: uiFormat`Heading ${level}`, keys: [`Mod-Alt-${level}`] })),
      { label: uiText('Collapse or expand the heading’s section'), keys: ['Mod-Alt-Enter'] },
      { label: uiText('Numbered list'), keys: ['Mod-Shift-7'] },
      { label: uiText('Bulleted list'), keys: ['Mod-Shift-8'] },
      { label: uiText('Checklist'), keys: ['Mod-Shift-9'] },
      { label: uiText('Check or uncheck the item'), where: uiText('on a checklist line'), keys: ['Mod-Enter'] },
      { label: uiText('Align left'), keys: ['Mod-Shift-l'] },
      { label: uiText('Align center'), keys: ['Mod-Shift-e'] },
      { label: uiText('Align right'), keys: ['Mod-Shift-r'] },
      { label: uiText('Justify'), keys: ['Mod-Shift-j'] },
      { label: uiText('Quote'), keys: ['Mod-Shift-b'] },
      { label: uiText('Code block'), keys: ['Mod-Alt-c'] },
      { label: uiText('Leave the code block'), where: uiText('in a code block'), keys: ['Mod-Enter'] },
      { label: uiText('Split the code block'), where: uiText('in a code block'), keys: ['Mod-Shift-Enter'] },
      { label: uiText('New line in the same block'), keys: ['Shift-Enter'] },
      { label: uiText('Move into the selected image’s bar'), where: uiText('on a selected image'), keys: ['Enter'] },
      { label: uiText('Delete the placeholder'), where: uiText('on a selected placeholder'), keys: ['Backspace'] },
      { label: uiText('New line below the placeholder'), where: uiText('on a selected placeholder'), keys: ['Enter'] },
      { label: uiText('Indent'), where: uiText('on a list line'), keys: ['Tab', 'Mod-]'] },
      { label: uiText('Outdent'), where: uiText('on a list line'), keys: ['Shift-Tab', 'Mod-['] },
      { label: uiText('Indent'), where: uiText('in a paragraph or heading'), keys: ['Tab', 'Mod-]'] },
      { label: uiText('Outdent'), where: uiText('in a paragraph or heading'), keys: ['Shift-Tab', 'Mod-['] },
      { label: uiText('Next cell'), where: uiText('in a table cell'), keys: ['Tab'] },
      { label: uiText('Previous cell'), where: uiText('in a table cell'), keys: ['Shift-Tab'] },
      { label: uiText('Repeat the last table insert'), where: uiText('in a table cell'), keys: ['Mod-y'] },
      { label: uiText('Open the cell’s menu'), where: uiText('in a table cell'), keys: ['Shift-F10'] },
    ],
  },
  {
    title: uiText('Insert'),
    rows: [
      { label: uiText('Footnote'), keys: ['Mod-Alt-f'] },
      { label: uiText('Go to the selected footnote’s note'), keys: ['Enter'] },
      { label: uiText('Go back to the footnote’s number'), where: uiText('in its note'), keys: ['Mod-Alt-f'] },
      { label: uiText('Insert a block — table, code block, checkbox, date…'), keys: ['/'], typed: true },
      { label: uiText('Mention a person, a date or a tab'), keys: ['@'], typed: true },
      { label: uiText('Emoji, by name'), keys: [':'], typed: true },
    ],
  },
  {
    title: uiText('Comments'),
    rows: [
      { label: uiText('Start a comment, or open the comment at the cursor'), keys: ['Mod-Alt-m'] },
      { label: uiText('Hide or show comments'), keys: ['Alt-Shift-c'] },
      { label: uiText('Open the comment'), where: uiText('on a comment'), keys: ['Enter', 'Space'] },
      { label: uiText('Close the comment'), where: uiText('in an open comment'), keys: ['Escape'] },
      { label: uiText('Next comment'), where: uiText('on a comment'), keys: ['ArrowDown'] },
      { label: uiText('Previous comment'), where: uiText('on a comment'), keys: ['ArrowUp'] },
      { label: uiText('Post the comment'), where: uiText('in a comment box'), keys: ['Enter'] },
      { label: uiText('New line'), where: uiText('in a comment box'), keys: ['Shift-Enter', 'Alt-Enter'] },
      { label: uiText('Mention someone'), where: uiText('in a comment box'), keys: ['@'], typed: true },
      { label: uiText('Discard the draft or leave the box'), where: uiText('in a comment box'), keys: ['Escape'] },
    ],
  },
  {
    title: uiText('In the tabs panel'),
    rows: [
      { label: uiText('Next or previous row'), keys: ['ArrowDown', 'ArrowUp'] },
      { label: uiText('First or last row'), keys: ['Home', 'End'] },
      { label: uiText('Show or hide the rows under a tab'), keys: ['ArrowRight', 'ArrowLeft'] },
      { label: uiText('Open the tab, or go to the heading'), keys: ['Enter', 'Space'] },
      { label: uiText('Open the tab’s menu'), keys: ['Shift-F10'] },
      { label: uiText('Close the panel'), keys: ['Escape'] },
    ],
  },
  {
    title: uiText('In version history'),
    rows: [
      { label: uiText('Next or previous version'), keys: ['ArrowDown', 'ArrowUp'] },
      { label: uiText('First or last version'), keys: ['Home', 'End'] },
      { label: uiText('Select the version'), keys: ['Enter', 'Space'] },
      { label: uiText('Restore the selected version'), keys: ['Enter'] },
      { label: uiText('Close the version preview'), keys: ['Escape'] },
      { label: uiText('Next or previous suggestion card'), keys: ['ArrowDown', 'ArrowUp'] },
      { label: uiText('First or last suggestion card'), keys: ['Home', 'End'] },
      { label: uiText("Show the focused suggestion card's change in the version"), keys: ['Enter', 'Space'] },
      { label: uiText('Leave the suggestion card'), keys: ['Escape'] },
    ],
  },
  {
    title: uiText('As you type'),
    rows: [
      { label: uiText('Heading 1–6'), where: uiText('at the start of a line'), keys: ['# ', '###### '], typed: true, range: true },
      { label: uiText('Bulleted list'), where: uiText('at the start of a line'), keys: ['- ', '* '], typed: true },
      { label: uiText('Numbered list'), where: uiText('at the start of a line'), keys: ['1. '], typed: true },
      { label: uiText('Checklist'), where: uiText('at the start of a line'), keys: ['[ ] ', '[x] '], typed: true },
      { label: uiText('Quote'), where: uiText('at the start of a line'), keys: ['> '], typed: true },
      { label: uiText('Code block'), where: uiText('at the start of a line'), keys: ['``` '], typed: true },
      { label: uiText('Divider'), where: uiText('on an empty line'), keys: ['---', '***'], typed: true },
      { label: uiText('Bold'), keys: [uiText('**words**')], typed: true },
      { label: uiText('Italic'), keys: [uiText('*words*'), uiText('_words_')], typed: true },
      { label: uiText('Strikethrough'), keys: [uiText('~~words~~')], typed: true },
      { label: uiText('Code'), keys: [uiText('`words`')], typed: true },
      { label: uiText('Arrows → ← ↔'), keys: ['-->', '<--', '<->'], typed: true },
      { label: uiText('Emoji'), keys: [uiText(':name:')], typed: true },
    ],
  },
];

const SHARED_KEYS: Record<string, string> = {
  Escape: 'Esc',
  Tab: 'Tab',
  ArrowUp: '\u2191',
  ArrowDown: '\u2193',
  ArrowLeft: '\u2190',
  ArrowRight: '\u2192',
  Space: 'Space',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
};
const APPLE_KEYS: Record<string, string> = { ...SHARED_KEYS, Mod: '⌘', Alt: '⌥', Shift: '⇧', Ctrl: '⌃', Enter: '↵', Backspace: '⌫' };
const OTHER_KEYS: Record<string, string> = { ...SHARED_KEYS, Mod: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Ctrl: 'Ctrl', Enter: 'Enter', Backspace: 'Backspace' };

/** The page's zoom keys: in the sheet while they zoom the page, not the browser. */
export const ZOOM_ROWS: readonly ShortcutRow[] = [
  { label: uiText('Zoom in'), keys: ['Mod-='] },
  { label: uiText('Zoom out'), keys: ['Mod--'] },
  { label: uiText('Reset zoom'), keys: ['Mod-0'] },
];

/** Alt+C, which types a letter on Apple platforms. */
const LIST_KEY_ROW: ShortcutRow = { label: uiText('Open or close the list of comments'), keys: ['Alt-c'] };

function withRowsAfter(groups: readonly ShortcutGroup[], label: string, added: readonly ShortcutRow[]): readonly ShortcutGroup[] {
  return groups.map(group => {
    const at = group.rows.findIndex(row => row.label === label);
    return at < 0 ? group : { ...group, rows: [...group.rows.slice(0, at + 1), ...added, ...group.rows.slice(at + 1)] };
  });
}

/** The sheet's groups; `zoomKeys`: the zoom keys zoom the page, so they are listed after Find and replace. Pure. */
export function shortcutGroups(zoomKeys: boolean, apple: boolean): readonly ShortcutGroup[] {
  const groups = zoomKeys ? withRowsAfter(SHORTCUT_GROUPS, uiText('Find and replace'), ZOOM_ROWS) : SHORTCUT_GROUPS;
  return apple ? groups : withRowsAfter(groups, uiText('Start a comment, or open the comment at the cursor'), [LIST_KEY_ROW]);
}

/** "Mod-Alt-1" as the platform writes it: "⌘⌥1" on Apple platforms, "Ctrl+Alt+1" elsewhere. */
export function keyLabel(chord: string, apple: boolean): string {
  if (chord.length === 1) return chord.toUpperCase() === chord.toLowerCase() ? chord : chord.toUpperCase();
  // "Mod--" is Mod and the minus key.
  const parts = chord.endsWith('--') ? [...chord.slice(0, -2).split('-'), '-'] : chord.split('-');
  const names = apple ? APPLE_KEYS : OTHER_KEYS;
  const words = parts.map(part => names[part] ?? (part.length === 1 ? part.toUpperCase() : part));
  return words.join(apple ? '' : '+');
}
