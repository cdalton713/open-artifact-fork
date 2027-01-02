/**
 * The typefaces the Font menu offers beyond the deck's own faces: the
 * generic families, the faces every computer has, and a short list of
 * Google fonts. Picking a Google font makes the deck carry it (a `faces`
 * entry with its stylesheet link), so the slide renders it anywhere.
 *
 * Also the weight menu's variants: which weights (and italics) a family
 * offers, and how a weight is named.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { drawnFontFiles, faceKey, faceOrigin, familyList, formatFamilies, GENERIC_FAMILIES, isOfficeFont, LIMITS, weightSpan, type DeckFace } from '@openartifactsai/slides-core';
import { linkedCuts } from './google-links.ts';

/** The generic family a face falls back to. */
export type Generic = 'sans-serif' | 'serif' | 'monospace';

/** A face every platform ships. */
export interface WebSafeFont {
  family: string;
  generic: Generic;
}

/** A Google font: its variable weight range or static weights, and whether it has italics. */
export interface GoogleFont extends WebSafeFont {
  /** Weights the stylesheet link asks for (default 400, 500, 600, 700). */
  weights?: number[];
  wght?: [number, number];
  statics?: number[];
  italic: boolean;
}

/** Faces every computer has (the slide compiler accepts them undeclared). */
export const WEB_SAFE_FONTS: readonly WebSafeFont[] = [
  { family: 'Arial', generic: 'sans-serif' },
  { family: 'Georgia', generic: 'serif' },
  { family: 'Times New Roman', generic: 'serif' },
  { family: 'Courier New', generic: 'monospace' },
  { family: 'Verdana', generic: 'sans-serif' },
  { family: 'Tahoma', generic: 'sans-serif' },
  { family: 'Trebuchet MS', generic: 'sans-serif' },
];

/** Google fonts the menu offers. */
export const GOOGLE_FONTS: readonly GoogleFont[] = [
  { family: 'Inter', generic: 'sans-serif', wght: [100, 900], italic: true },
  { family: 'Roboto', generic: 'sans-serif', weights: [400, 500, 700], wght: [100, 900], italic: true },
  { family: 'Open Sans', generic: 'sans-serif', wght: [300, 800], italic: true },
  { family: 'Lato', generic: 'sans-serif', weights: [400, 700], statics: [100, 300, 400, 700, 900], italic: true },
  { family: 'Montserrat', generic: 'sans-serif', wght: [100, 900], italic: true },
  { family: 'Poppins', generic: 'sans-serif', statics: [100, 200, 300, 400, 500, 600, 700, 800, 900], italic: true },
  { family: 'Raleway', generic: 'sans-serif', wght: [100, 900], italic: true },
  { family: 'Nunito', generic: 'sans-serif', wght: [200, 1000], italic: true },
  { family: 'Playfair Display', generic: 'serif', wght: [400, 900], italic: true },
  { family: 'Merriweather', generic: 'serif', weights: [400, 700], wght: [300, 900], italic: true },
  { family: 'Work Sans', generic: 'sans-serif', wght: [100, 900], italic: true },
  { family: 'DM Sans', generic: 'sans-serif', wght: [100, 1000], italic: true },
  { family: 'Manrope', generic: 'sans-serif', wght: [200, 800], italic: false },
  { family: 'Space Grotesk', generic: 'sans-serif', wght: [300, 700], italic: false },
  { family: 'Lora', generic: 'serif', wght: [400, 700], italic: true },
  { family: 'Bebas Neue', generic: 'sans-serif', statics: [400], italic: false },
  { family: 'Caveat', generic: 'sans-serif', wght: [400, 700], italic: false },
];

/** Generic entries of the Font menu: their label and the stack they write. */
export const GENERIC_CHOICES: ReadonlyArray<{ key: string; label: string; css: string }> = [
  { key: 'sans-serif', label: uiText('Sans-serif'), css: 'sans-serif' },
  { key: 'serif', label: uiText('Serif'), css: 'serif' },
  { key: 'monospace', label: uiText('Monospace'), css: 'monospace' },
  { key: 'helvetica', label: 'Helvetica', css: formatFamilies(['Helvetica', 'Arial', 'sans-serif']) },
];

const lower = (s: string): string => s.trim().toLowerCase();

/** The Google font named `family`, if the catalog has it. */
export function googleFont(family: string): GoogleFont | undefined {
  return GOOGLE_FONTS.find((f) => lower(f.family) === lower(family));
}

/** The web-safe face named `family`, if it is one. */
export function webSafeFont(family: string): WebSafeFont | undefined {
  return WEB_SAFE_FONTS.find((f) => lower(f.family) === lower(family));
}

/** The stylesheet link of a Google font. */
export function googleFontHref(font: GoogleFont): string {
  return `https://fonts.googleapis.com/css2?family=${font.family.replace(/ +/g, '+')}:wght@${(font.weights ?? [400, 500, 600, 700]).join(';')}&display=swap`;
}

/** The deck face a Google font is carried as. */
export function googleFace(font: GoogleFont): DeckFace {
  return { family: font.family, href: googleFontHref(font) };
}

/** The stack a named face is written with: the face, then its generic family. */
export function faceStack(family: string, generic: Generic = webSafeFont(family)?.generic ?? googleFont(family)?.generic ?? 'sans-serif'): string {
  return formatFamilies([family, generic]);
}

const isGeneric = (name: string): boolean => (GENERIC_FAMILIES as readonly string[]).includes(lower(name)) || lower(name) === '-apple-system';

/** The deck's face for `family`, whatever case it is written in. */
export function faceNamed(faces: Readonly<Record<string, DeckFace>>, family: string): DeckFace | undefined {
  return Object.values(faces).find((face) => lower(face.family) === lower(family));
}

/**
 * `css` for text that is set in `stack` now: a font of the deck standing
 * second in `stack` (a CJK companion, say) stays second behind the new one.
 */
export function withSecondFont(css: string, stack: string | undefined, faces: Readonly<Record<string, DeckFace>>): string {
  const second = familyList(stack ?? '')[1];
  const [first, ...rest] = familyList(css);
  if (!second || !first || isGeneric(second) || isGeneric(first) || !faceNamed(faces, second)) return css;
  return formatFamilies([first, ...(lower(second) === lower(first) ? [] : [second]), ...rest.filter(isGeneric)]);
}

/** The first family of a `font-family` value. */
export function firstFamily(value: string | undefined): string | null {
  return value ? (familyList(value)[0] ?? null) : null;
}

/** Adds every Google font's stylesheet to this document (for the menu's previews). */
export function loadMenuFonts(doc: Document = document): void {
  for (const font of GOOGLE_FONTS) {
    const href = googleFontHref(font);
    if (doc.head.querySelector(`link[href="${CSS.escape(href)}"]`)) continue;
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    doc.head.appendChild(link);
  }
}

/* -------------------------------------------------------------------------- */
/* Weights                                                                     */
/* -------------------------------------------------------------------------- */

/** A weight with or without italics. */
export interface FontVariant {
  weight: number;
  italic: boolean;
}

const WEIGHT_LABELS = [
  uiText('Thin'), uiText('Extra light'), uiText('Light'),
  uiText('Regular'), uiText('Medium'), uiText('Semibold'),
  uiText('Bold'), uiText('Extra bold'), uiText('Black'),
];
const WEIGHTS = WEIGHT_LABELS.map((_, index) => (index + 1) * 100);

/** A weight rounded to the nearest hundred, 100–900. */
export function normalizeWeight(weight: number): number {
  if (Number.isNaN(weight)) return 400;
  return WEIGHTS.find(step => weight < step + 50) ?? WEIGHTS.at(-1)!;
}

/** "Semibold", "Semibold italic", "Italic" (regular italic). */
export function variantLabel({ weight, italic }: FontVariant): string {
  const normalized = normalizeWeight(weight);
  const name = WEIGHT_LABELS[normalized / 100 - 1] ?? String(weight);
  if (!italic) return name;
  return normalized === 400 ? uiText('Italic') : uiFormat`${name} italic`;
}

/** The menu key of a variant: `600`, `600i`. */
export function variantKey({ weight, italic }: FontVariant): string {
  return `${normalizeWeight(weight)}${italic ? 'i' : ''}`;
}

/** Reads {@link variantKey}. */
export function parseVariantKey(key: string): FontVariant | null {
  const m = /^(\d{3})(i?)$/.exec(key);
  return m ? { weight: Number(m[1]), italic: m[2] === 'i' } : null;
}

const both = (weights: readonly number[], italic: boolean): FontVariant[] => weights.flatMap((weight) => (italic ? [{ weight, italic: false }, { weight, italic: true }] : [{ weight, italic: false }]));

/** Fonts drawn like the four-cut fonts of Office they stand in for. */
const FOUR_CUT_FONTS = new Set(['helvetica', 'helvetica neue', 'carlito', 'caladea', 'arimo', 'tinos', 'cousine', 'gelasio']);

/** The variants a deck's own files, or the link it carries, draw. Without a heavy one, Bold is drawn from what there is. */
function carriedVariants(face: DeckFace): FontVariant[] {
  const cuts =
    faceOrigin(face) === 'link'
      ? linkedCuts(face.href!, face.family)
      : drawnFontFiles(face).map((file) => ({ span: weightSpan(file.weight) ?? ([400, 400] as const), italic: file.style !== undefined && file.style !== 'normal' }));
  const found = new Map<string, FontVariant>();
  for (const { span: [low, high], italic } of cuts) {
    const steps = WEIGHTS.filter((weight) => weight >= low && weight <= high);
    for (const weight of steps.length ? steps : [normalizeWeight(low)]) found.set(variantKey({ weight, italic }), { weight, italic });
  }
  const list = [...found.values()];
  if (list.length && list.every(({ weight }) => weight < 600)) list.push({ weight: 700, italic: false });
  return list;
}

/**
 * The variants text set in `stack` can be drawn in: those of the deck's own
 * face, a Google font's range or statics, the four of a web-safe face, else
 * every weight with italics. An Office font the deck does not carry is drawn
 * by the font after it.
 */
export function familyVariants(stack: string | null, faces: Readonly<Record<string, DeckFace>> = {}): FontVariant[] {
  const [first = '', second] = familyList(stack ?? '');
  const standsIn = isOfficeFont(first) && !faceNamed(faces, first);
  if (standsIn && (!second || isGeneric(second))) return both([400, 700], true);
  const family = standsIn ? second! : first;
  const face = faceNamed(faces, family);
  const carried = face ? carriedVariants(face) : [];
  if (carried.length) return carried;
  const google = googleFont(family);
  if (google) {
    const weights = google.wght ? WEIGHTS.filter((w) => w >= google.wght![0] && w <= google.wght![1]) : [...(google.statics ?? [400])];
    return both(weights, google.italic);
  }
  return webSafeFont(family) || FOUR_CUT_FONTS.has(lower(family)) ? both([400, 700], true) : both(WEIGHTS, true);
}

/** The weight menu: what `stack` can be drawn in, with `current` added when it is not one of them. */
export function variantChoices(stack: string | null, current: FontVariant | null, faces: Readonly<Record<string, DeckFace>> = {}): FontVariant[] {
  const list = familyVariants(stack, faces);
  if (current && !list.some((v) => v.weight === normalizeWeight(current.weight) && v.italic === current.italic)) {
    list.push({ weight: normalizeWeight(current.weight), italic: current.italic });
  }
  return list.sort((a, b) => a.weight - b.weight || Number(a.italic) - Number(b.italic));
}

/* -------------------------------------------------------------------------- */
/* Room                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * The deck's faces with `wanted` carried too; a family it already carries
 * stays as it is. A full deck gives up faces no text uses, only as many as it
 * needs: first those that can be had again (a link, or nothing stored), then
 * those with files. Null when that leaves no room.
 */
export function carryFaces(faces: Record<string, DeckFace>, wanted: readonly DeckFace[], used: ReadonlySet<string>, limit: number = LIMITS.faces): Record<string, DeckFace> | null {
  const added = new Map(wanted.filter((face) => !faceNamed(faces, face.family)).map((face) => [faceKey(face.family), face]));
  if (added.size === 0) return faces;
  let over = Object.keys({ ...faces, ...Object.fromEntries(added) }).length - limit;
  const kept = { ...faces };
  if (over > 0) {
    const needed = new Set(wanted.map((face) => lower(face.family)));
    const spare = Object.entries(faces).filter(([, face]) => !used.has(lower(face.family)) && !needed.has(lower(face.family)));
    for (const [key] of [...spare.filter(([, face]) => faceOrigin(face) !== 'files'), ...spare.filter(([, face]) => faceOrigin(face) === 'files')]) {
      if (over <= 0) break;
      delete kept[key];
      over -= 1;
    }
    if (over > 0) return null;
  }
  return { ...kept, ...Object.fromEntries(added) };
}
