/**
 * Links to artifacts, and the ones that show their artifact in the page: `live=1` in the address's query, or
 * `live=<width>x<height>` once a person set the size. The link itself stays an ordinary link, so files, exports and
 * agents read a paragraph with a link in it.
 */
import { ARTIFACT_ID, artifactUrl, isLoopbackHost } from '@openartifactsai/protocol';

/** Width and height in px; 0 leaves that side to the page. */
export type LiveSize = readonly [width: number, height: number];

export interface ArtifactLink {
  id: string;
  /** The place in the artifact, `#…`, or empty. */
  hash: string;
  /** The size the artifact shows at in the page; null for a link that shows as a link. */
  live: LiveSize | null;
}

const LONGEST = 2048;
const PLACE = /^#[A-Za-z0-9._~-]{0,128}$/;
const LIVE = /^live(?:=|$)/;
const SIZE = /^live=(\d{1,4})x(\d{1,4})$/;

function parts(href: string): { path: string; query: string[]; hash: string } {
  const [, path = '', query = '', hash = ''] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/s.exec(href)!;
  return { path, query: query ? query.split('&') : [], hash };
}

/** The id in the address of an artifact's own page: at `origin`, or anywhere on this computer for a page that is on it. */
function pageId(path: string, origin: string | undefined): string | undefined {
  if (!origin || !/^(?:https?:\/\/|\/a\/)/i.test(path)) return undefined;
  try {
    const here = new URL(origin);
    const url = new URL(path, here);
    const near = url.origin === here.origin || (isLoopbackHost(url.hostname) && isLoopbackHost(here.hostname));
    return near && !url.username && !url.password ? /^\/a\/([^/]+)\/?$/.exec(url.pathname)?.[1] : undefined;
  } catch {
    return undefined;
  }
}

/** The artifact a link names, or null. `origin`: where artifacts' pages are for this page; without it only `open-artifacts:` addresses count. */
export function artifactLink(href: unknown, origin?: string): ArtifactLink | null {
  if (typeof href !== 'string' || href.length > LONGEST || /[\s\\\p{Cc}]/u.test(href)) return null;
  const { path, query, hash } = parts(href);
  const id = /^open-artifacts?:\/\/artifact\/([^/]+)$/.exec(path)?.[1] ?? pageId(path, origin);
  if (!id || !ARTIFACT_ID.test(id) || (hash && !PLACE.test(hash))) return null;
  const live = query.find(part => LIVE.test(part));
  const [, width, height] = (live && SIZE.exec(live)) || [];
  return { id, hash: hash === '#' ? '' : hash, live: live === undefined ? null : [Number(width ?? 0), Number(height ?? 0)] };
}

/** The address with its artifact shown at a size, or as a link for null. The rest of it stays as written. */
export function withLive(href: string, live: LiveSize | null): string {
  const { path, query, hash } = parts(href);
  const word = live && `live=${live[0] || live[1] ? `${live[0]}x${live[1]}` : 1}`;
  const at = query.findIndex(part => LIVE.test(part));
  const kept = query.filter(part => !LIVE.test(part));
  if (word) kept.splice(at < 0 ? kept.length : at, 0, word);
  return path + (kept.length ? `?${kept.join('&')}` : '') + hash;
}

/** Whether two addresses are the same but for the size they show at. */
export function sameButForSize(a: string, b: string): boolean {
  const sized = (href: string) => (parts(href).query.some(part => LIVE.test(part)) ? withLive(href, [0, 0]) : href);
  return a === b || sized(a) === sized(b);
}

/** An `open-artifacts:` link as a file outside the page writes it: the artifact's address and place, nothing about how it shows. */
export function artifactHref(href: string): string | undefined {
  const link = artifactLink(href);
  return link ? artifactUrl(link.id) + link.hash : undefined;
}
