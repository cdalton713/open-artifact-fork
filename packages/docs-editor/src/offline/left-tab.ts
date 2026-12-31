/**
 * What becomes of what a person wrote in a tab that was deleted: whether the tab comes back for it, else the tab of its
 * own it goes in (its name, what it holds), and what the page says. Pure.
 */
import type { Block, Marks } from '@openartifactsai/docs-core';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { dateLocale } from '../i18n/dates.ts';
import type { LeftBehind } from '../sync/left-behind.ts';

const line = (text: string, marks: Marks): Block => ({ id: '', type: 'paragraph', inline: [...text].map(ch => ({ id: '', ch, marks })) });

/** The blocks of the new tab: what was written, then what was deleted, struck through. None when nothing was written. */
export function leftTabBlocks({ blocks, struck }: LeftBehind): Block[] {
  if (!blocks.length || !struck.length) return blocks;
  return [...blocks, line(uiText('Deleted offline, but kept in the original tab'), { bold: true }), ...struck.map(text => line(text, { strike: true }))];
}

/** `writer`: who kept the edits, whose last characters tell apart the tabs two pages make of the same minute. */
export function leftTabName(at: number, writer: string, taken: readonly string[]): string {
  const when = new Date(at).toLocaleString(dateLocale(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const name = `${uiFormat`From a deleted tab (offline edits, ${when})`} ${writer.slice(-5)}`;
  let count = 1;
  const numbered = () => (count > 1 ? `${name} ${count}` : name);
  while (taken.includes(numbered())) count++;
  return numbered();
}

/** How many characters a note has for a tab's name, alone and beside a person's, whatever the length of that. */
const TAB_FITS = 30;
const BOTH_FIT = 34;
const AT_LEAST = 12;

/** A tab's name cut short, to stand in a note beside `person`'s. */
function short(tab: string, person?: string): string {
  const chars = [...tab];
  const most = person ? Math.max(AT_LEAST, BOTH_FIT - person.length) : TAB_FITS;
  return chars.length > most ? `${chars.slice(0, most - 1).join('')}…` : tab;
}

/** `tab`: its name, when it can come back; `by`: who deleted it, when that isn't the viewer. */
export function leftTabWords(tab: string | null, by?: string): string {
  if (!tab) return uiText('The tab you were editing in this doc was deleted. What you added there is saved in a new tab.');
  return by
    ? uiFormat`What you added is saved in a new tab. ${by} deleted “${short(tab, by)}”. You can restore it with your edits.`
    : uiFormat`What you added is saved in a new tab. “${short(tab)}” was deleted. You can restore it with your edits.`;
}

/** What a person typed offline in a tab someone deleted, as far as it decides whether the tab comes back for it. */
export interface LeftInTab {
  /** All they typed. */
  typed: string;
  /** The person, and who deleted the tab. An agent's delete is that of the person it works for. */
  me: string | undefined;
  by: string | undefined;
  /** They wrote in the tab from another page meanwhile: they knew it. */
  wroteElsewhere: boolean;
  /** They are looking at the page. */
  inView: boolean;
}

/** Fewer characters than this are not worth a tab someone chose to delete. */
const ENOUGH_TYPED = 30;

export const comesBack = ({ typed, me, by, wroteElsewhere, inView }: LeftInTab): boolean =>
  inView && !wroteElsewhere && !!me && !!by && me !== by && typed.replaceAll('\n', '').length >= ENOUGH_TYPED;

/** The tab came back for the person's edits; `by`: who had deleted it. */
export const broughtBackWords = (tab: string, by?: string): string =>
  by
    ? uiFormat`Your edits are saved online. ${by} deleted “${short(tab, by)}”, but it was restored to keep them.`
    : uiFormat`Your edits are saved online. “${short(tab)}” was deleted, but it was restored to keep them.`;

/** The same for whoever had deleted it; `by`: whose edits it came back for. */
export const returnedWords = (tab: string, by?: string): string =>
  by
    ? uiFormat`The “${short(tab, by)}” tab you deleted was restored because ${by} edited it offline.`
    : uiFormat`The “${short(tab)}” tab you deleted was restored because it had offline edits.`;

export const TAB_NOT_RESTORED = uiText('Couldn’t restore this tab. Try again.');
export const backWithEdits = (tab: string): string => uiFormat`“${tab}” is restored for everyone, with your edits.`;
