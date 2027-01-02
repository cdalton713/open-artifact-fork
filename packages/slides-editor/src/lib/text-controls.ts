/** What the format strip and the Text section show for the texts they act on. */

import { fitOf, hasMark, isTextual, nodeHasMark, nodeText, tableMarkActive, tableWords, textSubject, toggleNodeMark, toggleTableMark, toggleTableScript, type FitMode, type SlideNode, type TableScope } from '@openartifactsai/slides-core';
import { uiFormat, uiText } from '../i18n/locale.ts';
import type { KeyedAlign } from './text-keys.ts';

/** A control's spoken name with what it shows: "Alignment: Left", or "100%, Zoom" for `readoutFirst`. */
export function readoutName(label: string, readout: string, readoutFirst = false): string {
  if (!readout || readout === label) return label;
  return readoutFirst ? uiFormat`${readout}, ${label}` : uiFormat`${label}: ${readout}`;
}

/** Whether the lines of every one of these texts run down the slide. */
export function runDown(texts: readonly SlideNode[]): boolean {
  return texts.length > 0 && texts.every((node) => [node, textSubject(node)].some(({ style }) => style['writing-mode']?.startsWith('vertical')));
}

/** What the sides text can be aligned to are called; `down` for text whose lines run down the slide. */
export function sideNames(down: boolean): Record<KeyedAlign, string> {
  return {
    left: down ? uiText('Top') : uiText('Left'),
    center: down ? uiText('Middle') : uiText('Center'),
    right: down ? uiText('Bottom') : uiText('Right'),
    justify: uiText('Justify'),
  };
}

/** Whether these texts can sit higher or lower in their boxes: upright ones, each in a box with a height of its own or already placed in it. */
export function canSitLower(nodes: readonly SlideNode[]): boolean {
  if (!nodes.length || !nodes.every(isTextual)) return false;
  if (nodes.some(({ style }) => style['writing-mode']?.startsWith('vertical'))) return false;
  const given = (value: string | undefined): boolean => value !== undefined && value !== 'auto';
  return nodes.some(({ style }) => style['align-content'] !== undefined)
    || nodes.every(({ style }) => given(style.height) || (style.position === 'absolute' && given(style.top) && given(style.bottom)));
}

export type PlaceDown = 'start' | 'center' | 'end';

/** Where these texts sit in their boxes: null when none says so, 'mixed' when they differ. */
export function placeDown(nodes: readonly SlideNode[]): PlaceDown | 'mixed' | null {
  if (nodes.every(({ style }) => style['align-content'] === undefined)) return null;
  const [first, ...others] = nodes.map(({ style }): PlaceDown => {
    const value = style['align-content']?.replace('flex-', '');
    return value === 'center' || value === 'end' ? value : 'start';
  });
  return first !== undefined && others.every((place) => place === first) ? first : 'mixed';
}

const FIT_MODES: readonly FitMode[] = ['shrink', 'none', 'grow'];

/** Whether a text would shrink if its box were left to do so. */
function shrinks(node: SlideNode): boolean {
  const { fit: _fit, ...left } = node;
  return fitOf(left) === 'shrink';
}

/** How these texts may deal with not fitting, and how all of them do (null when they differ). */
export function fitChoices(nodes: readonly SlideNode[]): { modes: readonly FitMode[]; value: FitMode | null } {
  const [first, ...others] = nodes.map(fitOf);
  return {
    modes: nodes.some(shrinks) ? FIT_MODES : FIT_MODES.filter((mode) => mode !== 'shrink'),
    value: first !== undefined && others.every((fit) => fit === first) ? first : null,
  };
}

export type TextMark = Parameters<typeof nodeHasMark>[1];

/** A text, or the part of a table that is picked. */
export interface MarkedText {
  node: SlideNode;
  scope?: TableScope;
}

function isMarked({ node, scope = null }: MarkedText, mark: TextMark): boolean {
  if (node.kind !== 'table') return nodeHasMark(node, mark);
  if (mark !== 'sup' && mark !== 'sub') return tableMarkActive(node, scope, mark);
  const words = tableWords(node, scope);
  return words.length > 0 && words.every((run) => hasMark(run.marks, mark));
}

/** Whether every one of these texts has `mark`; one without words has no say unless none has any. */
export function allMarked(texts: readonly MarkedText[], mark: TextMark): boolean {
  const worded = texts.filter(({ node }) => nodeText(node).trim() !== '');
  const counted = worded.length ? worded : texts;
  return counted.length > 0 && counted.every((text) => isMarked(text, mark));
}

/** The text with `mark` put on, or taken off. */
export function markText(text: MarkedText, mark: TextMark, on: boolean): SlideNode {
  const { node, scope = null } = text;
  if (isMarked(text, mark) === on) return node;
  if (node.kind !== 'table') return toggleNodeMark(node, mark);
  return mark === 'sup' || mark === 'sub' ? toggleTableScript(node, scope, mark) : toggleTableMark(node, scope, mark);
}

/** A font size as it is shown: to one decimal. */
export const shownSize = (px: number): string => String(Math.round(px * 10) / 10);
