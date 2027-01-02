/**
 * A peer's name as it is drawn. Joiners and variation selectors shape emoji and some scripts, and show nothing
 * anywhere else, so a name can hide any number of them.
 */

/** Most joiners and variation selectors a name keeps. */
const MARKS_KEPT = 8;

/** Scripts whose letters join differently before a joiner. */
const JOINING_SCRIPTS = [
  ...['Arabic', 'Syriac', 'Mongolian', 'Nko', 'Phags_Pa', 'Manichaean', 'Psalter_Pahlavi', 'Hanifi_Rohingya', 'Sogdian', 'Adlam', 'Chorasmian'],
  ...['Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala'],
  ...['Myanmar', 'Tibetan', 'Khmer'],
];

const JOINER = /^[\u200c\u200d]$/u;
const UNSEEN_MARK = /^[\u200c\u200d\p{Variation_Selector}]$/u;
const COMBINING = /^\p{M}$/u;
const PICTURE = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}]$/u;
const KEYCAP = /^[0-9#*]$/;
const HAN = /^\p{Script=Han}$/u;
const HAN_VARIANT = /^[\u{e0100}-\u{e01ef}]$/u;
const JOINING_LETTER = new RegExp(`^[${JOINING_SCRIPTS.map((script) => `\\p{Script=${script}}`).join('')}]$`, 'u');

/** How many of the unseen `marks` right after `base` change how it is drawn; `letter` is the letter `base` belongs to. */
function shapingCount(base: string, letter: string, marks: readonly string[]): number {
  const [first = '', second] = marks;
  if (PICTURE.test(base)) return first === '\ufe0f' ? (second === '\u200d' ? 2 : 1) : first === '\u200d' ? 1 : 0;
  if (KEYCAP.test(base)) return first === '\ufe0f' ? 1 : 0;
  if (HAN.test(base) && HAN_VARIANT.test(first)) return 1;
  return JOINING_LETTER.test(letter) && JOINER.test(first) ? 1 : 0;
}

/** `name` with only its first {@link MARKS_KEPT} shaping marks, no other unseen ones, and single spaces. */
export function drawnName(name: string): string {
  const chars = [...name];
  let left = MARKS_KEPT;
  let out = '';
  let letter = '';
  for (let at = 0; at < chars.length; ) {
    const base = chars[at++]!;
    if (UNSEEN_MARK.test(base)) continue;
    if (!COMBINING.test(base)) letter = base;
    out += base;
    const from = at;
    while (at < chars.length && UNSEEN_MARK.test(chars[at]!)) at++;
    if (at === from) continue;
    const kept = shapingCount(base, letter, chars.slice(from, at));
    left -= kept;
    if (left >= 0) out += chars.slice(from, from + kept).join('');
    letter = '';
  }
  return out.replace(/ {2,}/g, ' ').trim();
}
