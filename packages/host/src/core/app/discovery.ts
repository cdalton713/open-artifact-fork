/**
 * The site's discovery document, `GET /.well-known/open-artifacts` on the app origin (`docs/spec/site-discovery.md`):
 * what a client (the Share panel of a computer that links to this site) learns before anyone signs in, built from the
 * site's own configuration.
 *
 * It is public: no sign-in, no cookie read or set, readable from any origin, `GET` and `HEAD` only. It is answered on
 * the app origin's host only, never on a content host (the Node and Cloudflare hosts hand only the app origin's
 * requests to the app handler), and ahead of the app's other rules, so a request that carries the app's cookies twice
 * is not touched. The document follows the protocol's checks (`buildSiteDiscovery`): an app origin a client could not
 * use (plain `http` beyond this computer) has none, and the route answers `not_found`; a client then reads the site
 * from its health check as it did before.
 *
 * What it says of live sharing: the Link API's address and protocol version; the general-access levels (`public` only
 * when `OA_PUBLIC_ACCESS` allows it); the roles a link may give (up to `OA_LINK_MAX_ROLE`); and that a role may go to
 * an email address, an email domain or a sign-in group, as far as `OA_SHARE_PEOPLE` allows (none: `people` is left out,
 * which the contract reads as nobody by name). It offers no snapshots.
 * With `OA_GUESTS=false` it says `live.guests: false`: a link works only for people signed in to the site.
 *
 * It says `live.folders`: a library folder can be shared here as one link that opens its whole tree (the Link's
 * `link.folders`), at most `max` folders (the folder limit of one person's tree), and with `OA_GUESTS=false`
 * `sign_in: true` (a folder's link opens only for people signed in).
 */

import { buildSiteDiscovery, FOLDER_LIMITS, LINK_API_PREFIX, SITE_DISCOVERY_PATH, siteOrigin, withAccountCaps, type GeneralAccess, type LinkHello, type ShareRole, type SiteAccountCaps, type SiteDiscovery, type SitePeopleKind, type SyncFolderCaps } from '@openartifactsai/protocol';
import { roleAtLeast } from '../authz/roles.ts';
import type { BaseCtx } from '../http.ts';
import type { HostConfig, Principal } from '../types.ts';


/** The Link protocol version this host speaks: what `link.hello` calls `openArtifacts`. */
export const LINK_PROTOCOL_VERSION: LinkHello['openArtifacts'] = 1;

/** How long a client may keep the document, seconds: a change of configuration shows within minutes. */
export const DISCOVERY_MAX_AGE_SECONDS = 300;

/**
 * The site's name as clients show it: `OA_SITE_NAME`, else the app origin's host. The discovery document's
 * `site.name` and `link.hello`'s `site.name` are both this.
 */
export function siteNameOf(config: Pick<HostConfig, 'appOrigin' | 'siteName'>): string {
  return config.siteName ?? new URL(config.appOrigin).host;
}

/** The kinds of people an artifact may be shared with by name on this site (`OA_SHARE_PEOPLE`; absent: all three). */
export function peopleOf(config: Pick<HostConfig, 'sharePeople'>): SitePeopleKind[] {
  return config.sharePeople ? [...config.sharePeople] : ['email', 'domain', 'group'];
}

/** The roles a link may give on this site, narrowest first (the order the document lists them in). */
function rolesOf(config: Pick<HostConfig, 'linkMaxRole'>): ShareRole[] {
  return (['viewer', 'commenter', 'editor'] as const).filter((role) => roleAtLeast(config.linkMaxRole, role));
}

/** How this site takes a shared library folder (`live.folders`). */
export function folderCapsOf(config: Pick<HostConfig, 'guests'>): SyncFolderCaps {
  return { max: FOLDER_LIMITS.folders, ...(config.guests === false ? { sign_in: true } : {}) };
}

/**
 * The site's discovery document for its configuration, or null when the protocol's checks refuse it (the app origin
 * is plain `http` beyond this computer).
 */
export function siteDiscoveryOf(config: Pick<HostConfig, 'appOrigin' | 'linkMaxRole' | 'publicAccess' | 'siteName' | 'siteIcon' | 'guests' | 'sharePeople'>): SiteDiscovery | null {
  const access: GeneralAccess[] = config.publicAccess ? ['restricted', 'link', 'public'] : ['restricted', 'link'];
  const people = peopleOf(config);
  try {
    return buildSiteDiscovery(config.appOrigin, {
      site: {
        name: siteNameOf(config),
        ...(config.siteIcon ? { icon: config.siteIcon } : {}),
        account_url: `${config.appOrigin}/`,
      },
      live: {
        protocol: LINK_PROTOCOL_VERSION,
        api: `${config.appOrigin}${LINK_API_PREFIX}`,
        access,
        roles: rolesOf(config),
        ...(people.length ? { people } : {}),
        ...(config.guests === false ? { guests: false } : {}),
        folders: folderCapsOf(config),
      },
    });
  } catch {
    return null;
  }
}

const HEADERS = {
  'access-control-allow-origin': '*',
  'cross-origin-resource-policy': 'cross-origin',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
} as const;

/** Whether a request is for the discovery document. */
export function isDiscoveryPath(pathname: string): boolean {
  return pathname === SITE_DISCOVERY_PATH;
}

function answer(status: number, body: unknown, extra: Record<string, string> = {}, head = false): Response {
  const text = JSON.stringify(body);
  return new Response(head ? null : text, { status, headers: { 'content-type': 'application/json; charset=utf-8', ...HEADERS, ...extra } });
}

/** The discovery document's answer to a request for it (check {@link isDiscoveryPath} first). */
export function answerSiteDiscovery(request: Request, config: Parameters<typeof siteDiscoveryOf>[0]): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return answer(405, { code: 'invalid_argument', message: 'The discovery document is read with GET.' }, { allow: 'GET, HEAD', 'cache-control': 'no-store' });
  }
  const head = request.method === 'HEAD';
  const discovery = siteDiscoveryOf(config);
  if (!discovery) {
    return answer(404, { code: 'not_found', message: 'This site has no discovery document: its address is plain http beyond this computer.' }, { 'cache-control': 'no-store' }, head);
  }
  return answer(200, discovery, { 'cache-control': `public, max-age=${DISCOVERY_MAX_AGE_SECONDS}` }, head);
}

/**
 * What the site's plugins say for an account (`capabilities`, see `host-plugin`): the `live` and `upgrade` keys of
 * {@link SiteAccountCaps}, each checked as a client checks it (`live: null` kept: this account does not have live
 * sharing; an `upgrade` address must be on the site's own origin); anything else is dropped, so a plugin cannot put
 * a malformed document in `link.hello`. Undefined when no plugin answers, or when the app origin has no discovery
 * document (a client would not read it either). Never throws.
 */
export async function accountCapsOf(ctx: Pick<BaseCtx, 'plugins' | 'config' | 'log'>, principal: Principal): Promise<SiteAccountCaps | undefined> {
  const plugins = ctx.plugins;
  if (!plugins?.hasCapabilitiesHook || !siteOrigin(ctx.config.appOrigin)) return undefined;
  let said: Record<string, unknown> | null;
  try {
    said = await plugins.capabilities(principal);
  } catch (error) {
    ctx.log(`capabilities failed (ignored): ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
  if (!said) return undefined;
  const read = withAccountCaps({}, said, ctx.config.appOrigin);
  // A plugin's `live` replaces the document's: it cannot say guests may join where the site lets none (`OA_GUESTS`),
  // nor offer a kind of people the site does not let artifacts be shared with (`OA_SHARE_PEOPLE`).
  let live = read.live && ctx.config.guests === false ? { ...read.live, guests: false } : read.live;
  // Nor more folders than a tree holds, nor folder links for people not signed in where guests are off.
  if (live?.folders) {
    const max = Math.min(live.folders.max ?? FOLDER_LIMITS.folders, FOLDER_LIMITS.folders);
    live = { ...live, folders: { ...live.folders, max, ...(ctx.config.guests === false ? { sign_in: true } : {}) } };
  }
  if (live?.people) {
    const allowed = peopleOf(ctx.config);
    const { people: said, ...rest } = live;
    const people = said.filter((kind) => allowed.includes(kind));
    live = { ...rest, ...(people.length ? { people } : {}) };
  }
  const out: SiteAccountCaps = {
    ...(said.live === null ? { live: null } : live ? { live } : {}),
    ...(read.upgrade ? { upgrade: read.upgrade } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}
