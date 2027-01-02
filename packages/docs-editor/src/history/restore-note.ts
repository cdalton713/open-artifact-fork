/** What restoring a version does to the tab's open suggestions, as the restore dialog says it. */
import { type DocState, proposalIds } from '@openartifactsai/docs-core';
import type { DocSuggestion } from '@openartifactsai/runtime/doc-api';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { nameOfPerson } from '../app/people.ts';
import { commaList, joinSentences } from '../suggest/summary.ts';

/** Said when the version restored could not be read to tell. */
export const RESTORE_SUGGESTIONS_FALLBACK = uiText(
  'Suggestions made after this version are discarded. Suggestions that were open in this version are open again, even if someone accepted or rejected them since.',
);

const COME_BACK = uiText('Suggestions that were open in this version are open again, even if someone accepted or rejected them since.');

/** The person themselves, as the note names them. */
const YOU = uiText('you');

/** Who laid a suggestion, as the note names them: "you", "Agent", the person; `undefined` when unknown. */
export function suggesterOf(suggestion: DocSuggestion): string | undefined {
  if (suggestion.via === 'agent') return uiText('Agent');
  if (suggestion.mine) return YOU;
  return suggestion.name || nameOfPerson(suggestion.by);
}

/** "A", "A and B", "A, B and 3 others". */
function listed(names: readonly string[]): string {
  return names.length === 1 ? names[0]! : uiFormat`${commaList(names.slice(0, -1))} and ${names[names.length - 1]}`;
}

/** "Restoring will discard 3 open suggestions, by you, Agent and 1 other." */
export function discardSentence(count: number, names: readonly string[], others: number): string {
  const one = count === 1;
  if (!names.length) return one ? uiFormat`Restoring will discard ${count} open suggestion.` : uiFormat`Restoring will discard ${count} open suggestions.`;
  const by = listed(others > 0 ? [...names, others === 1 ? uiFormat`${others} other` : uiFormat`${others} others`] : names);
  return one ? uiFormat`Restoring will discard ${count} open suggestion, by ${by}.` : uiFormat`Restoring will discard ${count} open suggestions, by ${by}.`;
}

function staySentence(count: number, more: boolean): string {
  if (count === 1)
    return more
      ? uiFormat`${count} more will stay open as it stood in this version; anything added to it since is discarded.`
      : uiFormat`${count} open suggestion will stay open as it stood in this version; anything added to it since is discarded.`;
  return more
    ? uiFormat`${count} more will stay open as they stood in this version; anything added to them since is discarded.`
    : uiFormat`${count} open suggestions will stay open as they stood in this version; anything added to them since is discarded.`;
}

/**
 * The note on suggestions: the open ones the version doesn't hold are discarded (with up to two of who laid them), the
 * ones it holds stay as they stood in it, and ones pending in it but decided since come back. `null`: nothing to say.
 */
export function restoreNote(open: readonly DocSuggestion[], version: DocState | null): string | null {
  if (!version) return open.length ? RESTORE_SUGGESTIONS_FALLBACK : null;
  const held = new Set([...proposalIds(version.blocks), ...Object.keys(version.suggestions ?? {})]);
  const discarded = open.filter(suggestion => !held.has(suggestion.id));
  const stay = open.length - discarded.length;
  const openIds = new Set(open.map(suggestion => suggestion.id));
  const comeBack = [...held].some(id => !openIds.has(id));
  const who = discarded.map(suggesterOf);
  const people = [...new Set(who.filter((name): name is string => name !== undefined))];
  const by = [...people.filter(name => name === YOU), ...people.filter(name => name !== YOU)];
  const names = who.includes(undefined) ? [] : by.slice(0, 2);
  const parts = [
    ...(discarded.length ? [discardSentence(discarded.length, names, by.length - names.length)] : []),
    ...(stay > 0 ? [staySentence(stay, discarded.length > 0)] : []),
    ...(comeBack ? [COME_BACK] : []),
  ];
  return parts.length ? parts.reduce(joinSentences) : null;
}
