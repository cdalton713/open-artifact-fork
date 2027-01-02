/**
 * A page's `embed` on a site: which artifact a link the page names is, and whether the viewer who asks may see it.
 * Both sites' frame engines (Node's `node/frames.ts`, Cloudflare's `room-host.ts`) answer `embed.resolve` with it.
 *
 * A link names an artifact here by its `open-artifacts://artifact/<id>` address (what the frame core makes of a bare
 * id) or by its Shell on this site (`<app origin>/a/<id>`); a query and a trailing slash are left aside, and the core
 * has already taken off the place after `#`. Any other address (another site, this computer, a folder) names nothing:
 * a site knows only its own catalog.
 *
 * The answer is the viewer's own: an artifact they cannot open now (no access, in the trash, not there) names nothing,
 * so a page learns no more of the site than its viewer could by opening the address. The embedded artifact then opens
 * in the viewer's own Shell of it, which checks the same access again.
 *
 * Pure (no Node), so the Cloudflare host uses it as the Node host does.
 */

import { ARTIFACT_ID } from '@openartifactsai/protocol';
import type { CurrentAccess, PrincipalRef } from './authz/access.ts';

/** What `embed.resolve` answers about the artifact a link names. */
export interface PageEmbedTarget {
  id: string;
  type: string;
  title: string;
}

/** The id that a path segment holds when it is an artifact id, or null. */
function idOfSegment(segment: string | undefined): string | null {
  if (segment === undefined) return null;
  try {
    const id = decodeURIComponent(segment);
    return ARTIFACT_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * The artifact id a page's embed link names on the site whose app origin is `appOrigin`: `open-artifacts://artifact/<id>`
 * or `<appOrigin>/a/<id>` (a query and a trailing slash allowed), else null.
 */
export function embedLinkArtifactId(link: string, appOrigin: string): string | null {
  const text = link.trim();
  const named = /^open-artifacts:\/\/artifact\/([^/?#]+)\/?(?:\?[^#]*)?$/.exec(text);
  if (named) return idOfSegment(named[1]);
  let url: URL;
  let site: string;
  try {
    url = new URL(text);
    site = new URL(appOrigin).origin;
  } catch {
    return null;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.origin !== site) return null;
  return idOfSegment(/^\/a\/([^/]+)\/?$/.exec(url.pathname)?.[1]);
}

/**
 * The artifact a page's embed link names, as the viewer `ref` may open it now, or null: the link names none here, the
 * viewer has no access to it, or it is in the trash. `roleOf` is the site's live access lookup (its `AccessCache`). Any
 * type may be shown: the viewer's Shell of it is what opens over the page.
 */
export async function pageEmbedTarget(
  link: string,
  ref: PrincipalRef | null | undefined,
  appOrigin: string,
  roleOf: (id: string, ref: PrincipalRef) => Promise<CurrentAccess | null>,
): Promise<PageEmbedTarget | null> {
  if (!ref) return null;
  const id = embedLinkArtifactId(link, appOrigin);
  if (!id) return null;
  const access = await roleOf(id, ref);
  if (!access || access.artifact.trashedAt !== null) return null;
  return { id: access.artifact.id, type: access.artifact.type, title: access.artifact.title };
}
