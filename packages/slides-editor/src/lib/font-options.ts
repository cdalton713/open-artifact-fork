/**
 * What a Font menu lists, in order: the inherited font, the typefaces of this
 * presentation, those of each design system, and every font there is. A
 * family may stand under more than one heading.
 */

import { faceKey, formatFamilies, type DeckFace } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';
import { FACE_LIMIT_REASON } from './font-words.ts';
import { faceNamed, faceStack, firstFamily, GENERIC_CHOICES, googleFace, googleFont, GOOGLE_FONTS, WEB_SAFE_FONTS, webSafeFont, type Generic } from './fonts.ts';

/** One line of the menu. */
export interface FontOption {
  /** Tells it from every other line. */
  value: string;
  label: string;
  group: string;
  /** The family it sets; absent for the inherited font and the generic ones. */
  family?: string;
  /** What it writes when it names no family, and what its label is drawn in. */
  css: string;
  /** The kind of letters it has, when a design system says. */
  generic?: Generic;
  /** What the deck has to carry for it. */
  face?: DeckFace;
  disabled?: boolean;
  /** Why it is disabled. */
  title?: string;
  /** Others do not see the font: the deck has no file of it. */
  unshared?: boolean;
}

/** The typefaces of a design system: `face` is the system's own file, null when it ships none. */
export interface SystemFamilies {
  title: string;
  families: readonly { family: string; generic?: Generic; face: DeckFace | null }[];
}

export interface FontMenuContext {
  faces: Readonly<Record<string, DeckFace>>;
  systems: readonly SystemFamilies[];
  /** Families known to be installed here. */
  installed: readonly string[];
  /** Families the deck's text is set in, in lower case. */
  used: ReadonlySet<string>;
  /** Whether the deck can take another typeface. */
  room: boolean;
  /** Whether only people who have the family see it. */
  unshared(family: string): boolean;
}

const NOT_IN_DECK = uiText('This font isn\u2019t in the presentation yet. Ask the agent to add it.');

const lower = (name: string): string => name.trim().toLowerCase();
const builtIn = (family: string): boolean => Boolean(webSafeFont(family) ?? googleFont(family));
const byLabel = (a: { label: string }, b: { label: string }): number => a.label.localeCompare(b.label);

/** Headings of the design systems, told apart from each other and from the menu's own. */
function headings(systems: readonly SystemFamilies[], taken: readonly string[]): string[] {
  const used = new Set(taken.map(lower));
  return systems.map(({ title }) => {
    let name = title;
    for (let n = 2; used.has(lower(name)); n += 1) name = `${title} ${n}`;
    used.add(lower(name));
    return name;
  });
}

/** The lines of a Font menu for text set in `stack`; `base` names the font it has without one of its own. */
export function fontOptions(stack: string | null | undefined, base: string | null, context: FontMenuContext): FontOption[] {
  const { faces, systems, installed, used, room } = context;
  const here = uiText('In this presentation');
  const all = uiText('All fonts');

  /** A family as a line; `offered` is the face to carry for it, undefined when it needs none. */
  const line = (group: string, name: string, offered?: DeckFace | null, generic?: Generic): FontOption => {
    const carried = faceNamed(faces, name);
    const family = carried?.family ?? name;
    const unshared = carried !== undefined && context.unshared(family);
    // A design system's file is worth more than the bare name of a font.
    const face = carried === undefined || (unshared && offered?.src !== undefined) ? (offered ?? undefined) : undefined;
    const full = face !== undefined && carried === undefined && !room;
    return {
      value: `${group}|${lower(family)}`,
      label: family,
      group,
      family,
      css: faceStack(family, generic),
      ...(generic ? { generic } : {}),
      ...(face ? { face } : {}),
      ...(full ? { disabled: true, title: FACE_LIMIT_REASON } : {}),
      ...(unshared ? { unshared } : {}),
    };
  };
  const genericLine = (group: string, key: string): FontOption[] => GENERIC_CHOICES.filter((choice) => choice.key === key).map(({ label, css }) => ({ value: `${group}|${key}`, label, group, css }));
  const installedFace = (family: string): DeckFace => ({ family, installed: [] });

  const titles = headings(systems, [here, all]);
  const ofSystems = systems.flatMap(({ families }, at) => {
    const listed = families.filter(({ family }, i) => families.findIndex((other) => lower(other.family) === lower(family)) === i);
    return listed.map(({ family, generic, face }): FontOption => {
      const google = googleFont(family);
      const isHere = installed.some((name) => lower(name) === lower(family));
      const offered = face ?? (google ? googleFace(google) : webSafeFont(family) ? undefined : isHere ? installedFace(family) : null);
      const option = line(titles[at]!, family, offered, generic);
      return offered === null && !faceNamed(faces, family) ? { ...option, disabled: true, title: NOT_IN_DECK } : option;
    });
  });

  const inSystem = new Set(ofSystems.map((option) => lower(option.label)));
  const own = installed.filter((family) => !builtIn(family) && !inSystem.has(lower(family)));
  const everything = [
    ...WEB_SAFE_FONTS.map(({ family }) => line(all, family)),
    ...GOOGLE_FONTS.map((font) => line(all, font.family, googleFace(font))),
    ...own.map((family) => line(all, family, installedFace(family))),
    ...genericLine(all, 'helvetica'),
  ].sort(byLabel);

  const present = Object.values(faces).map((face) => line(here, face.family));
  const set = firstFamily(stack ?? undefined);
  const known = (family: string): boolean => Boolean(faceNamed(faces, family)) || GENERIC_CHOICES.some(({ key }) => key === lower(family)) || everything.some((option) => lower(option.label) === lower(family)) || inSystem.has(lower(family));
  if (set && !known(set)) present.push({ ...line(here, set), css: stack! });
  present.push(...['sans-serif', 'serif', 'monospace'].flatMap((key) => genericLine(here, key)));
  const held = new Set(present.map((option) => lower(option.label)));
  present.push(...everything.filter((option) => !option.disabled && option.family && used.has(lower(option.family)) && !held.has(lower(option.family))).map((option) => ({ ...option, group: here, value: `${here}|${lower(option.label)}` })));

  return [...(base === null ? [] : [{ value: '', label: base, group: '', css: '' }]), ...present, ...ofSystems, ...everything];
}

/** The line a stored `font-family` stands for; the inherited one for none. */
export function currentOption(options: readonly FontOption[], stack: string | null | undefined): FontOption | undefined {
  const first = firstFamily(stack ?? undefined);
  if (!first) return options.find((option) => option.value === '');
  return options.find((option) => (option.family ? lower(option.family) === lower(first) : option.value.endsWith(`|${lower(first)}`)));
}

/** The line of a font someone typed the name of. */
export function typedOption(family: string, room: boolean): FontOption {
  return { value: `typed|${lower(family)}`, label: family, group: uiText('All fonts'), family, css: faceStack(family), face: { family, installed: [] }, ...(room ? {} : { disabled: true, title: FACE_LIMIT_REASON }) };
}

/**
 * What to write for a chosen line. The kind of letters to fall back to is the
 * one the text already names for that family, else what is known of the font,
 * else what `measured` finds by drawing it.
 */
export function optionStack(option: FontOption, stack: string | null | undefined, measured: (family: string) => Generic): string {
  const { family } = option;
  if (family === undefined) return option.css;
  if (stack && lower(firstFamily(stack) ?? '') === lower(family)) return stack;
  return builtIn(family) || option.generic ? option.css : faceStack(family, measured(family));
}

/** The key the deck lists a face under. */
export const keyOf = (faces: Readonly<Record<string, DeckFace>>, family: string): string => Object.keys(faces).find((key) => lower(faces[key]!.family) === lower(family)) ?? faceKey(family);

/** A family's name alone, as a label is drawn in it. */
export const previewStack = (option: FontOption): string => (option.family ? formatFamilies([option.family, 'sans-serif']) : option.css);
