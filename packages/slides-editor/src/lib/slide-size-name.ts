import type { DeckSize } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';

/** A slide size as a sentence names it: a paper size by its name, any other by its ratio. */
export function slideSizeName(size: DeckSize): string {
  switch (size) {
    case '297:210':
      return uiText('A4 landscape');
    case '210:297':
      return uiText('A4 portrait');
    case '11:8.5':
      return uiText('Letter landscape');
    case '8.5:11':
      return uiText('Letter portrait');
    default:
      return size;
  }
}
