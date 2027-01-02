const SELECTOR = /\p{Variation_Selector}/u;
const MARK = /\p{M}/u;
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}]/u;
const JOINING_SCRIPTS = [
  'Arabic', 'Syriac', 'Nko', 'Mongolian', 'Phags_Pa', 'Adlam', 'Manichaean', 'Psalter_Pahlavi',
  'Hanifi_Rohingya', 'Chorasmian', 'Sogdian', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati',
  'Oriya', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Myanmar', 'Tibetan', 'Khmer',
];
const JOINING_LETTER = new RegExp(JOINING_SCRIPTS.map((script) => `\\p{Script=${script}}`).join('|'), 'u');

function allowedTail(base: string, next: string, after: string | undefined, joining: boolean): number {
  if (next === '\u200d' && (joining || EMOJI.test(base))) return 1;
  if (next === '\u200c' && joining) return 1;
  if (next === '\ufe0f') {
    if (EMOJI.test(base)) return after === '\u200d' ? 2 : 1;
    if (/[#*0-9]/.test(base)) return 1;
  }
  return /[\u{e0100}-\u{e01ef}]/u.test(next) && /\p{Script=Han}/u.test(base) && !MARK.test(base) ? 1 : 0;
}

/** Preserve shaping and emoji in a short shared label. A paired selector and joiner must fit as a unit. */
export function visibleJoiners(text: string): string {
  const symbols = Array.from(text);
  let visible = '';
  let joining = false;
  let remaining = 8;
  for (let i = 0; i < symbols.length; i++) {
    const c = symbols[i]!;
    if (c === '\u200c' || c === '\u200d' || SELECTOR.test(c)) {
      const size = allowedTail(symbols[i - 1] ?? '', c, symbols[i + 1], joining);
      if (size) {
        remaining -= size;
        if (remaining >= 0) visible += symbols.slice(i, i + size).join('');
        i += size - 1;
      }
      joining = false;
    } else {
      if (!MARK.test(c)) joining = JOINING_LETTER.test(c);
      visible += c;
    }
  }
  return visible.replace(/ +/g, ' ').trim();
}

const FORBIDDEN = /[<>"`\\\p{Co}\p{Cs}\p{Noncharacter_Code_Point}\u034f\u115f\u1160\u17b4\u17b5\u2065\u2800\u3164\uffa0\ufff0-\ufff8\ufffc\ufffd\u{16fe4}\u{1d159}]/u;
function unsafe(c: string): boolean {
  return FORBIDDEN.test(c) || (/\p{Cf}/u.test(c) && c !== '\u200c' && c !== '\u200d');
}

/** Keep free text out of identifier fields, and don't let invisible formatting conceal it in labels. */
export function contextLabel(text: string, limit = 60): string {
  const clean = text.normalize('NFC')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .replace(/\p{Extended_Pictographic}(?=[\u{e0020}-\u{e007f}])/gu, ' ')
    .replace(/[\u{e0000}-\u{e00ff}\u{e01f0}-\u{e0fff}]/gu, '');
  const output: string[] = [];
  for (const c of clean) {
    if (unsafe(c)) continue;
    const mapped = Array.from(c.normalize('NFKD'));
    const value = mapped.length === 1 && unsafe(mapped[0]!) ? ' ' : c;
    if (value === ' ' && (!output.length || output.at(-1) === ' ')) continue;
    output.push(value);
    if (output.length > limit && value !== ' ') break;
  }
  if (output.at(-1) === ' ') output.pop();
  const short = output.length > limit ? output.slice(0, limit - 1).join('').trimEnd() + '\u2026' : output.join('');
  return visibleJoiners(short);
}

/** A highlighted passage should still be identifiable by how it ends. */
export function excerptLabel(text: string, limit: number): string {
  const symbols = Array.from(contextLabel(text.replace(/[\u200c\u200d\p{Variation_Selector}]/gu, ''), Infinity));
  if (symbols.length <= limit) return symbols.join('');
  const keep = Math.floor((limit - 3) / 2);
  return symbols.slice(0, keep).join('').trimEnd() + ' \u2026 ' + symbols.slice(-keep).join('').trimStart();
}
