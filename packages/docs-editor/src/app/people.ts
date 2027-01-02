/**
 * The names of the people on the doc, by the id its versions and suggestions name them with: what the server knew
 * when the page opened, and the names suggestions arrive with since.
 */
import { create } from 'zustand';

export const usePeopleNames = create<{ names: Record<string, string> }>(() => ({ names: {} }));

/** Adds names; leaves the store as it was when none are new. */
export function learnNames(names: Record<string, string> | undefined): void {
  if (!names) return;
  const known = usePeopleNames.getState().names;
  const fresh = Object.entries(names).filter(([id, name]) => id && name && known[id] !== name);
  if (fresh.length) usePeopleNames.setState({ names: { ...known, ...Object.fromEntries(fresh) } });
}

/** What the server calls an owner whose name it doesn't know. */
const NAMELESS_OWNER = 'You';
const SHOWN_NAME_MAX = 80;

/**
 * Who the agent did something for, by name; `null` when that is not known or is the person looking (whose id can be
 * another one on a doc that was copied here, so the same name counts too).
 */
export function askerName(user: string | undefined, name: string | undefined, me: { id: string; name: string } | null): string | null {
  if (!user || !me || me.id === user) return null;
  const known = name?.replace(/\s+/g, ' ').trim();
  if (!known || known === NAMELESS_OWNER || known === me.name) return null;
  return [...known].slice(0, SHOWN_NAME_MAX).join('');
}

/** The name an id goes by on this doc, when known. */
export const nameOfPerson = (id: string | undefined): string | undefined => (id ? usePeopleNames.getState().names[id] : undefined);
