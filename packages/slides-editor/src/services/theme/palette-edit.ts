/**
 * Changing a colour of the deck's palette, everywhere the deck wears it.
 *
 * As long as nothing else changes the deck, each colour is worked out from the
 * deck as it was before the first one. So a colour dragged past another one of
 * the palette does not run together with it, and the palette keeps its rows.
 *
 * A drag or a held key that ends on the colour it began with is no undo step.
 */

import { uiText } from '../../i18n/locale.ts';
import type { DeckIndex } from '@openartifactsai/slides-core';
import { useDeck, type HistoryStep } from '../../state/deck.ts';
import { useDesignSystems } from '../design-systems.ts';
import { slotRole, type DeckAnalysis, type PaletteSlot } from './analysis.ts';
import { hexOf } from './color.ts';
import { readThemeState, restyledDeck, type DeckPage, type ThemeState } from './look-plan.ts';
import { identifyUse, readThemeMemory, restyleSlideColors, withThemeMemory, type ThemeMemory } from './restyle.ts';

interface PaletteEdit {
  /** The deck before the first colour. */
  view: ThemeState;
  pages: readonly DeckPage[];
  /** Slot → its colour now. */
  colors: Record<string, string>;
  /** The deck as the last colour left it. */
  left: { pages: readonly DeckPage[]; theme: unknown };
}

/** A drag or a held key: the undo step it makes, and the palette before that. */
interface Press {
  made?: { step: HistoryStep; before: readonly PaletteSlot[] };
}

let edit: PaletteEdit | null = null;
let press: Press | null = null;

const themeOf = ({ style }: DeckIndex): unknown => (typeof style === 'object' && style && 'theme' in style ? style.theme : undefined);

const isLeft = ({ left }: PaletteEdit, pages: readonly DeckPage[], index: DeckIndex): boolean =>
  left.theme === themeOf(index) && left.pages.length === pages.length && left.pages.every(({ id, slide }, i) => pages[i]!.id === id && pages[i]!.slide === slide);

const slotsNow = ({ view, colors }: PaletteEdit): PaletteSlot[] => view.analysis.slots.map((slot) => ({ ...slot, value: colors[slot.id] ?? slot.value }));

/** What the panel shows while the deck is as the last colour left it, else null. */
export function editedTheme(pages: readonly DeckPage[], index: DeckIndex): ThemeState | null {
  if (!edit || !isLeft(edit, pages, index)) return null;
  return { ...edit.view, analysis: { ...edit.view.analysis, slots: slotsNow(edit) }, memory: edit.view.memory && readThemeMemory(index) };
}

/** The remembered looks with the slots of a palette recoloured in the one the deck wears; the original look stays. */
export function recolorMemory(memory: ThemeMemory, { slots, uses, assign }: DeckAnalysis, to: Readonly<Record<string, string>>): ThemeMemory {
  const [worn, ...earlier] = memory.recent;
  if (!worn) return memory;
  const colors = { ...worn.colors };
  for (const slot of slots) {
    const color = to[slot.id];
    if (!color || color === slot.value) continue;
    let ids = Object.keys(worn.colors).filter((id) => worn.colors[id] === slot.value && slotRole(id) === slot.role);
    if (!ids.length) {
      // The look may give the colour under another role: it goes along, unless another colour of the palette is given by it too.
      const givenBy = (own: boolean): string[] => uses.filter((use) => (assign.get(use.key) === slot.id) === own).flatMap((use) => identifyUse(use, [worn], memory.original.on)?.slot ?? []);
      const others = new Set(givenBy(false));
      ids = givenBy(true).filter((id) => !others.has(id));
    }
    for (const id of ids) colors[id] = color;
  }
  return { ...memory, recent: [{ ...worn, colors }, ...earlier] };
}

/** The edit going on, or a new one of the deck as it is now. */
function currentEdit(): PaletteEdit {
  const { index, slides } = useDeck.getState();
  const { pages } = restyledDeck({ index, slides });
  if (edit && isLeft(edit, pages, index)) return edit;
  const view = readThemeState(pages, readThemeMemory(index), useDesignSystems.getState().systems);
  return { view, pages, colors: {}, left: { pages, theme: themeOf(index) } };
}

/** Gives the colour of a slot of the palette another value on every slide. */
export function recolorSlot(id: string, value: string): void {
  const { readOnly, status, index, undo, apply } = useDeck.getState();
  const color = hexOf(value);
  if (!color || readOnly || status !== 'ready') return;
  const now = currentEdit();
  const before = slotsNow(now);
  const from = before.find((slot) => slot.id === id)?.value;
  if (from === undefined || from === color) return;
  edit = now;
  const { view, pages, colors } = now;
  colors[id] = color;
  const { assign, slots } = view.analysis;
  const to = Object.fromEntries(slots.map((slot) => [slot.id, colors[slot.id] ?? slot.value]));
  apply(
    uiText('Theme color'),
    {
      slides: Object.fromEntries(pages.map((page) => [page.id, restyleSlideColors(page.slide, { assign, from: [], to })])),
      ...(view.memory ? { index: withThemeMemory(index, recolorMemory(view.memory, view.analysis, to)) } : {}),
    },
    { coalesce: `theme-color:${id}` },
  );
  leaveAsIs();
  const last = undo.at(-1);
  const step = useDeck.getState().undo.at(-1);
  if (!press || !step || step === last) return;
  const goesOn = press.made !== undefined && press.made.step === last && last.held === step.held;
  press.made = { step, before: goesOn && press.made ? press.made.before : before };
}

/** Takes the deck as it is now for what the last colour left. */
function leaveAsIs(): void {
  const { index, slides } = useDeck.getState();
  if (edit) edit.left = { pages: restyledDeck({ index, slides }).pages, theme: themeOf(index) };
}

/** A drag or a held key begins on the palette or its picker, and lasts until {@link endPress}. */
export function startPress(): void {
  endPress();
  press = {};
}

/** It is over, with its last colour. */
export function endPress(): void {
  const made = press?.made;
  press = null;
  const { undo, undoStep } = useDeck.getState();
  if (!made || !edit || undo.at(-1) !== made.step) return;
  const began = new Map(made.before.map((slot) => [slot.id, slot.value]));
  if (slotsNow(edit).some((slot) => slot.value !== began.get(slot.id))) return;
  undoStep();
  useDeck.setState({ redo: [] });
  leaveAsIs();
}

/** The palette goes away: the next colour is worked out from the deck as it is then. */
export function endPaletteEdit(): void {
  endPress();
  edit = null;
}
