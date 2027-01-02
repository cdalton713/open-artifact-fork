/**
 * The Theme panel's commands: restyle the whole deck from an installed
 * design system's look (or back to its original look), bring slides still
 * wearing an earlier look along, and change the heading or body typeface
 * across every slide. Each is one undo step covering every slide it touches
 * and `deck.json` (faces and the remembered looks). Runs in the browser; no
 * model is involved.
 */

import { uiFormat, uiText } from '../../i18n/locale.ts';
import { LIMITS, type Slide } from '@openartifactsai/slides-core';
import { toast } from '@openartifactsai/ui';
import { useDeck } from '../../state/deck.ts';
import { useDesignSystems, type InstalledSystem } from '../design-systems.ts';
import { putFontOnDeck, type PutFont } from '../font-put.ts';
import { analyzeDeck, MAX_RESTYLE_COLORS, type DeckAnalysis } from './analysis.ts';
import { lookId, lookStack, planFonts, planLook, readThemeState, restyledDeck, restyleDeck, type FontPlan } from './look-plan.ts';
import { readThemeMemory, restyleSlideFamilies, withThemeMemory, type FamilyChange } from './restyle.ts';
import { roleColor, type SystemTheme } from './system.ts';

/** One look the panel offers: a system theme, or the original look. */
export interface LookOption {
  /** `<namespace>/<theme id>`, or '' for the original look. */
  id: string;
  title: string;
  /** The theme's name when the system has several. */
  subtitle?: string;
  /** Ground, ink, accent, surface, muted (what a tile shows). */
  swatches: string[];
  heading?: string;
  body?: string;
  /** The font stack of its headings. */
  sample?: string;
}

function themeSwatches(theme: SystemTheme): string[] {
  const pick = (role: Parameters<typeof roleColor>[1]): string | undefined => roleColor(theme, role);
  return [pick('background') ?? '#ffffff', pick('text') ?? '#1a1a1a', pick('accent') ?? pick('text') ?? '#1a1a1a', pick('surface') ?? pick('background') ?? '#ffffff', pick('muted') ?? '#777777'];
}

/** Every look of the installed systems (their themes), after the original look. */
export function lookOptions(systems: readonly InstalledSystem[], original: LookOption): LookOption[] {
  const out: LookOption[] = [original];
  for (const system of systems) {
    const themes = system.look.themes;
    for (const theme of themes) {
      out.push({
        id: lookId(system.namespace, theme.id),
        title: system.title,
        ...(themes.length > 1 ? { subtitle: theme.name } : {}),
        swatches: themeSwatches(theme),
        ...(system.look.heading ? { heading: system.look.heading.family, sample: lookStack(system.look.heading) } : {}),
        ...(system.look.body ? { body: system.look.body.family } : {}),
      });
    }
  }
  return out;
}

function reportFonts(plan: FontPlan, dropped: boolean): void {
  if (dropped) toast.add({ title: uiText('Fonts unchanged'), description: uiFormat`A presentation carries up to ${LIMITS.faces} typefaces, and the new ones would not fit.` });
  else if (plan.missing.length) toast.add({ title: uiText('Some fonts were kept'), description: uiFormat`${plan.missing.join(', ')} can't be carried by this deck, so the current fonts stay.` });
}

/**
 * Restyles the whole deck to a look (`''` for the original look), as one
 * undo step. Returns false when nothing was done.
 */
export function applyLook(id: string): boolean {
  const state = useDeck.getState();
  if (state.readOnly || state.status !== 'ready') return false;
  const systems = useDesignSystems.getState().systems;
  const deck = restyledDeck(state);
  const view = readThemeState(deck.pages, readThemeMemory(state.index), systems);
  const { analysis } = view;
  if (!view.memory && analysis.over) {
    toast.add({ title: uiText("This deck can't be restyled automatically"), description: uiFormat`It uses ${analysis.distinct} colors (at most ${MAX_RESTYLE_COLORS}). Ask the agent to redo its look instead.` });
    return false;
  }
  const plan = planLook(id, view, deck, systems);
  if (!plan) return false;
  const { slides, faces, fontsDropped } = restyleDeck(deck, plan.colors, plan.fonts);
  state.apply(uiFormat`Theme: ${plan.title}`, { slides, index: withThemeMemory({ ...state.index, faces }, plan.memory) });
  reportFonts(plan.fonts, fontsDropped);
  return true;
}

/** A slide made fresh from a layout, in the deck's current look (its colours and typefaces). */
export function inCurrentLook(id: string, slide: Slide): Slide {
  const state = useDeck.getState();
  const memory = readThemeMemory(state.index);
  const current = memory?.recent[0];
  if (!memory || !current) return slide;
  const looks = [current, ...memory.recent.slice(1), memory.original];
  const fonts = { ...(current.heading !== undefined ? { heading: current.heading } : {}), ...(current.body !== undefined ? { body: current.body } : {}) };
  const plan = planFonts(analyzeDeck([slide]), fonts, state.index.faces, useDesignSystems.getState().systems);
  const deck = { ...restyledDeck(state), pages: [{ id, slide }] };
  return restyleDeck(deck, { from: looks, to: current.colors, ...(memory.original.on ? { on: memory.original.on } : {}) }, plan).slides[id] ?? slide;
}

/** Brings slides still wearing an earlier look's colours to the current look (one undo step). */
export function applyCurrentLookToAll(): void {
  const state = useDeck.getState();
  if (state.readOnly) return;
  const memory = readThemeMemory(state.index);
  const current = memory?.recent[0];
  if (!memory || !current) return;
  const looks = [current, ...memory.recent.slice(1), memory.original];
  const { slides } = restyleDeck(restyledDeck(state), { from: looks, to: current.colors, ...(memory.original.on ? { on: memory.original.on } : {}) }, { wanted: [], missing: [] });
  if (!Object.keys(slides).length) return;
  state.apply(uiFormat`Theme: ${current.title ?? 'look'} on all slides`, { slides });
}

/**
 * What puts a font on every heading or all body text of the deck, in one undo
 * step; '' for the default face. A font that arrives after the deck's look was
 * changed otherwise is not put anywhere.
 */
export function deckFontPutter(which: 'heading' | 'body'): PutFont {
  const read = (): DeckAnalysis => analyzeDeck(restyledDeck(useDeck.getState()).pages.map(({ slide }) => slide));
  const stamp = ({ heading, body, slots }: DeckAnalysis): string => JSON.stringify([heading, body, ...slots.map(({ id, value }) => [id, value])]);
  const chosenIn = stamp(read());
  return (pick) => {
    const now = read();
    if (stamp(now) !== chosenIn) return 'moved';
    const change: FamilyChange = { from: now[which], to: pick.css };
    return putFontOnDeck(which === 'heading' ? uiText('Heading font') : uiText('Body font'), pick, (slide) => restyleSlideFamilies(slide, { [which]: change }));
  };
}
