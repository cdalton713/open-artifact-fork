/**
 * The language a PDF declares for its text: what the document's pages say of
 * themselves, checked against what the text reads as, and otherwise inferred.
 */

export const UNKNOWN_LANGUAGE = 'und';

const SAMPLE_CHARACTERS = 200_000;
const FEWEST_LETTERS = 10;

/** Common words that tell the Latin-script languages apart. */
const STOP_WORDS: Record<string, ReadonlySet<string>> = Object.fromEntries(
  Object.entries({
    en: 'the and of to in is are was were for with that this these from have has not you your our we they will can be on it as at by or an',
    es: 'el los las del que y en es son por para con una uno como más pero sus este esta estos se al lo su está muy también nuestro porque',
    fr: 'le les des du et est sont une un que qui dans pour pas sur avec au aux ce cette ces il elle nous vous ils leur plus mais être très',
    pt: 'o os as do da dos das que e em é são uma um para com não por mais mas como seu sua ao pela pelo você nós também está muito',
    de: 'der die das und ist sind nicht ein eine einen mit von zu den dem des im auf für sich auch als bei wir sie werden wird oder aber',
    it: 'il lo gli che di e è sono una uno un per con non del della dei delle nel nella alla come più ma anche questo questa loro essere',
    nl: 'de het een en van is zijn niet dat die dit op te voor met aan ook bij als er maar om naar uit worden wordt wij hun meer',
  }).map(([language, words]) => [language, new Set(words.split(' '))]),
);

/** Languages with many of those common words, though none of the seven: finding them says little. */
const NEAR_LISTED = new Set('af an ast ca cy da eo fy gl lb nb nds nn no oc ro'.split(' '));

/** Scripts, and the languages written in each. */
const SCRIPTS: readonly (readonly [RegExp, string, string])[] = [
  [/[\p{Script=Latin}]/u, 'Latn', ''],
  [/\p{Script=Cyrillic}/u, 'Cyrl', 'ru uk be bg mk sr kk ky mn tg'],
  [/\p{Script=Arabic}/u, 'Arab', 'ar fa ur ps ug sd ckb'],
  [/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, 'Hans Hant Jpan', 'zh ja yue'],
  [/\p{Script=Hangul}/u, 'Hang Kore', 'ko'],
  [/\p{Script=Devanagari}/u, 'Deva', 'hi mr ne sa'],
  [/\p{Script=Bengali}/u, 'Beng', 'bn as'],
  [/\p{Script=Gurmukhi}/u, 'Guru', 'pa'],
  [/\p{Script=Gujarati}/u, 'Gujr', 'gu'],
  [/\p{Script=Tamil}/u, 'Taml', 'ta'],
  [/\p{Script=Telugu}/u, 'Telu', 'te'],
  [/\p{Script=Kannada}/u, 'Knda', 'kn'],
  [/\p{Script=Malayalam}/u, 'Mlym', 'ml'],
  [/\p{Script=Sinhala}/u, 'Sinh', 'si'],
  [/\p{Script=Thai}/u, 'Thai', 'th'],
  [/\p{Script=Lao}/u, 'Laoo', 'lo'],
  [/\p{Script=Khmer}/u, 'Khmr', 'km'],
  [/\p{Script=Myanmar}/u, 'Mymr', 'my'],
  [/\p{Script=Georgian}/u, 'Geor', 'ka'],
  [/\p{Script=Armenian}/u, 'Armn', 'hy'],
  [/\p{Script=Ethiopic}/u, 'Ethi', 'am ti'],
  [/\p{Script=Hebrew}/u, 'Hebr', 'he iw yi'],
  [/\p{Script=Greek}/u, 'Grek', 'el'],
];

const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;
const wordsOf = (text: string): string[] => text.toLowerCase().match(/\p{L}+/gu) ?? [];
const primary = (tag: string): string => tag.split('-')[0]!.toLowerCase();
const isDeclared = (tag: string): boolean => /^[a-z]{2,3}(-[a-z0-9]{1,8}){0,3}$/i.test(tag) && primary(tag) !== UNKNOWN_LANGUAGE;

interface Tally {
  language: string;
  hits: number;
  distinct: number;
}

function tally(words: readonly string[]): Tally[] {
  return Object.entries(STOP_WORDS)
    .map(([language, list]) => {
      const found = words.filter((word) => list.has(word));
      return { language, hits: found.length, distinct: new Set(found).size };
    })
    .sort((a, b) => b.hits - a.hits);
}

/** The Latin-script language the stop words point to: `dense` when one word in twelve is one, `sure` when that stands without a declaration. */
function fromStopWords(text: string): { language: string; dense: boolean; sure: boolean } | null {
  const words = wordsOf(text);
  const [first, second] = tally(words);
  if (!first || first.hits < 5 || first.hits < 2 * (second?.hits ?? 0)) return null;
  // Portuguese and Italian share too many words with their neighbours for a few hits to settle it.
  const shared = first.language === 'pt' || first.language === 'it';
  const dense = first.hits * 12 >= words.length;
  const sure = !shared || (first.distinct >= 6 && dense) || (first.distinct >= 4 && first.hits * 5 >= words.length);
  return { language: first.language, dense, sure };
}

/** What the text alone says it is, or null when that is not clear. */
function fromText(text: string): string | null {
  const letters = count(text, /\p{L}/gu);
  if (letters < FEWEST_LETTERS) return null;
  const kana = count(text, /(?=\p{L})[\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}]/gu);
  const han = count(text, /\p{Script=Han}/gu);
  const hangul = count(text, /(?=\p{L})\p{Script=Hangul}/gu);
  // An ideograph, kana or syllable stands for about a word: it weighs three letters.
  const weight = letters + 2 * (kana + han + hangul);
  if (6 * (kana + han) > weight) {
    if (kana >= 2 && 12 * kana >= kana + han) return 'ja';
    return 12 * kana < kana + han && !hangul ? 'zh' : null;
  }
  if (6 * hangul > weight) return 'ko';
  for (const [language, pattern] of [
    ['he', /(?=\p{L})\p{Script=Hebrew}/gu],
    ['th', /(?=\p{L})\p{Script=Thai}/gu],
    ['el', /(?=\p{L})\p{Script=Greek}/gu],
  ] as const) {
    if (2 * count(text, pattern) > weight) return language;
  }
  if (2 * count(text, /[\p{Script=Latin}]/gu) <= weight) return null;
  const guess = fromStopWords(text);
  return guess?.sure ? guess.language : null;
}

/** Whether Latin text reads as something other than `language`. */
function latinDisagrees(text: string, language: string): boolean {
  const guess = fromStopWords(text);
  if (guess?.language === language) return false;
  if (guess) {
    // Another language's common words, without the accented letters that would explain them.
    const lower = text.match(/(?<![\p{L}])\p{Ll}[\p{L}]*/gu) ?? [];
    const special = lower.filter((word) => /[\u0100-\u0131\u0134-\u0151\u0154-\u024f\u1e00-\u1eff]/.test(word));
    if (special.length * 8 <= lower.length) return true;
  }
  if (language === 'en' && count(text, /[a-z]/gi) * 40 < count(text, /[\p{Script=Latin}]/gu) * 39) return true;
  if (!STOP_WORDS[language]) return false;
  const words = wordsOf(text);
  const counts = tally(words);
  const own = counts.find((entry) => entry.language === language)!.hits;
  return counts[0]!.hits > own || (words.length >= 30 && own * 16 < words.length);
}

/**
 * The language of a text: what it reads as, else `hint` where the script it is
 * mostly written in is one that language uses.
 */
export function inferTextLanguage(text: string, hint?: string): string {
  const sample = text.slice(0, SAMPLE_CHARACTERS);
  const read = fromText(sample);
  if (read) return read;
  if (!hint || !/^[a-z]{2,3}(-[a-z0-9]{1,8})*$/i.test(hint)) return UNKNOWN_LANGUAGE;
  const [language = '', ...rest] = hint.toLowerCase().split('-');
  const script = rest.find((part) => /^[a-z]{4}$/.test(part));
  const tag = script ? `${language}-${script[0]!.toUpperCase()}${script.slice(1)}` : language;
  const letters = sample.match(/\p{L}/gu) ?? [];
  if (letters.length < FEWEST_LETTERS) return tag;
  for (const [pattern, codes, languages] of SCRIPTS) {
    if (letters.filter((letter) => pattern.test(letter)).length * 2 <= letters.length) continue;
    const used = script ? codes.toLowerCase().split(' ').includes(script) : codes === 'Latn' ? !SCRIPTS.some((other) => other[2].split(' ').includes(language)) : languages.split(' ').includes(language);
    if (!used || (codes === 'Latn' && latinDisagrees(sample, language))) return UNKNOWN_LANGUAGE;
    return tag;
  }
  return UNKNOWN_LANGUAGE;
}

/** A declared language, kept unless the text says otherwise. */
function checkDeclared(text: string, declared: string): string {
  const read = inferTextLanguage(text, declared);
  const language = primary(declared);
  if (primary(read) === language) return declared;
  // `en` is what a page says when nobody chose, so the text is believed over it.
  if (language === 'en') return read === UNKNOWN_LANGUAGE && fromStopWords(text.slice(0, SAMPLE_CHARACTERS)) ? inferTextLanguage(text) : read;
  return primary(inferTextLanguage(text.replace(/[^\p{L}]+/gu, ''), declared)) === language ? declared : read;
}

/** Whether a text is plainly in another language than the one it is marked as. */
export function contradictsLanguage(text: string, declared: string): boolean {
  const language = primary(declared);
  if (STOP_WORDS[language]) return primary(inferTextLanguage(text, declared)) !== language;
  // "on" is a common word far beyond English.
  const rest = text.slice(0, SAMPLE_CHARACTERS).replace(/\bon\b/gi, ' ');
  const read = fromText(rest);
  return read !== null && (read === 'en' || !NEAR_LISTED.has(language)) && fromStopWords(rest)?.dense === true;
}

export interface PdfLanguageSources {
  /** The `lang` of each page's root, where it has one. */
  declared: readonly (string | null | undefined)[];
  text: string;
  /** The language of the interface, used when nothing else settles it. */
  uiLanguage?: string;
}

export function pdfLanguage({ declared, text, uiLanguage }: PdfLanguageSources): string {
  const tags = declared.map((tag) => tag?.trim() ?? '').filter(isDeclared);
  const [first] = tags;
  if (!first) return inferTextLanguage(text, uiLanguage);
  if (tags.some((tag) => primary(tag) !== primary(first))) return inferTextLanguage(text);
  return checkDeclared(text, first);
}
