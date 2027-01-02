/**
 * What a person last had open in an artifact (a tab of a doc, a page of a canvas or board), kept in their browser so
 * that opening it again starts there. Nothing is written to the artifact. Callers let a link that names a place win.
 * An editor shown inside another page's card neither reads it nor keeps it.
 */
import { storedJson } from './stash.ts';

/** This editor is inside a card on another page, not on the artifact's own page. */
export function editorInCard(): boolean {
  if (typeof window === 'undefined' || window.parent === window) return false;
  return window.parent !== window.top || new URLSearchParams(location.search).get('open_artifacts_card') === 'edit';
}

/** One artifact's memory of one kind of place. */
export interface LastSeen {
  read(): string | null;
  keep(place: string): void;
}

/**
 * The memory of one `kind` of place (`tab`, `page`). `scope` names the artifact (its id from the Shell, or whatever
 * else stays the same from visit to visit); without one there is no memory.
 */
export function lastSeen(kind: string, scope: string | null | undefined, storage: () => Storage | undefined = () => globalThis.localStorage): LastSeen {
  const store = scope
    ? storedJson<string>(`open-artifacts:last-${kind}:${scope}`, value => typeof value === 'string' && value ? value : null, storage)
    : null;
  return {
    read: () => (editorInCard() ? null : store?.read() ?? null),
    keep: place => {
      if (!editorInCard()) store?.write(place);
    },
  };
}
