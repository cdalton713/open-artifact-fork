/**
 * A filter sentence as a person types it into one of the page's filter fields: read as typed, and where that finds no
 * filter, read in the English its Chinese says. A sentence neither reads keeps the reading of their own words, which
 * are what the agent is then asked.
 */
import type { ColumnId } from '@openartifactsai/sheets-core';
import type { TableHolds, WordsReadAsFilter } from '../state/initial-state.ts';
import { chineseFilterWords } from './chinese-filter-words.ts';
import { readWordsAsFilter, type FilterWordsSituation } from './read-filter.ts';

/** In one column's own field, words that are part of one of its values are a search for that value. */
function isPartOfValue(typed: string, holds: TableHolds, only: ColumnId): boolean {
  const column = holds.columns.find(({ c }) => c === only);
  if (column === undefined) return false;
  const searched = typed.trim().toLowerCase();
  const texts = column.values.flatMap(({ value }) => (value?.kind === 'text' ? [value.value] : []));
  return [...texts, ...(column.optionsOfDropdown ?? [])].some((text) => text.toLowerCase().includes(searched));
}

export function readTypedFilter(typed: string, holds: TableHolds, viewerId: string | null, situation: FilterWordsSituation = {}): WordsReadAsFilter {
  const read = readWordsAsFilter(typed, holds, viewerId, situation);
  if (read.kind === 'read' || (situation.only !== undefined && isPartOfValue(typed, holds, situation.only))) return read;
  const english = chineseFilterWords(typed, holds, situation.only);
  if (english === null) return read;
  const readEnglish = readWordsAsFilter(english, holds, viewerId, situation);
  return readEnglish.kind === 'read' ? readEnglish : read;
}
