/**
 * Picking one of the reader's artifacts, by its title or by a pasted link: what the list shows while the host is
 * asked, and what Enter takes. The view is `ArtifactPicker`; the editor says where the answers come from.
 */

import { ARTIFACT_SEARCH_MAX_QUERY, titleHasWords, type ArtifactMatches } from '@openartifactsai/runtime';

/** The most artifacts listed. */
export const ARTIFACT_PICKER_ROWS = 8;

/** One artifact to pick. A pasted link has no type: the host was not asked about it. */
export interface ArtifactChoice {
  href: string;
  title: string;
  type?: string;
}

export interface ArtifactPickerSource {
  /** Finds artifacts by title; absent where the host cannot. */
  search?(query: string, cursor?: string): Promise<ArtifactMatches>;
  /** The address `text` is a link to, if it is one this editor can show. */
  linkIn(text: string): string | undefined;
  /** False for an artifact not to offer (the one being edited). */
  offers?(href: string): boolean;
}

export interface ArtifactPickerState {
  text: string;
  choices: readonly ArtifactChoice[];
  /** The answer for `text` has not come yet: `choices` are what still fits of the last one. */
  searching: boolean;
  /** There was something to look for, and nothing was found. */
  nothing: boolean;
}

export interface ArtifactPickerControl {
  state(): ArtifactPickerState;
  subscribe(changed: () => void): () => void;
  type(text: string): void;
  /** Takes the first choice: the one listed, or once the search under way answers. Typing on, or closing, calls it off. */
  takeFirst(take: (choice: ArtifactChoice) => void): void;
  close(): void;
}

/** The words searched for: as many characters as the host takes, never half of one. */
export const searchWords = (text: string): string => text.trim().slice(0, ARTIFACT_SEARCH_MAX_QUERY).replace(/[\ud800-\udbff]$/, '');

const withoutScheme = (address: string): string => address.replace(/^https?:\/\//i, '');

/** What the host finds for `query`, topped up from its next page when the first leaves rows free. */
async function look(source: ArtifactPickerSource, query: string): Promise<ArtifactChoice[]> {
  const first = await source.search?.(query);
  if (!first) return [];
  const found = [...first.results];
  if (found.length < ARTIFACT_PICKER_ROWS && first.cursor) {
    const more = await source.search!(query, first.cursor).catch(() => null);
    found.push(...(more?.results ?? []));
  }
  const choices = new Map<string, ArtifactChoice>();
  for (const { title, type, href } of found) {
    const address = source.linkIn(href);
    if (address && title.trim() && source.offers?.(address) !== false) choices.set(address, { href: address, title: title.trim(), type });
  }
  return [...choices.values()].slice(0, ARTIFACT_PICKER_ROWS);
}

export function createArtifactPicker(source: ArtifactPickerSource): ArtifactPickerControl {
  const listeners = new Set<() => void>();
  let asked = 0;
  let waiting: ((choice: ArtifactChoice) => void) | null = null;
  let now: ArtifactPickerState = { text: '', choices: [], searching: false, nothing: false };
  const show = (next: ArtifactPickerState): void => {
    now = next;
    listeners.forEach((changed) => changed());
  };

  const type = (text: string): void => {
    const run = ++asked;
    waiting = null;
    const address = source.linkIn(text.trim());
    if (address && source.offers?.(address) !== false) {
      show({ text, choices: [{ href: address, title: withoutScheme(text.trim()) }], searching: false, nothing: false });
      return;
    }
    const words = searchWords(text);
    if (!source.search) {
      show({ text, choices: [], searching: false, nothing: words !== '' });
      return;
    }
    show({ text, choices: now.choices.filter((choice) => choice.type !== undefined && titleHasWords(choice.title, words)), searching: true, nothing: false });
    void look(source, words)
      .catch(() => [])
      .then((choices) => {
        if (run !== asked) return;
        show({ text, choices, searching: false, nothing: choices.length === 0 });
        const take = waiting;
        waiting = null;
        if (choices[0]) take?.(choices[0]);
      });
  };

  type('');
  return {
    state: () => now,
    subscribe(changed) {
      listeners.add(changed);
      return () => void listeners.delete(changed);
    },
    type,
    takeFirst(take) {
      if (now.choices[0]) take(now.choices[0]);
      else if (now.searching) waiting = take;
    },
    close() {
      waiting = null;
    },
  };
}
