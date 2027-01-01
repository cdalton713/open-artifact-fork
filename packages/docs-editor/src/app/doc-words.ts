/**
 * The doc's length in words beyond the tab shown. The page counts the tab it shows as it is typed
 * (topbar/word-count.ts), and the tabs it has opened from what it holds of them; the server counts the rest the same
 * way (docs-core's `tabWords`), asked once and again after a write to one of them.
 */
import { type TextLength, tabLength } from '@openartifactsai/docs-core';
import type { DocFile } from '@openartifactsai/runtime/doc-api';
import { pageChips } from '../editor/node-views.ts';
import { CallDenied, docClient, maybeDocClient, onTabWritten } from './doc-client.ts';

const counted = new Map<string, { rev: number } & TextLength>();
let asking: Promise<void> | null = null;

const isCount = (value: unknown): value is { id: string; rev: number; words: number; punctuation?: unknown } => {
  const count = value as { id?: unknown; rev?: unknown; words?: unknown } | null;
  return !!count && typeof count.id === 'string' && Number.isSafeInteger(count.rev) && Number.isSafeInteger(count.words) && (count.words as number) >= 0;
};
const marks = (value: unknown): number => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0);

/** Asks the server for every tab's count. Two askers at once share one answer; a refusal leaves what was known. */
export function countTabs(): Promise<void> {
  asking ??= (async () => {
    try {
      const answer = await docClient().call({ member: { verb: 'read', object: 'project', payload: { kind: 'count' } } });
      const tabs = answer.tabs as unknown;
      if (!Array.isArray(tabs)) return;
      counted.clear();
      for (const count of tabs) if (isCount(count)) counted.set(count.id, { rev: count.rev, words: count.words, punctuation: marks(count.punctuation) });
    } catch (error) {
      if (!(error instanceof CallDenied)) throw error;
    } finally {
      asking = null;
    }
  })();
  return asking;
}

/** A write the page heard of: that tab's count is of an older rev now. */
export function tabWritten(tab: string, rev: number): void {
  const known = counted.get(tab);
  if (known && known.rev < rev) counted.delete(tab);
}
onTabWritten(tabWritten);

/** A tab this page has opened, counted from what the page holds of it, its unsaved words included; null for the others. */
function heldLength(tab: string): TextLength | null {
  const held = maybeDocClient()?.openTabOf(tab);
  return held ? tabLength(held.sync.shadow, pageChips) : null;
}

/** The length of every tab but `open`, or null while one of them is not counted, or was written to since. */
export function otherTabsLength(files: readonly DocFile[], open: string | null, held: (tab: string) => TextLength | null = heldLength): TextLength | null {
  const length: TextLength = { words: 0, punctuation: 0 };
  for (const file of files) {
    if (file.id === open) continue;
    const count = held(file.id) ?? counted.get(file.id);
    if (!count) return null;
    length.words += count.words;
    length.punctuation += count.punctuation;
  }
  return length;
}

/** Its words alone. */
export function otherTabsWords(files: readonly DocFile[], open: string | null, held?: (tab: string) => number | null): number | null {
  return otherTabsLength(files, open, held && (tab => { const words = held(tab); return words === null ? null : { words, punctuation: 0 }; }))?.words ?? null;
}

/** The same, asking the server when it must; null when the server did not say. */
export async function otherTabsWordsNow(files: () => readonly DocFile[], open: string | null): Promise<number | null> {
  const known = otherTabsWords(files(), open);
  if (known !== null) return known;
  await countTabs();
  return otherTabsWords(files(), open);
}

/** For tests: forgets every count. */
export function forgetTabWords(): void {
  counted.clear();
  asking = null;
}
