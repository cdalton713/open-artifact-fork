/**
 * What a change of the deck's look comes to, worked out without writing it:
 * the colours and typefaces of a look for this deck, the slides rewritten in
 * them, and one slide as it would be, for a preview. Pure: no store, no DOM.
 */

import { familyList, formatFamilies, LIMITS, type DeckFace, type Slide } from '@openartifactsai/slides-core';
import { carryFaces, faceNamed, googleFace, googleFont, webSafeFont, type Generic } from '../../lib/fonts.ts';
import { usedFamilies } from '../../lib/font-use.ts';
import { deckOrder } from '../../state/deck.ts';
import type { InstalledSystem } from '../design-systems.ts';
import { analyzeDeck, type DeckAnalysis } from './analysis.ts';
import {
  currentLook,
  memoryMatch,
  memorySlots,
  nextMemory,
  ORIGINAL_LOOK,
  originalEntry,
  planColors,
  readThemeMemory,
  renderableStack,
  restyleSlideColors,
  restyleSlideFamilies,
  stackFor,
  strayUses,
  type ColorRestyle,
  type FamilyChange,
  type LookEntry,
  type ThemeMemory,
} from './restyle.ts';
import { systemFace } from './system-face.ts';
import type { LookFamily, SystemTheme } from './system.ts';

/** A slide a change of look reads and writes. */
export interface DeckPage {
  id: string;
  slide: Slide;
}

/** The deck a change of look is worked out for. */
export interface RestyledDeck {
  pages: readonly DeckPage[];
  /** Slides nobody may write: they stay as they are, and still need their faces. */
  held: readonly Slide[];
  faces: Record<string, DeckFace>;
}

/** The deck as a change of look reads it: its slides in order, the held ones apart. */
export function restyledDeck({ index, slides }: Parameters<typeof deckOrder>[0]): RestyledDeck {
  const pages = deckOrder({ index, slides }).flatMap((id): DeckPage[] => {
    const entry = slides[id];
    return entry && !entry.held ? [{ id, slide: entry.slide }] : [];
  });
  const held = Object.values(slides).flatMap((entry) => (entry.held ? [entry.slide] : []));
  return { pages, held, faces: index.faces };
}

/* -------------------------------------------------------------------------- */
/* Looks                                                                       */
/* -------------------------------------------------------------------------- */

/** The id of a system theme's look. */
export const lookId = (namespace: string, theme: string): string => `${namespace}/${theme}`;

/** Splits a look id. */
function parseLookId(id: string): { namespace: string; theme: string } {
  const at = id.indexOf('/');
  return at < 0 ? { namespace: id, theme: '' } : { namespace: id.slice(0, at), theme: id.slice(at + 1) };
}

/** The system and theme of a look id. */
function findLook(id: string, systems: readonly InstalledSystem[]): { system: InstalledSystem; theme: SystemTheme } | null {
  const { namespace, theme } = parseLookId(id);
  const system = systems.find((s) => s.namespace === namespace);
  const found = system?.look.themes.find((t) => t.id === theme) ?? (theme === '' ? system?.look.themes[0] : undefined);
  return system && found ? { system, theme: found } : null;
}

/** A look's display title. */
export function lookTitle({ title, subtitle }: { title: string; subtitle?: string }): string {
  return subtitle ? `${title} \u00b7 ${subtitle}` : title;
}

/* -------------------------------------------------------------------------- */
/* Deck state                                                                  */
/* -------------------------------------------------------------------------- */

/** What the panel shows about the deck. */
export interface ThemeState {
  analysis: DeckAnalysis;
  /** The remembered looks, when the deck still matches them. */
  memory: ThemeMemory | null;
  /** The look the deck wears ('' for its own). */
  current: string;
  /** Slides that still wear colours of an earlier look. */
  strays: string[];
}

/** Reads the deck for the panel (memoized by the caller on the slide and index objects). */
export function readThemeState(slides: readonly DeckPage[], remembered: ThemeMemory | null, systems: readonly InstalledSystem[]): ThemeState {
  let memory = remembered;
  const current = currentLook(memory);
  const system = current ? systems.find((s) => s.namespace === parseLookId(current).namespace) : undefined;
  const analysis = analyzeDeck(slides.map((s) => s.slide), system?.look);
  if (memory && memoryMatch(memory, analysis.uses) < 0.5) memory = null;
  const strays: string[] = [];
  if (memory?.recent[0]) {
    const looks = [memory.recent[0], ...memory.recent.slice(1), memory.original];
    for (const { id, slide } of slides) if (strayUses(slide, looks, memory.original.on) > 0) strays.push(id);
  }
  return { analysis, memory, current: memory ? currentLook(memory) : ORIGINAL_LOOK, strays };
}

/* -------------------------------------------------------------------------- */
/* Typefaces                                                                   */
/* -------------------------------------------------------------------------- */

const GENERICS = /^(sans-serif|serif|monospace|system-ui|cursive|fantasy|ui-sans-serif|ui-serif|ui-monospace)$/i;

/**
 * The face a family needs carried: the deck's own, a design system's font
 * file, or a Google font; 'builtin' for generic and web-safe families; null
 * when the deck cannot carry it.
 */
function faceFor(family: string, faces: Record<string, DeckFace>, systems: readonly InstalledSystem[]): DeckFace | 'builtin' | null {
  if (!family || GENERICS.test(family) || webSafeFont(family)) return 'builtin';
  const lower = family.toLowerCase();
  const own = faceNamed(faces, family);
  if (own) return own;
  for (const system of systems) {
    for (const look of [system.look.heading, system.look.body]) {
      const face = look?.family.toLowerCase() === lower ? systemFace(look, system.namespace) : null;
      if (face) return face;
    }
  }
  const google = googleFont(family);
  return google ? googleFace(google) : null;
}

/** The generic a family falls back to. */
function genericOf(family: string, stack?: string): Generic {
  const last = stack ? familyList(stack).at(-1)?.toLowerCase() : undefined;
  if (last === 'serif' || last === 'monospace' || last === 'sans-serif') return last;
  return webSafeFont(family)?.generic ?? googleFont(family)?.generic ?? 'sans-serif';
}

/** The stack a look's typeface is written as: its family, then the generic it falls back to. */
export function lookStack({ family, stack }: LookFamily): string {
  if (!family) return '';
  if (GENERICS.test(family)) return family.toLowerCase();
  return formatFamilies([family, genericOf(family, stack)]);
}

/** A requested typeface change, resolved against what the deck can carry. */
export interface FontPlan {
  heading?: FamilyChange;
  body?: FamilyChange;
  wanted: DeckFace[];
  /** Families that could not be carried. */
  missing: string[];
}

/** Resolves heading/body stacks to changes and the faces they need. */
export function planFonts(analysis: DeckAnalysis, want: { heading?: string; body?: string }, faces: Record<string, DeckFace>, systems: readonly InstalledSystem[]): FontPlan {
  const plan: FontPlan = { wanted: [], missing: [] };
  for (const which of ['heading', 'body'] as const) {
    const stack = want[which];
    if (stack === undefined) continue;
    const family = familyList(stack)[0] ?? '';
    if ((family.toLowerCase() || '') === analysis[which]) continue;
    const face = faceFor(family, faces, systems);
    if (face === null) {
      plan.missing.push(family);
      continue;
    }
    if (face !== 'builtin') plan.wanted.push(face);
    plan[which] = { from: analysis[which], to: stack };
  }
  return plan;
}

/* -------------------------------------------------------------------------- */
/* Restyling                                                                   */
/* -------------------------------------------------------------------------- */

/** How slides are rewritten; `drawn` says what a stack is drawn with where it is only shown. */
function restyler({ faces }: RestyledDeck, colors: ColorRestyle | null, fonts: FontPlan | null, drawn: (stack: string) => string = (stack) => stack): (slide: Slide) => Slide {
  const declared = new Set([...Object.values(faces), ...(fonts?.wanted ?? [])].map((f) => f.family.toLowerCase()));
  const written = (change: FamilyChange | undefined): FamilyChange | undefined => (change ? { ...change, to: drawn(renderableStack(change.to, declared)) } : undefined);
  const families = { heading: written(fonts?.heading), body: written(fonts?.body) };
  return (slide) => restyleSlideFamilies(colors ? restyleSlideColors(slide, colors) : slide, families);
}

/** Restyles slides (colours, then typefaces); returns the changed ones and the faces the deck then carries. */
export function restyleDeck(deck: RestyledDeck, colors: ColorRestyle | null, fonts: FontPlan): { slides: Record<string, Slide>; faces: Record<string, DeckFace>; fontsDropped: boolean } {
  const run = (plan: FontPlan | null): { slides: Record<string, Slide>; used: ReadonlySet<string> } => {
    const restyled = restyler(deck, colors, plan);
    const slides: Record<string, Slide> = {};
    const all = [...deck.held];
    for (const { id, slide } of deck.pages) {
      const next = restyled(slide);
      if (next !== slide) slides[id] = next;
      all.push(next);
    }
    return { slides, used: usedFamilies(all) };
  };
  const { slides, used } = run(fonts);
  const faces = carryFaces(deck.faces, fonts.wanted, used);
  if (faces) return { slides, faces, fontsDropped: false };
  return { slides: run(null).slides, faces: deck.faces, fontsDropped: true };
}

/** A look worked out for a deck. */
export interface LookPlan {
  title: string;
  colors: ColorRestyle;
  fonts: FontPlan;
  /** What the deck remembers once it wears the look. */
  memory: ThemeMemory;
}

/** Works out a look (`''` for the original one) for the deck in `view`; null when it cannot wear it. */
export function planLook(id: string, view: ThemeState, { pages, faces }: RestyledDeck, systems: readonly InstalledSystem[]): LookPlan | null {
  const { analysis, memory } = view;
  if (!memory && (analysis.over || id === ORIGINAL_LOOK)) return null;
  const slides = pages.map((page) => page.slide);
  const original = memory?.original ?? originalEntry(analysis.slots, stackFor(slides, analysis.heading), stackFor(slides, analysis.body));
  const { on, ...own } = original;
  let applied: LookEntry = own;
  if (id !== ORIGINAL_LOOK) {
    const found = findLook(id, systems);
    if (!found) return null;
    const { look, title } = found.system;
    applied = {
      look: id,
      title: lookTitle({ title, ...(look.themes.length > 1 ? { subtitle: found.theme.name } : {}) }),
      colors: planColors(memory ? memorySlots(original) : analysis.slots, found.theme),
      ...(look.heading ? { heading: lookStack(look.heading) } : {}),
      ...(look.body ? { body: lookStack(look.body) } : {}),
    };
  }
  return {
    title: applied.title ?? 'Original look',
    colors: { from: memory ? [...memory.recent, original] : [original], to: applied.colors, ...(on ? { on } : {}), ...(memory ? {} : { assign: analysis.assign }) },
    fonts: planFonts(analysis, { heading: applied.heading, body: applied.body }, faces, systems),
    memory: nextMemory(memory, original, applied),
  };
}

/** One slide of the deck in a planned look, with each typeface named as `drawn` says. */
export function slideInLook(slide: Slide, plan: LookPlan, deck: RestyledDeck, drawn?: (stack: string) => string): Slide {
  const { colors, fonts } = plan;
  const added = fonts.wanted.filter((face) => !faceNamed(deck.faces, face.family)).length;
  const crowded = Object.keys(deck.faces).length + added > LIMITS.faces && restyleDeck(deck, colors, fonts).fontsDropped;
  return restyler(deck, colors, crowded ? null : fonts, drawn)(slide);
}

/** A slide of the deck, and the same slide in a look. */
export interface ShownLook {
  of: Slide;
  slide: Slide;
}

/** Slides longer than this, written out without the files they carry, are not drawn once more for every look. */
const SHOWN_MAX = 100_000;

const writtenLength = (slide: Slide): number => JSON.stringify(slide, (_, value: unknown) => (typeof value === 'string' && value.startsWith('data:') ? '' : value)).length;

/** The slide `current` in every look the deck could wear, by the look's id. */
export function slideInLooks(
  current: string | null,
  state: Parameters<typeof restyledDeck>[0],
  systems: readonly InstalledSystem[],
  drawn?: (stack: string) => string,
): Map<string, ShownLook> {
  const deck = restyledDeck(state);
  const of = deck.pages.find((page) => page.id === current)?.slide;
  if (!of || writtenLength(of) > SHOWN_MAX) return new Map();
  const view = readThemeState(deck.pages, readThemeMemory(state.index), systems);
  const looks = systems.flatMap(({ namespace, look }) => look.themes.map((theme) => lookId(namespace, theme.id)));
  return new Map(
    [ORIGINAL_LOOK, ...looks].flatMap((id): [string, ShownLook][] => {
      const plan = planLook(id, view, deck, systems);
      return plan ? [[id, { of, slide: slideInLook(of, plan, deck, drawn) }]] : [];
    }),
  );
}
