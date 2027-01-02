import { uiText } from '../i18n/locale.ts';

/** When a wait for the deck is said to a screen reader, ms: a quick opening says nothing. */
export const SAY_LOADING_AFTER = 100;
export const SAY_STILL_LOADING_AFTER = 20_000;

/** Says how the opening goes until the returned function is called. */
export function sayWhileOpening(say: (words: string) => void): () => void {
  const waits = [
    setTimeout(() => say(uiText('Loading')), SAY_LOADING_AFTER),
    setTimeout(() => say(uiText('Still loading this presentation.')), SAY_STILL_LOADING_AFTER),
  ];
  return () => waits.forEach(clearTimeout);
}
