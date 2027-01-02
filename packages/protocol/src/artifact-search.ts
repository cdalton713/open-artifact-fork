/**
 * Finding an artifact by its title, for an editor's artifact picker. Who may see what is settled before the list gets
 * here: the daemon passes the records on this computer, a site only what the asking person can open.
 */

import { artifactUrl } from './refs.ts';

/** The most characters of a title one search asks for. */
export const ARTIFACT_SEARCH_MAX_QUERY = 100;
/** How many matches one answer holds. */
export const ARTIFACT_SEARCH_PAGE = 10;

export interface ArtifactMatch {
  id: string;
  /** Its address (`open-artifacts://artifact/<id>`). */
  href: string;
  title: string;
  /** Its type's id (`slides`, `docs` and so on). */
  type: string;
}

/** One answer; `cursor` is there when more match, and asks for them. */
export interface ArtifactMatches {
  results: ArtifactMatch[];
  cursor?: string;
}

/**
 * Whether an artifact of this type may ask, or have pictures of what it links to. Only a type whose editor does, and
 * that runs nothing an artifact's author wrote at the editor's own address (a design's boards do): that code could
 * ask as well.
 */
export const mayFindArtifacts = (type: string): boolean => type === 'slides';

/** Whether `title` has every word of `query`, whatever the case; an empty query is in every title. */
export function titleHasWords(title: string, query: string): boolean {
  const lower = title.toLocaleLowerCase();
  return query.toLocaleLowerCase().split(/\s+/).every((word) => lower.includes(word));
}

/** The artifacts whose title has the words of `query`, in the order given. */
export function findArtifacts(
  artifacts: Iterable<{ id: string; title: string; type: string }>,
  query: string,
  options: { except?: string; cursor?: string } = {},
): ArtifactMatches {
  const words = query.slice(0, ARTIFACT_SEARCH_MAX_QUERY);
  const from = /^\d{1,7}$/.test(options.cursor ?? '') ? Number(options.cursor) : 0;
  const results: ArtifactMatch[] = [];
  let seen = 0;
  for (const { id, title, type } of artifacts) {
    const shown = title.trim();
    if (!shown || id === options.except || !titleHasWords(shown, words) || seen++ < from) continue;
    if (results.length === ARTIFACT_SEARCH_PAGE) return { results, cursor: String(from + ARTIFACT_SEARCH_PAGE) };
    results.push({ id, href: artifactUrl(id), title: shown, type });
  }
  return { results };
}
