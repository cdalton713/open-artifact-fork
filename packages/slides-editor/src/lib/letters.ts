/** Which way the letters of a script run. */

/** Unicode blocks of the right-to-left scripts (Hebrew through Arabic Extended, their presentation forms, and the old scripts). */
const RTL_BLOCKS: readonly (readonly [number, number])[] = [
  [0x0590, 0x08ff],
  [0xfb1d, 0xfdff],
  [0xfe70, 0xfefc],
  [0x10800, 0x10fff],
  [0x1e800, 0x1e95f],
];

export const isLetter = (char: string): boolean => /\p{L}/u.test(char);

export const isRtlLetter = (char: string): boolean => {
  const code = char.codePointAt(0)!;
  return isLetter(char) && RTL_BLOCKS.some(([from, to]) => code >= from && code <= to);
};

/** Whether the first letter of `text` is of a right-to-left script. */
export function startsRtl(text: string): boolean {
  const first = /\p{L}/u.exec(text);
  return first !== null && isRtlLetter(first[0]);
}
