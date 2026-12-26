/**
 * What somebody else's code may do on this computer (`ArtifactRecord.restricted`): of which types it runs, and the limits of
 * a copy of an artifact someone else owns. Those of a template's artifacts are the template's own (`templateRestriction`).
 */

import type { ArtifactRecord } from '@openartifactsai/protocol';

/** The bases whose files hold scripts that run when the artifact is open: a page's own, artboards', previews'. */
export const SCRIPTED_BASES: readonly string[] = Object.freeze(['page', 'design', 'design-system']);

/**
 * What a page someone else wrote may use on this computer: what works in any copy and asks the person for nothing. A
 * model (`sample`), connectors (`mcp`), devices and other sites (`network`) are left out.
 */
export const COPIED_PAGE_CAPABILITIES: readonly string[] = Object.freeze(['db', 'artifact', 'assets', 'downloads', 'comments', 'user', 'room', 'permissions', 'embed']);

/**
 * The restriction of this computer's copy of an artifact someone else owns, on one of {@link SCRIPTED_BASES}: its owner
 * and its editors go on writing the scripts that run in it, so a page reaches no other site (as on a site that was not set
 * up otherwise) and gets nothing the person would have allowed once for all that comes later. `null` for another type.
 */
export function sharedRestriction(type: string): NonNullable<ArtifactRecord['restricted']> | null {
  if (!SCRIPTED_BASES.includes(type)) return null;
  return { by: 'person', network: [], capabilities: type === 'page' ? [...COPIED_PAGE_CAPABILITIES] : [] };
}
