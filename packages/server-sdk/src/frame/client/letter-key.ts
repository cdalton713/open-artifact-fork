/** The last letter of the Latin blocks in Unicode; Greek, Cyrillic and all other scripts come after it. */
const LAST_LATIN_LETTER = 0x24f;

/**
 * The key types this letter. On a keyboard set to a script without it, the key that has the letter otherwise, as for the
 * browser's own shortcuts.
 */
export const typesLetter = (ev: Pick<KeyboardEvent, 'key' | 'keyCode'>, letter: string): boolean =>
  ev.key.toLowerCase() === letter.toLowerCase() || (ev.keyCode === letter.toUpperCase().charCodeAt(0) && ev.key.charCodeAt(0) > LAST_LATIN_LETTER);
