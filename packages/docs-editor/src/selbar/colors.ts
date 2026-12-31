/** The selection toolbar's colour menus: each colour's row, what a choice announces, and a colour of one's own. */
import { colorParts, lightTextOn } from '@openartifactsai/docs-core';
import { colorLook } from '@openartifactsai/ui/color';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import type { EditorView } from 'prosemirror-view';
import { HIGHLIGHT_COLORS, type HighlightColor, TEXT_COLORS, type TextColor } from '../editor/schema.ts';

/** How each colour reads in the menu; grey is spelled the American way on the page. */
const COLOR_WORDS: Record<(typeof TEXT_COLORS)[number] | (typeof HIGHLIGHT_COLORS)[number], string> = {
  grey: uiText('Gray'),
  red: uiText('Red'),
  orange: uiText('Orange'),
  yellow: uiText('Yellow'),
  green: uiText('Green'),
  teal: uiText('Teal'),
  blue: uiText('Blue'),
  purple: uiText('Purple'),
  pink: uiText('Pink'),
};

/** Each colour's word inside an announcement. */
const SAID_WORDS: typeof COLOR_WORDS = {
  grey: uiText('gray'),
  red: uiText('red'),
  orange: uiText('orange'),
  yellow: uiText('yellow'),
  green: uiText('green'),
  teal: uiText('teal'),
  blue: uiText('blue'),
  purple: uiText('purple'),
  pink: uiText('pink'),
};

export interface ColorRow<Key extends string> {
  key: Key;
  /** The row's own word ("Red"). */
  label: string;
  /** Said once the choice has landed ("Text color red"). */
  said: string;
}

export const TEXT_COLOR_ROWS: readonly ColorRow<TextColor>[] = TEXT_COLORS.map(key => ({
  key,
  label: COLOR_WORDS[key],
  said: uiFormat`Text color ${SAID_WORDS[key]}`,
}));

export const DEFAULT_TEXT_ROW: ColorRow<'default'> = { key: 'default', label: uiText('Default'), said: uiText('Text color default') };

export const HIGHLIGHT_ROWS: readonly ColorRow<HighlightColor>[] = HIGHLIGHT_COLORS.map(key => ({
  key,
  label: COLOR_WORDS[key],
  said: uiFormat`Highlight ${SAID_WORDS[key]}`,
}));

export const HIGHLIGHT_OFF = uiText('Highlight off');

/** The menu's colour nearest to `hex`, which stands in for it on dark pages. */
function nearestName(hex: string): (typeof HIGHLIGHT_COLORS)[number] {
  const look = colorLook(hex)?.look;
  if (look?.kind === 'hue') return look.family;
  return look?.kind === 'warm' ? 'orange' : 'grey';
}

/** `#rrggbb` as the words' own colour. The menu has no blue text; purple is next to it. */
export function ownTextColor(hex: string): TextColor {
  const name = nearestName(hex);
  return `${name === 'blue' ? 'purple' : name}#${hex.slice(1).toLowerCase()}`;
}

/** `#rrggbb` as a highlight of one's own. */
export const ownHighlight = (hex: string): HighlightColor => `${nearestName(hex)}#${hex.slice(1).toLowerCase()}`;

/** What picking a colour of one's own announces. */
export const saidOwnText = (hex: string): string => uiFormat`Text color ${hex.toUpperCase()}`;
export const saidOwnHighlight = (hex: string): string => uiFormat`Highlight ${hex.toUpperCase()}`;

/** A text colour as the page draws it; null for the page's own. */
export function inkCss(color: TextColor | null, dark: boolean): string {
  const { name, hex } = colorParts(color);
  if (hex && !dark) return hex;
  return name ? `var(--doc-text-${name})` : 'var(--doc-text)';
}

/** A highlight as the page draws it. */
export function fillCss(color: HighlightColor | null, dark: boolean): string {
  if (color === null) return 'transparent';
  const { name, hex } = colorParts(color);
  if (hex && !dark) return hex;
  return name && name !== 'yellow' ? `var(--doc-mark-${name})` : 'var(--doc-mark)';
}

const seen = (color: string) => color !== '' && color !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(color);

/** The element that draws the first selected words. */
function firstWords(view: EditorView): Element | null {
  const { from, to } = view.state.selection;
  let at: number | null = null;
  view.state.doc.nodesBetween(from, to, (node, pos) => {
    if (at === null && node.isText) at = Math.max(from, pos) + 1;
    return at === null;
  });
  if (at === null) return null;
  const { node } = view.domAtPos(at, -1);
  return node instanceof Element ? node : node.parentElement;
}

/** What is drawn behind the first selected words: their highlight, the cell's fill or `page`. */
export function groundBehind(view: EditorView, page: string): string {
  for (let element = firstWords(view); element; element = element.parentElement) {
    const { backgroundColor } = getComputedStyle(element);
    if (seen(backgroundColor)) return backgroundColor;
    if (element.classList.contains('doc-page')) break;
  }
  return page;
}

/** The colour the first selected words would have on a highlight of `fill`: their own, or the one the page gives them there. */
export function inkOn(view: EditorView, fill: string, own: boolean, page: string): string {
  const words = own ? firstWords(view) : null;
  if (words) return getComputedStyle(words).color;
  return lightTextOn(fill) ? '#ffffff' : page;
}
