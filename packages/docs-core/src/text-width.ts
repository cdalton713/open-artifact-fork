/** Characters set as wide as the font size: Chinese, Japanese, Korean, full-width forms and emoji. */
const WIDE = /[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\ufe30-\uffef]|[^\0-\uffff]/u;

/** About how wide words are, a wide character counting `wide` and any other `narrow`. */
export function textWidth(words: string, wide: number, narrow: number): number {
  let width = 0;
  for (const char of words) width += WIDE.test(char) ? wide : narrow;
  return width;
}

/** Letters of about the same width in the usual sans-serif fonts, and that width in ems. Others are as wide as a digit. */
const WIDTHS: [RegExp, number][] = [
  [/[ijl'\u2019|]/, 0.22],
  [/[ftI.,:;!/ ]/, 0.28],
  [/[r()[\]{}"\u201c\u201d*-]/, 0.34],
  [/[ckvxyzsJ]/, 0.5],
  [/[wCDHNRU]/, 0.73],
  [/[GOQ]/, 0.78],
  [/[mM]/, 0.84],
  [/[W%@\u2014\u2026]/, 0.95],
  [/[\p{Lu}&]/u, 0.67],
];

/** About how wide a line of sans-serif is, in ems: letter by letter, where `textWidth` gives one width to every letter. */
export function sansWidth(words: string): number {
  let width = 0;
  for (const char of words) width += WIDE.test(char) ? 1 : (WIDTHS.find(([letters]) => letters.test(char))?.[1] ?? 0.56);
  return width;
}
