/** Finding an artifact by its title, for the artifact picker of an editor's page on the site. */

import { findArtifacts, type ArtifactMatches } from '@openartifactsai/protocol';
import { loadPrincipal, type PrincipalRef } from '../authz/access.ts';
import { artifactsWithRoles } from './library.ts';

/**
 * What the person (or the person whose agent) `ref` names can open now, by title and without artifact `id`, from the
 * list their library shows. Null for a guest or an anonymous visitor, who has none.
 */
export async function findArtifactsFor(ctx: Parameters<typeof artifactsWithRoles>[0], ref: PrincipalRef, id: string, query: string, cursor?: string): Promise<ArtifactMatches | null> {
  const principal = await loadPrincipal(ctx.catalog, ctx.config, ref, { groupsOf: (user) => ctx.catalog.userGroups(user) });
  const person = principal?.kind === 'agent' ? principal.user : principal;
  if (person?.kind !== 'user') return null;
  const listed = await artifactsWithRoles(ctx, ref, { id: person.id, email: person.email ?? null, emailVerified: person.emailVerified === true, ...(person.groups ? { groups: person.groups } : {}) });
  return findArtifacts(listed.map(({ row }) => row), query, { except: id, cursor });
}
