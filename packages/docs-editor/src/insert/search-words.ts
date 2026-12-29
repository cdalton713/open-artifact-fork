/** What a menu's words are compared by, so that a reader finds a row however they type its name. */

/** Lower case and without accents: `titulo` finds "Título". Korean syllables and Japanese voiced kana stay whole. */
export const searchWords = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase();
