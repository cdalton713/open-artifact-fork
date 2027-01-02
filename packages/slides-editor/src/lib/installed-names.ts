/** Names of installed fonts: which ones a deck can use, which are worth looking for, and what a typed name finds. */

import { cleanFamily } from '@openartifactsai/editor-kit';
import { FAMILY_PATTERN, GENERIC_FAMILIES } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Faces drawn for the system and for the web that computers come with or designers install. */
export const FAMILIAR_FONTS: readonly string[] = [
  'ABC Diatype', 'ABC Favorit', 'Aeonik', 'American Typewriter', 'Apercu', 'Aptos', 'Avenir', 'Avenir Next', 'Avenir Next Condensed',
  'Bahnschrift', 'Baskerville', 'Berkeley Mono', 'Big Caslon', 'Bodoni 72', 'Book Antiqua', 'Bradley Hand', 'Brandon Grotesque', 'Bricolage Grotesque',
  'Cabinet Grotesk', 'Calibre', 'Calibri', 'Cambria', 'Candara', 'Canela', 'Cascadia Code', 'Century Gothic', 'Chalkboard', 'Charter', 'Circular Std',
  'Clash Display', 'Cochin', 'Consolas', 'Constantia', 'Copperplate', 'Corbel', 'Departure Mono', 'Didot', 'Druk', 'Fira Code', 'Founders Grotesk',
  'Franklin Gothic Medium', 'Fraunces', 'Futura', 'GT America', 'GT Sectra', 'GT Walsheim', 'Geist', 'Geist Mono', 'General Sans', 'Gill Sans', 'Gilroy',
  'Gloock', 'Gotham', 'Graphik', 'Helvetica Neue', 'Hoefler Text', 'IBM Plex Mono', 'IBM Plex Sans', 'IBM Plex Serif', 'Impact', 'Instrument Sans',
  'Instrument Serif', 'Iowan Old Style', 'JetBrains Mono', 'Maison Neue', 'Marker Felt', 'Menlo', 'Monaco', 'Monaspace Neon', 'Museo Sans', 'National 2',
  'Neue Haas Grotesk Display Pro', 'Neue Montreal', 'New York', 'Noteworthy', 'Optima', 'PP Editorial New', 'PP Neue Montreal', 'Palatino', 'Phosphate',
  'Proxima Nova', 'Recoleta', 'Rockwell', 'SF Mono', 'SF Pro', 'SF Pro Display', 'SF Pro Rounded', 'SF Pro Text', 'Satoshi', 'Segoe UI', 'Seravek',
  'S\u00f6hne', 'Suisse Intl', 'Superclarendon', 'Untitled Sans', 'Whyte', 'Zapfino',
];

/** Faces a Linux desktop draws a name it does not have with. */
export const LINUX_STAND_INS: readonly string[] = ['Inter', 'Liberation Sans', 'Liberation Serif', 'DejaVu Sans', 'Noto Sans', 'Roboto', 'Open Sans', 'Cantarell', 'Ubuntu'];

const PICTURE_FONTS = ['icon', 'symbol', 'awesome', 'glyph', 'dingbat', 'webdings', 'wingdings', 'emoji'];

/** True for a family text of a deck can be set in: its name fits the format, and it draws letters. */
export function deckCanName(family: string): boolean {
  const name = family.trim().toLowerCase();
  return FAMILY_PATTERN.test(family) && !(GENERIC_FAMILIES as readonly string[]).includes(name) && !PICTURE_FONTS.some((word) => name.includes(word));
}

/** The families of a computer's font list a menu shows. */
export const menuFamilies = (listed: readonly string[]): string[] => listed.filter((family) => !family.startsWith('.') && deckCanName(family));

/** A family name as the deck writes it for a font file someone adds; null when nothing of it can be used. */
export function addedFamily(name: string): string | null {
  const latin = Array.from(name.normalize('NFC'), (letter) => (/[\p{Script=Latin}\d _-]/u.test(letter) ? letter : ' ')).join('');
  const start = latin.search(/\p{L}/u);
  const family = start < 0 ? '' : latin.slice(start).split(' ').filter(Boolean).join(' ').slice(0, 40).trim();
  return deckCanName(family) ? family : null;
}

/** What is known when a name is typed. */
export interface TypedNameContext {
  /** Every installed font is on the list already. */
  listed: boolean;
  /** Installed fonts found so far. */
  known: readonly string[];
  /** Whether this computer draws a font of that name which the deck does not bring itself. */
  installed(family: string): boolean;
}

/** The installed font a typed name means, when the list lacks it; a name typed in small letters gets capitals. */
export function typedFamily(typed: string, { listed, known, installed }: TypedNameContext): string | null {
  const name = cleanFamily(typed);
  if (listed || name.length < 3 || !installed(name)) return null;
  const found = known.find((family) => same(family, name));
  if (found) return found;
  return name === name.toLowerCase() ? name.split(' ').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ') : name;
}

/** What an empty search says: with the whole list at hand there is nothing more to find. */
export const noFontMatches = (listed: boolean): string => (listed ? uiText('No matches') : uiText('No matches. To find an installed font, type its full name.'));
