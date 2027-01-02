/**
 * LAN sharing on the type server: the links, guests and join pages are server-sdk's (`sharing.ts` there, which
 * frame-host's pages use too); here is what each role may do on this server's routes.
 */

import type { Viewer } from '@openartifactsai/runtime/capabilities';
import { ASK_AGENT_ROUTES, isOwnerOnlyRoute, roleMay, type RoleOptions } from '@openartifactsai/runtime/roles';
import { HttpError } from './http.ts';

export * from '@openartifactsai/server-sdk/sharing';

/** The role table lives in `@openartifactsai/runtime/roles` (a cloud host decides with it too); re-exported here. */
export { roleMay, type RoleOptions };

/** Throws `not_writer` (403) when the role may not make this call. */
export function assertRoleMay(viewer: Viewer, route: string, method: string, options: RoleOptions = {}): void {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
  if (roleMay(viewer.role, route, options)) return;
  const what =
    viewer.role === 'editor' && ASK_AGENT_ROUTES.has(route)
      ? 'The owner does not let editors ask their agent.'
      : isOwnerOnlyRoute(route)
        ? 'Only the owner, on the computer that shares it, can do this.'
        : `A ${viewer.role} cannot do this.`;
  throw new HttpError(403, 'not_writer', what);
}
