/** What adding fonts and running out of room for them says. */

import type { FontRefusal } from '@openartifactsai/editor-kit';
import { LIMITS } from '@openartifactsai/slides-core';
import { uiLocale } from '@openartifactsai/ui/language';
import { uiFormat, uiText } from '../i18n/locale.ts';

/** Why a font cannot be added, on an option of the menu. */
export const FACE_LIMIT_REASON = uiFormat`A presentation carries up to ${LIMITS.faces} typefaces, and every one is in use`;
/** The same, said after the attempt. */
export const FACE_LIMIT_SENTENCE = uiFormat`A presentation carries up to ${LIMITS.faces} typefaces, and every one is in use.`;

export const fontsAdded = (count: number): string => (count === 1 ? uiFormat`${count} font added to the Font menu.` : uiFormat`${count} fonts added to the Font menu.`);

export const stillLinked = (family: string): string => uiFormat`${family} still comes from Google Fonts. To use your files, add them with the regular style.`;

/** The reason given for files that were not added, one result each (null: added): the one they all share, else that it failed. */
export function refusalOf(results: readonly (FontRefusal | null)[]): FontRefusal | null {
  const [first = null] = results;
  return results.every((result) => result === first) ? first : 'failed';
}

/** Why `count` font files were not added. */
export function fontRefusal(reason: FontRefusal, count: number): string {
  const one = count === 1;
  switch (reason) {
    case 'not-a-font':
      return one ? uiText('One file can\u2019t be used. Add a .ttf, .otf, .woff, or .woff2 font.') : uiFormat`${count} files can\u2019t be used. Add .ttf, .otf, .woff, or .woff2 fonts.`;
    case 'too-large':
      return one ? uiText('One font file is over the 32 MB limit. Try its .woff2 version, which is smaller.') : uiFormat`${count} font files are over the 32 MB limit. Try their .woff2 versions, which are smaller.`;
    case 'name':
      return one ? uiText('One font\u2019s name can\u2019t be used here. Try another font.') : uiFormat`${count} font names can\u2019t be used here. Try other fonts.`;
    default:
      return one ? uiText('One font file couldn\u2019t be added. Try again, or try another file.') : uiFormat`${count} font files couldn\u2019t be added. Try again, or try other files.`;
  }
}

/** Replacing left words alone: `byFont` matches for a font this computer lacks, `others` for another reason. */
export function keptForFont(byFont: number, others: number): string {
  const font =
    byFont === 1
      ? uiText('1 match wasn\u2019t changed because of its font. Edit the text to pick another.')
      : uiFormat`${byFont} matches weren\u2019t changed because of their font. Edit the text to pick another.`;
  if (!others) return font;
  const rest = others === 1 ? uiText('1 match can\u2019t be changed here.') : uiFormat`${others} matches can\u2019t be changed here.`;
  return uiFormat`${rest} ${font}`;
}

/** Fonts of a paste the deck has no room for. */
export function facesLeftOut(families: readonly string[]): string {
  const fonts = new Intl.ListFormat(uiLocale(), { style: 'short', type: 'conjunction' }).format(families);
  const room = Math.max(1, LIMITS.faces - families.length);
  return families.length === 1
    ? uiFormat`A presentation carries up to ${LIMITS.faces} typefaces, so ${fonts} was left out. Ask the agent to bring it down to ${room} typefaces, then paste again.`
    : uiFormat`A presentation carries up to ${LIMITS.faces} typefaces, so ${fonts} were left out. Ask the agent to bring it down to ${room} typefaces, then paste again.`;
}
