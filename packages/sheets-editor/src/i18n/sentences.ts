import { sheetLanguageTag } from './messages.ts';

/** Marks of full width, which leave no space to write after them. */
const WIDE_END = /[。！？；：]$/;

/** Puts sentences one after another: a space between two, unless the first ends in a mark that carries its own. */
export const joinSentences = (...sentences: string[]): string =>
  sentences.reduce((before, next) => (before === '' ? next : `${before}${WIDE_END.test(before) ? '' : ' '}${next}`), '');

/** Words ended with the full stop of the language on screen, unless they already trail off. */
export const withFullStop = (words: string): string => (words.endsWith('…') ? words : `${words}${sheetLanguageTag()?.startsWith('zh') ? '。' : '.'}`);
