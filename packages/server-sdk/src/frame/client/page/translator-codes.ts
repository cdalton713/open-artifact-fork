/** The names a browser's translator has for languages, where pages and viewers write others. */

/** What a translator is asked for. */
export interface LanguagePair {
  sourceLanguage: string;
  targetLanguage: string;
}

/** Places where Chinese is written in traditional characters. */
const TRADITIONAL_CHINESE = new Set(['tw', 'hk', 'mo']);

/** The language of a tag without its script and place: `en` of `en-GB`. */
export const languageOf = (tag: string | null | undefined): string => (tag ?? '').toLowerCase().split('-')[0]!;

function translatorName(tag: string): string {
  const [language, place = ''] = tag.toLowerCase().split('-');
  if (language === 'nb') return 'no';
  return language === 'zh' && TRADITIONAL_CHINESE.has(place) ? 'zh-Hant' : tag;
}

/** A language as it is compared: Norwegian is one, whether a page calls it `nb` or `no`. */
export const comparable = (tag: string | null | undefined): string => translatorName(languageOf(tag));

/** The pairs to ask a translator for, in order: by the names it knows, then as the page and the viewer write them. */
export function pairsToAsk(source: string, target: string): LanguagePair[] {
  const written = { sourceLanguage: source, targetLanguage: target };
  const known = { sourceLanguage: translatorName(source), targetLanguage: translatorName(target) };
  return known.sourceLanguage === source && known.targetLanguage === target ? [written] : [known, written];
}
