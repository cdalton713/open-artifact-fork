/**
 * What the sources that search the web share: which endpoints do, the text of a round that searches, and the pages an
 * answer cites.
 *
 * Only a provider's own endpoint searches: a compatible server may ignore the search tool, or bill it in ways nobody
 * told the person about. Gemini is left out: a request cannot say how many searches it may make, and Google wants its
 * answers shown with search suggestions, which a page's result has no place for.
 */

import { DEFAULT_MODEL_BASE_URLS, SAMPLE_SEARCH_UNAVAILABLE, type SampleSource } from '@openartifactsai/protocol';
import { SampleFailure } from '../failure.ts';
import { type KeySourceOptions, trimBase } from './http.ts';

/** Whether a key source can search: it is the provider's own endpoint, and takes tools at all. */
export function searchesWeb(kind: 'openai' | 'anthropic', options: KeySourceOptions): boolean {
  return options.tools !== false && trimBase(options.baseUrl ?? DEFAULT_MODEL_BASE_URLS[kind]) === DEFAULT_MODEL_BASE_URLS[kind];
}

/**
 * The failure of a round that asked to search: a source that refuses the search itself (switched off for the account,
 * a model that has none) is `web_search_unavailable`, never taken for a missing model.
 */
export function searchFailure(failure: SampleFailure): SampleFailure {
  if (failure.status !== 400 || !/web[ _-]?search/i.test(failure.message)) return failure;
  return new SampleFailure('web_search_unavailable', SAMPLE_SEARCH_UNAVAILABLE, { status: failure.status, detail: failure.message });
}

/** The pages cited, each once in the order they come; what is not an `http:` or `https:` address is left out. */
export function citedSources(cited: Iterable<{ url?: unknown; title?: unknown }>): SampleSource[] {
  const sources = new Map<string, SampleSource>();
  for (const { url, title } of cited) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || !URL.canParse(url) || sources.has(url)) continue;
    sources.set(url, { url, title: typeof title === 'string' && title.trim() ? title.trim() : new URL(url).hostname });
  }
  return [...sources.values()];
}

/** The text of a round as it streams: what follows a search starts a paragraph of its own. */
export class SearchText {
  /** Everything written. */
  text = '';
  /** What was written since the last search: the answer itself. */
  answer = '';
  #searched = false;
  readonly #emit: (text: string) => void;

  constructor(emit: (text: string) => void) {
    this.#emit = emit;
  }

  /** The source is at work without writing (a search runs): the round is not idle. */
  alive(): void {
    this.#emit('');
  }

  searched(): void {
    this.#searched = true;
    this.answer = '';
    this.alive();
  }

  push(delta: string): void {
    if (!delta) return;
    const gap = this.#searched && this.text ? '\n\n' : '';
    this.#searched = false;
    this.text += gap + delta;
    this.answer += delta;
    this.#emit(gap + delta);
  }
}
