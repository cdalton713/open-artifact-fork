/**
 * One type listed by a site (a cloud host's catalog, or a connected site's types), read defensively. Pure, so the
 * settings view, the Shell's home page and the tests share it.
 *
 * Everything a publisher wrote (a name, a description) stays text: it is never drawn as HTML or Markdown.
 */

import { SITE_TYPE_VISIBILITIES, type LinkSiteType, type SiteTypeVisibility } from '@openartifactsai/protocol';

const str = (value: unknown): value is string => typeof value === 'string';
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter(str) : []);

/** One listed type, or null when it is malformed. */
export function siteTypeOf(value: unknown): LinkSiteType | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (!str(v.id) || !str(v.uid) || !str(v.name) || !str(v.version)) return null;
  const visibility = (SITE_TYPE_VISIBILITIES as readonly unknown[]).includes(v.visibility) ? (v.visibility as SiteTypeVisibility) : 'private';
  const publisher = v.publisher && typeof v.publisher === 'object' ? (v.publisher as Record<string, unknown>) : {};
  return {
    id: v.id,
    uid: v.uid,
    name: v.name,
    version: v.version,
    description: str(v.description) ? v.description : '',
    visibility,
    publisher: { id: str(publisher.id) ? publisher.id : '', name: str(publisher.name) ? publisher.name : null },
    mine: v.mine === true,
    unpublished: v.unpublished === true,
    sha256: str(v.sha256) ? v.sha256 : '',
    bytes: typeof v.bytes === 'number' ? v.bytes : 0,
    capabilities: strings(v.capabilities),
    network: strings(v.network),
    createdAt: str(v.createdAt) ? v.createdAt : '',
    updatedAt: str(v.updatedAt) ? v.updatedAt : '',
  };
}
