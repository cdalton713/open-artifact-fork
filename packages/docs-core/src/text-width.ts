/** Characters set as wide as the font size: Chinese, Japanese, Korean, full-width forms and emoji. */
const WIDE = /[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\ufe30-\uffef]|[^\0-\uffff]/u;

/** About how wide words are, a wide character counting `wide` and any other `narrow`. */
export function textWidth(words: string, wide: number, narrow: number): number {
  let width = 0;
  for (const char of words) width += WIDE.test(char) ? wide : narrow;
  return width;
}
