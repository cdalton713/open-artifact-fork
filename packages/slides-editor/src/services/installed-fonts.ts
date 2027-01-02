/**
 * The fonts installed on this computer: which ones the page has found, and
 * which fonts of the deck are missing here. A browser that lists them does so
 * only when asked and allowed; until then well-known names are tried one by
 * one, and any other is found by typing its name.
 */

import { create } from 'zustand';
import { createInstalledFonts, localFontAccess, type LocalFontAccess } from '@openartifactsai/editor-kit';
import { faceOrigin, type DeckFace } from '@openartifactsai/slides-core';
import { installedTextWidth, isFontAvailable } from '@openartifactsai/ui/font-probe';
import { faceNamed } from '../lib/fonts.ts';
import { lacksCopies, missingFamilies } from '../lib/missing-fonts.ts';
import { deckCanName, FAMILIAR_FONTS, LINUX_STAND_INS, menuFamilies, typedFamily } from '../lib/installed-names.ts';
import { useDeck } from '../state/deck.ts';

interface InstalledFontsState {
  /** Whether the page may list them; 'unknown' until it was looked into. */
  access: 'unknown' | LocalFontAccess;
  /** Every one of them is in `families`. */
  listed: boolean;
  /** Those found so far that a deck can use. */
  families: readonly string[];
  /** Families chosen moments ago or being copied, in lower case. */
  settling: ReadonlySet<string>;
}

export const useInstalledFonts = create<InstalledFontsState>(() => ({ access: 'unknown', listed: false, families: [], settling: new Set() }));

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/* -------------------------------------------------------------------------- */
/* An open menu keeps its lines                                                */
/* -------------------------------------------------------------------------- */

let openMenus = 0;
let waiting: (() => void)[] = [];

/** Keeps the list as it is while a menu shows it; the returned function lets changes in again. */
export function holdFontList(): () => void {
  let held = true;
  openMenus += 1;
  return () => {
    if (!held) return;
    held = false;
    openMenus -= 1;
    if (openMenus) return;
    const changes = waiting;
    waiting = [];
    for (const change of changes) change();
  };
}

/** Makes a change to the list, once no menu shows it. */
function whenShown(change: () => void): void {
  if (openMenus) waiting.push(change);
  else change();
}

/* -------------------------------------------------------------------------- */
/* Finding them                                                                */
/* -------------------------------------------------------------------------- */

/** True while a person waits for the list in the menu they asked in. */
let askedInMenu = false;

export const localFonts = createInstalledFonts(({ access, installed }) => {
  const take = (): void => useInstalledFonts.setState({ ...(access ? { access } : {}), ...(installed ? { listed: true, families: menuFamilies(installed) } : {}) });
  if (askedInMenu) take();
  else whenShown(take);
});

const WIDTH_SAMPLES = ['The quick brown fox', 'JUMPS OVER 1234', 'fi&%@gQ'];
const widthsOf = (family: string): string => WIDTH_SAMPLES.map((text) => installedTextWidth(`100px "${family}", monospace`, text)).join();

/** Linux draws a font it lacks with another; the letters then have that one's widths. */
function drawnByStandIn(family: string): boolean {
  if (typeof navigator === 'undefined' || !navigator.userAgent.includes('Linux')) return false;
  const widths = widthsOf(family);
  return LINUX_STAND_INS.some((other) => !same(other, family) && isFontAvailable(other) && widthsOf(other) === widths);
}

/** Whether this computer has the font itself, whatever files the deck brings. */
export const isInstalledHere = (family: string): boolean => localFonts.has(family) || (isFontAvailable(family) && !drawnByStandIn(family));

const tried = new Set<string>();

/** Looks for fonts by name, each only once, a few at a time. */
async function tryNames(names: readonly string[]): Promise<void> {
  const found: string[] = [];
  for (const family of names) {
    const key = family.toLowerCase();
    if (tried.has(key) || !deckCanName(family)) continue;
    tried.add(key);
    if (tried.size % 10 === 0) await new Promise((resolve) => setTimeout(resolve));
    if (isInstalledHere(family)) found.push(family);
  }
  if (found.length) whenShown(() => found.forEach(rememberInstalled));
}

/** Lists a family found some other way. */
export function rememberInstalled(family: string): void {
  const { listed, families } = useInstalledFonts.getState();
  if (!listed && !families.some((known) => same(known, family))) useInstalledFonts.setState({ families: [...families, family] });
}

async function scan(names: readonly string[]): Promise<void> {
  if (localFonts.listed()) return;
  const access = await localFontAccess();
  await tryNames([...FAMILIAR_FONTS, ...names]);
  if (access === 'granted') await localFonts.list();
  else whenShown(() => useInstalledFonts.setState({ access }));
}

let scanning: Promise<void> | null = null;

/** Looks for the installed fonts, and for `names` among them. Never asks for permission. */
export function scanInstalledFonts(names: readonly string[]): Promise<void> {
  const run: Promise<void> = scan(names).finally(() => {
    if (scanning === run) scanning = null;
  });
  scanning = run;
  return run;
}

/** Resolves to whether every installed font is listed, once a list on its way is in. */
export async function installedFontsListed(): Promise<boolean> {
  await scanning;
  return localFonts.listed();
}

/** Asks to list the installed fonts, in the open menu; false when the page may not. */
export async function showInstalledFonts(): Promise<boolean> {
  askedInMenu = true;
  return localFonts.list().finally(() => {
    askedInMenu = false;
  });
}

/** The installed font someone means by typing its name, when the menu does not list it. */
export function typedInstalledFamily(typed: string): string | null {
  const { access, listed, families } = useInstalledFonts.getState();
  if (access === 'unknown') return null;
  const { faces } = useDeck.getState().index;
  const broughtAlong = (family: string): boolean => {
    const face = faceNamed(faces, family);
    return face !== undefined && faceOrigin(face) !== 'none';
  };
  return typedFamily(typed, { listed, known: families, installed: (family) => deckCanName(family) && !broughtAlong(family) && isInstalledHere(family) });
}

/* -------------------------------------------------------------------------- */
/* The deck's installed fonts                                                  */
/* -------------------------------------------------------------------------- */

/** The deck's fonts, in lower case, that are missing on this computer; none until it was looked into. */
export function missingNow(): Set<string> {
  const { access, families } = useInstalledFonts.getState();
  if (access === 'unknown') return new Set();
  return missingFamilies(useDeck.getState().index.faces, (family) => families.some((known) => same(known, family)) || isInstalledHere(family));
}

/** Whether only people who have the font see it. Said once it is known what this computer has, and not while a copy is on its way. */
export function isUnshared(family: string, faces: Readonly<Record<string, DeckFace>>, { access, settling }: Pick<InstalledFontsState, 'access' | 'settling'>): boolean {
  return access !== 'unknown' && !settling.has(family.toLowerCase()) && lacksCopies(faces, family);
}
