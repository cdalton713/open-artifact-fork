/** What others changed while the page was cut off, as the page lists it for a few minutes after: held per tab. */
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { create } from 'zustand';
import { quote } from '../suggest/summary.ts';
import type { Change, Changes, OthersWords } from './changes.ts';
import { useConnection } from './connection.ts';
import { cutOff } from './face.ts';

/** A stretch of new words with who wrote it, when that is known. */
export interface WroteHere extends OthersWords {
  by?: string;
}

export interface CaughtUpTab {
  changes: Changes;
  /** The others who wrote, each once. */
  names: readonly string[];
  words: readonly WroteHere[];
  /** How long it shows yet, in seconds in which the person could see it. */
  left: number;
}

interface CaughtUpState {
  tabs: Readonly<Record<string, CaughtUpTab>>;
  /** The list is open. */
  open: boolean;
}

export const useCaughtUp = create<CaughtUpState>(() => ({ tabs: {}, open: false }));

const SHOWN_S = 180;
const MOST_ROWS = 4;
const MOST_WASHED = 50;

let ticking: ReturnType<typeof setInterval> | null = null;

function tick(): void {
  const { tabs, open } = useCaughtUp.getState();
  const { face } = useConnection.getState().link;
  if (open || document.hidden || cutOff(face) || face === 'syncing') return;
  const left = Object.entries(tabs).flatMap(([id, tab]) => (tab.left > 1 ? [[id, { ...tab, left: tab.left - 1 }] as const] : []));
  useCaughtUp.setState({ tabs: Object.fromEntries(left) });
  if (left.length || !ticking) return;
  clearInterval(ticking);
  ticking = null;
}

/** Lists a tab's changes from now on, in place of what it listed. */
export function keepCaughtUp(tab: string, changes: Changes, words: readonly WroteHere[], names: readonly string[]): void {
  useCaughtUp.setState(({ tabs }) => ({ tabs: { ...tabs, [tab]: { changes, names, words: words.slice(0, MOST_WASHED), left: SHOWN_S } } }));
  ticking ??= setInterval(tick, 1000);
}

/** Whose changes they are, when one or two others made them. */
export function changesTitle([a, b, third]: readonly string[]): string {
  if (!a || third) return uiText('New changes');
  return b ? uiFormat`Changes from ${a} and ${b}` : uiFormat`Changes from ${a}`;
}

export interface ChangeRow {
  block?: string;
  words: string;
}

function rowWords({ was, text, checked }: Change): string {
  const now = quote(text);
  if (!now) return uiFormat`Deleted: “${quote(was)}”`;
  if (checked !== undefined) return checked ? uiFormat`Checked: “${now}”` : uiFormat`Unchecked: “${now}”`;
  return quote(was) ? uiFormat`Changed: “${quote(was)}” to “${now}”` : uiFormat`Added: “${now}”`;
}

/** The rows of the list (what is gone first), and the lines under them. */
export function changesList({ removed, added, more, words }: Changes): { rows: ChangeRow[]; below: string[] } {
  // What reads the same once quoted has no row to give.
  const told = [...removed, ...added.filter(({ was, text }) => quote(was) !== quote(text))].filter(({ was, text }) => quote(was) || quote(text));
  const left = more || told.length < removed.length + added.length || told.length > MOST_ROWS;
  return {
    rows: told.slice(0, MOST_ROWS).map(change => ({ ...(change.block ? { block: change.block } : {}), words: rowWords(change) })),
    below: [...(left ? [uiText('And more changes')] : []), ...(words.length ? [uiText('Highlights last a few minutes.')] : [])],
  };
}
