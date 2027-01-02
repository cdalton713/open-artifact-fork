/**
 * The app origin's security headers, and the Shell and home pages with their boot objects inlined under a CSP that
 * allows exactly their inline scripts (by hash), the artifact's content origin in a frame and nothing from elsewhere.
 */

import { scriptHash } from '../auth/pages.ts';
import { flowCookie } from '../auth/flow.ts';
import { cookieList, serializeCookie, sessionCookie, type BaseCtx, type Handler } from '../http.ts';
import type { HostConfig } from '../types.ts';
import { contentOriginOf } from '../page-token.ts';
import { withSiteIcon } from '../site-identity.ts';

/** The CSP of an answer that is not a page (JSON, files, redirects): nothing loads, nothing frames it. */
export const PLAIN_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

/**
 * The CSP of the events worker's script (the Shell's `assets/events-worker-<hash>.js`). A worker takes its CSP from
 * its own answer, and it opens the site's event stream for the pages that have no Web Locks (a site over plain http on
 * a LAN address): it may connect to the site, and load nothing.
 */
export const EVENTS_WORKER_CSP = "default-src 'none'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'";

/** Whether `pathname` is the events worker's script. */
export const isEventsWorkerPath = (pathname: string): boolean => /^\/_open-artifacts\/shell\/assets\/events-worker-[0-9a-f]+\.js$/.test(pathname);

/** The Referrer-Policy of the app origin: the Shell's path never leaves it. */
export const APP_REFERRER_POLICY = 'same-origin';

/**
 * The Cross-Origin-Opener-Policy of the Shell and home pages: a window another origin opens, or that opens them, gets
 * no reference to them (`same-origin` would also cut the Shell from the popups its editors open, such as Docs' print
 * window). Only these pages carry it: the sign-in and MCP authorization pages may be opened in a popup by an agent's
 * web client that waits on its window, which a COOP would cut. Sent on a potentially trustworthy app origin only
 * ({@link isPotentiallyTrustworthyOrigin}): elsewhere a browser ignores it, with a console error.
 */
export const APP_OPENER_POLICY = 'same-origin-allow-popups';

/**
 * Whether a browser treats `origin` as potentially trustworthy (W3C Secure Contexts, as Chrome implements it): https,
 * or http on `localhost`, a `*.localhost` name, `127.0.0.0/8` or `[::1]`. Only there do `Cross-Origin-Opener-Policy`
 * and `Origin-Agent-Cluster` take effect; on any other http origin (a LAN name such as `http://nas.lan:4900`, a nip.io
 * name, a private address) Chrome ignores both and says so in the console (COOP as an error, OAC as a warning), so the
 * hosts send them only where they work. `Cross-Origin-Resource-Policy` works on any origin and is always sent.
 * `origin` may be an artifact content origin template: `{id}` stands for a label.
 */
export function isPotentiallyTrustworthyOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin.replace('{id}', 'id'));
  } catch {
    return false;
  }
  if (url.protocol === 'https:' || url.protocol === 'wss:') return true;
  if (url.protocol !== 'http:' && url.protocol !== 'ws:') return false;
  const host = url.hostname.toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * The answer with the app origin's headers: `nosniff`, `X-Frame-Options: DENY` for browsers without enforced
 * `frame-ancestors`, the Referrer-Policy, a CSP that loads nothing when the handler set none,
 * `Cross-Origin-Resource-Policy: same-origin` (no other origin, a content host of the same site included, may load an
 * answer as an image, script or style; a plugin route may set its own) and, on a potentially trustworthy app origin
 * ({@link isPotentiallyTrustworthyOrigin}), `Origin-Agent-Cluster: ?1`.
 */
export function withAppHeaders(response: Response, config: Pick<HostConfig, 'appOrigin'>): Response {
  // A WebSocket's handshake (a platform's event socket) is the platform's answer: it cannot be made again.
  if (response.status === 101) return response;
  // Headers of a fetched answer (the archive) cannot be changed: copy the answer.
  const headers = new Headers(response.headers);
  if (!headers.has('content-security-policy')) headers.set('content-security-policy', PLAIN_CSP);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('x-frame-options', 'DENY');
  if (!headers.has('referrer-policy')) headers.set('referrer-policy', APP_REFERRER_POLICY);
  if (!headers.has('cross-origin-resource-policy')) headers.set('cross-origin-resource-policy', 'same-origin');
  if (isPotentiallyTrustworthyOrigin(config.appOrigin)) headers.set('origin-agent-cluster', '?1');
  else headers.delete('origin-agent-cluster');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// ---------------------------------------------------------------------------
// Duplicate cookies (cookie tossing)

/** The audit action of a request refused for carrying an app cookie twice. */
export const DUPLICATE_COOKIE_ACTION = 'auth.duplicate_cookie';

/** The names of the cookies the app origin reads: the session, the sign-in flow and every guest cookie. */
function isAppCookie(name: string, config: Pick<HostConfig, 'appOrigin'>): boolean {
  return name === sessionCookie(config).name || name === flowCookie(config).name || /^(?:__Host-)?oa_f?guest_/.test(name);
}

/** The parent domains of a host name a sibling host could set a cookie on (two labels or more; none for an IP). */
function parentDomains(host: string): string[] {
  if (/^[\d.]+$/.test(host) || host.includes(':')) return [];
  const labels = host.split('.');
  const out: string[] = [];
  for (let i = 1; i <= labels.length - 2; i++) out.push(labels.slice(i).join('.'));
  return out;
}

/** Every cookie path that matches `pathname` (each prefix, with and without its trailing slash; at most six levels). */
function pathPrefixes(pathname: string): string[] {
  const parts = pathname.split('/').filter(Boolean).slice(0, 6);
  const out = new Set<string>(['/']);
  let at = '';
  for (const part of parts) {
    at += `/${part}`;
    out.add(at);
    out.add(`${at}/`);
  }
  return [...out];
}

/**
 * The `Set-Cookie`s that delete `name` wherever a request to `url` could have got it from: on the host and, unless
 * the name is `__Host-` (which no other host can set), on each parent domain, at each path that matches the request.
 */
export function duplicateCookieClears(name: string, url: URL): string[] {
  const secure = url.protocol === 'https:';
  if (name.startsWith('__Host-')) return [serializeCookie(name, '', { path: '/', secure: true, httpOnly: true, sameSite: 'Lax', maxAge: 0 })];
  const out: string[] = [];
  for (const domain of [undefined, ...parentDomains(url.hostname)]) {
    for (const path of pathPrefixes(url.pathname)) {
      out.push(serializeCookie(name, '', { path, secure, httpOnly: true, sameSite: 'Lax', maxAge: 0, ...(domain ? { domain } : {}) }));
    }
  }
  return out;
}

/**
 * The app origin's guard against cookie tossing, in every mode. A browser sends a cookie name twice when a sibling
 * host under the same parent domain (an artifact's page, in same-site mode, or any other host of that domain) set one
 * with its own `Domain` or `Path`; the server cannot tell which is the person's. Such a request:
 *
 * - is handled without any of the repeated app cookies (the session, flow and guest cookies): it is not signed in by
 *   them;
 * - ends every session those values name (the person signs in again);
 * - gets `Set-Cookie`s that delete the name on the host and on each parent domain, at each matching path;
 * - is written to the audit log (`auth.duplicate_cookie`, with the names, never the values) and the host's log.
 *
 * A single tossed cookie (the person was signed out, so theirs is not there to collide with) is not detectable here:
 * `docs/hosting.md` ("One domain for both") says what that leaves.
 */
export function guardAppOrigin<C extends BaseCtx>(handler: Handler<C>): Handler<C> {
  return async (request, ctx) => {
    const list = cookieList(request.headers.get('cookie'));
    const counts = new Map<string, number>();
    for (const [name] of list) counts.set(name, (counts.get(name) ?? 0) + 1);
    const repeated = [...counts].filter(([name, count]) => count > 1 && isAppCookie(name, ctx.config)).map(([name]) => name);
    if (repeated.length === 0) return handler(request, ctx);

    const url = new URL(request.url);
    const session = sessionCookie(ctx.config).name;
    for (const [name, value] of list) {
      if (name !== session || !value) continue;
      let token = value;
      try {
        token = decodeURIComponent(value);
      } catch {
        // kept raw
      }
      const found = await ctx.catalog.findSession(token);
      if (found) await ctx.catalog.revokeSession(found.idHash);
    }
    await ctx.catalog.appendAudit({ actorKind: 'system', action: DUPLICATE_COOKIE_ACTION, detail: { names: repeated, path: url.pathname } });
    ctx.log(`refused duplicate cookies (${repeated.join(', ')}) on ${url.pathname}: another host of this domain set them`);

    const headers = new Headers(request.headers);
    const kept = list.filter(([name]) => !repeated.includes(name)).map(([name, value]) => `${name}=${value}`);
    if (kept.length > 0) headers.set('cookie', kept.join('; '));
    else headers.delete('cookie');
    const response = await handler(new Request(request, { headers }), ctx);
    if (response.status === 101) return response;
    const out = new Response(response.body, { status: response.status, statusText: response.statusText, headers: new Headers(response.headers) });
    for (const name of repeated) for (const clear of duplicateCookieClears(name, url)) out.headers.append('set-cookie', clear);
    return out;
  };
}

/** JSON safe inside a `<script>`: no `</script>`, no line separators that end a JS string. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** The page with `placeholder` replaced by `value` as JSON (once; a missing placeholder is an error of the build). */
export function inlineBoot(template: string, placeholder: string, value: unknown): string {
  if (!template.includes(placeholder)) throw new Error(`The page has no ${placeholder} placeholder: rebuild the Shell (npm run build).`);
  const json = scriptJson(value);
  return template.replace(placeholder, () => json);
}

/** The text of every inline script (a `<script>` without `src`) of a page, as the browser hashes it. */
export function inlineScripts(html: string): string[] {
  const out: string[] = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (/\bsrc\s*=/i.test(match[1] ?? '')) continue;
    out.push(match[2] ?? '');
  }
  return out;
}

/**
 * The CSP of the Shell (with `artifactId`: it frames that artifact's content origin and its broker talks to it over
 * HTTP and WebSocket) or of the home page (without). Scripts: the page's own files and its inline scripts by hash.
 * The Shell also frames its own origin: an artifact a page embeds shows as that artifact's Shell, drawn by this one
 * over the page (`open_artifacts_embed=1`, the only Shell answer that lets `'self'` frame it: {@link builtPage}).
 */
export async function pageCsp(
  html: string,
  config: Pick<HostConfig, 'contentOrigin'> & Partial<Pick<HostConfig, 'appOrigin' | 'sample' | 'media'>>,
  artifactId?: string,
  frameAncestors?: readonly string[],
): Promise<string> {
  const hashes = await Promise.all(inlineScripts(html).map(scriptHash));
  const content = artifactId ? contentOriginOf(config, artifactId) : null;
  const socket = content ? content.replace(/^http/, 'ws') : null;
  const models = [...new Set([...sampleConnectSrc(config).split(' '), ...mediaConnectSrc(config).split(' ')].filter(Boolean))].join(' ');
  return [
    "default-src 'self'",
    `script-src 'self'${hashes.length > 0 ? ` ${[...new Set(hashes)].join(' ')}` : ''}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: https:${content ? ` ${content}` : ''}`,
    "font-src 'self' data:",
    // The site-wide PWA manifest is served from `'self'`; a design preview on a phone's home screen writes a `data:` manifest.
    artifactId ? "manifest-src 'self' data:" : "manifest-src 'self'",
    `connect-src 'self'${content ? ` ${content} ${socket}` : ''}${models ? ` ${models}` : ''}`,
    // blob: lets the framed page start a download from a blob: URL in Safari (see the inner shell's policy, frame/core.ts).
    `frame-src ${content ? `${content} 'self' blob:` : "'none'"}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    `frame-ancestors ${frameAncestors?.length ? frameAncestors.join(' ') : "'none'"}`,
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ');
}

/**
 * What the app origin's pages (the Shell, the home page) may also connect to so the viewer's own key can reach a model
 * from the browser (`OA_SAMPLE=viewer-key`): the `OA_SAMPLE_ENDPOINTS` origins, else any https origin (and, so a model
 * on the viewer's own computer can be tried, loopback over http; on an http site, any http origin). Empty with
 * `OA_SAMPLE=off`. Never part of an artifact page's own CSP: its sandbox origin reaches no model.
 */
export function sampleConnectSrc(config: Partial<Pick<HostConfig, 'appOrigin' | 'sample'>>): string {
  const sample = config.sample ?? { mode: 'viewer-key' as const };
  if (sample.mode === 'off') return '';
  if (sample.endpoints?.length) return sample.endpoints.join(' ');
  const httpSite = !!config.appOrigin && config.appOrigin.startsWith('http:');
  return httpSite ? 'https: http:' : 'https: http://localhost:* http://127.0.0.1:* http://[::1]:*';
}

/**
 * What the app origin's pages may also connect to so the viewer's own key can reach a media source from the browser
 * (`OA_MEDIA=viewer-key`): the `OA_MEDIA_ENDPOINTS` origins, else as {@link sampleConnectSrc} does. Empty with
 * `OA_MEDIA=off` (a host plugin's own source is reached through the site itself).
 */
export function mediaConnectSrc(config: Partial<Pick<HostConfig, 'appOrigin' | 'media'>>): string {
  const media = config.media ?? { mode: 'viewer-key' as const };
  if (media.mode === 'off') return '';
  if (media.endpoints?.length) return media.endpoints.join(' ');
  const httpSite = !!config.appOrigin && config.appOrigin.startsWith('http:');
  return httpSite ? 'https: http:' : 'https: http://localhost:* http://127.0.0.1:* http://[::1]:*';
}

/**
 * An HTML answer of a built page, never cached, under {@link pageCsp}, with {@link APP_OPENER_POLICY} where it works.
 * Every built page is the app origin's, so it declares the site's icon (`OA_SITE_ICON`, {@link withSiteIcon}).
 *
 * Who may frame it: nobody, except an artifact's own Shell (`allowPortal`, a 200 answer), which the configured portals
 * (`OA_FRAME_ANCESTORS`) may frame, and which, asked for as an embed (`embed`: `open_artifacts_embed=1` on its address),
 * the site's own pages may frame too: another artifact's Shell draws it over a page that embeds it. `'self'` then comes
 * with the portals, as `frame-ancestors` checks every ancestor and that Shell may itself be in a portal.
 * `X-Frame-Options: DENY` stays on every answer ({@link withAppHeaders}): a browser that enforces `frame-ancestors`
 * ignores it, and one that does not frames nothing.
 */
export async function builtPage(
  page: string,
  config: Pick<HostConfig, 'appOrigin' | 'contentOrigin' | 'sample' | 'frameAncestors' | 'siteIcon'> & Partial<Pick<HostConfig, 'media'>>,
  artifactId?: string,
  init: { status?: number; headers?: HeadersInit; allowPortal?: boolean; embed?: boolean } = {},
): Promise<Response> {
  const html = withSiteIcon(page, config.siteIcon);
  const headers = new Headers(init.headers);
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.set('cache-control', 'no-store');
  // A folder's reading view also has an artifact id. Only the artifact's own page opts in.
  const own = init.allowPortal && artifactId && (init.status ?? 200) === 200;
  const ancestors = own ? (init.embed ? ["'self'", ...(config.frameAncestors ?? [])] : config.frameAncestors) : undefined;
  headers.set('content-security-policy', await pageCsp(html, config, artifactId, ancestors));
  if (isPotentiallyTrustworthyOrigin(config.appOrigin)) headers.set('cross-origin-opener-policy', APP_OPENER_POLICY);
  return new Response(html, { status: init.status ?? 200, headers });
}
