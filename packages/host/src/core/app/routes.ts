/**
 * The app origin as one handler: sign-in (`authRoutes`), the pages, the Library API, sharing, share links, the event
 * stream and the built Shell's files, behind the app origin's rules:
 *
 * - every write (not `GET`/`HEAD`/`OPTIONS`) must come from the app origin itself (`assertSameOrigin`, decision 22);
 * - an agent's `Authorization: Bearer` token is taken only by the Link API ({@link takesAgentToken}); on every other
 *   route (the browser's: a session or guest cookie) it is refused with a 401, never read as an anonymous visit;
 * - an error a browser navigates to on a page path (`/`, `/a/*`, `/f/*`, `/s/*`, `/t/*`, `/auth/*`) is a page, not JSON;
 * - every answer carries `nosniff`, `X-Frame-Options: DENY` and a Referrer-Policy. Only a successful single-artifact
 *   page may name trusted frame ancestors. The default CSP forbids framing and loads nothing;
 * - request bodies are capped per route (JSON writes 64 KiB, an uploaded archive {@link IMPORT_MAX_BYTES});
 * - a request that carries one of the app's cookies twice (cookie tossing from a sibling host) is handled without
 *   them, its sessions ended and the copies deleted ({@link guardAppOrigin});
 * - an answer, a plugin route's too, carries the session cookie when authenticating the request renewed the session or
 *   started one (`withSessionCookie`), unless the route set that cookie itself.
 *
 * `GET /.well-known/open-artifacts` (the site's discovery document, `discovery.ts`) and `GET /favicon.ico` (the site's
 * icon, `site-identity.ts`) are answered before all of this: public, no cookie read or set.
 *
 * A site's plugins answer `/plugins/<id>/…` ({@link answerPluginRoute}) before any of this: their routes take a
 * webhook's own `Authorization` header, and a route the plugin did not mark `public` refuses a write from another
 * origin; the security headers and a body cap ({@link PLUGIN_ROUTE_MAX_BYTES}) apply to them too.
 */

import { LINK_API_PREFIX } from '@openartifactsai/protocol';
import { DESKTOP_REDEEM_PATH, assertRedeemOrigin } from '../auth/desktop.ts';
import { authRoutes, signInRefusedAnswer } from '../auth/routes.ts';
import { signInMethodsProblem } from '../config.ts';
import { authenticate, hasBearer, sessionCookieSet } from '../auth/session.ts';
import { explainAccess } from '../authz/explain.ts';
import type { ProviderDeps } from '../auth/provider.ts';
import { LINK_SCOPE, LINK_SHARE_SCOPE } from '../link/services.ts';
import { assertSameOrigin, errorResponse, httpError, json, readBody, readJson, Router, sessionCookie, type BaseCtx, type Handler } from '../http.ts';
import { answerFavicon, answerManifest, answerServiceWorker, pageSite } from '../site-identity.ts';
import type { UserRecord } from '../types.ts';
import { ADMIN_AUDIT_PATH, auditPage, auditQueryOf } from './audit.ts';
import { answerSiteDiscovery, isDiscoveryPath } from './discovery.ts';
import { asPageWhenNavigating } from './error-page.ts';
import { folderShareRoutes } from './folder-share.ts';
import { folderRoutes } from './folders.ts';
import { libraryRoutes } from './library.ts';
import { folderPageRoutes } from './folder-page.ts';
import { pageRoutes } from './pages.ts';
import { signedIn } from './views.ts';
import { EVENTS_WORKER_CSP, guardAppOrigin, isEventsWorkerPath, withAppHeaders } from './security.ts';
import { IMPORT_MAX_BYTES, type AppCtx } from './services.ts';
import { linkRoutes, shareRoutes } from './share.ts';
import { eventRoutes } from './stream.ts';
import { siteMediaRoutes } from './site-media.ts';

/** The largest request body any app route reads (the platform adapter's cap should be at least this). */
export const APP_MAX_BODY_BYTES = IMPORT_MAX_BYTES;

/** Largest request body a plugin route is handed (a bigger one is answered 413 before the plugin runs). */
export const PLUGIN_ROUTE_MAX_BYTES = 1024 * 1024;
/** The path prefix of plugin routes. */
export const PLUGIN_ROUTE_PREFIX = '/plugins/';

/**
 * Answers a request for a plugin route (`/plugins/<id>/…`), or null for any other path or a site without plugins.
 * Who asks is the session cookie's person (anonymous for anything else, a webhook's Bearer header included). The
 * body is read first, up to {@link PLUGIN_ROUTE_MAX_BYTES}, and handed on as a fresh request; the app's security
 * headers are added to the plugin's answer (its own `Content-Security-Policy` is kept).
 */
export async function answerPluginRoute(request: Request, ctx: BaseCtx): Promise<Response | null> {
  const plugins = ctx.plugins;
  if (!plugins || !new URL(request.url).pathname.startsWith(PLUGIN_ROUTE_PREFIX)) return null;
  let response: Response | null;
  let capped = request;
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.body) {
      const bytes = await readBody(request, PLUGIN_ROUTE_MAX_BYTES);
      capped = new Request(request.url, { method: request.method, headers: request.headers, body: bytes as Uint8Array<ArrayBuffer>, signal: request.signal });
    }
    response = await plugins.route(capped, async (asked) => (await authenticate(asked, ctx)).principal);
  } catch (error) {
    response = errorResponse(error, ctx.log);
  }
  return response ? withSessionCookie(withAppHeaders(response, ctx.config), capped, ctx) : null;
}

/**
 * The answer with the session cookie that authenticating the request set (renewed, or a new session; see
 * {@link sessionCookieSet}), whichever route answered. One that set the session cookie itself (a sign-in, a sign-out)
 * keeps its own. `response` must be one the app made ({@link withAppHeaders}'s copy): its headers are changed.
 */
function withSessionCookie(response: Response, request: Request, ctx: BaseCtx): Response {
  const cookie = sessionCookieSet(request);
  if (!cookie) return response;
  const name = `${sessionCookie(ctx.config).name}=`;
  if (!response.headers.getSetCookie().some((set) => set.startsWith(name))) response.headers.append('set-cookie', cookie);
  return response;
}

/** The site's plugins as the list has them (`{plugins: PluginDescription[]}`; settings by name, never values). */
export const ADMIN_PLUGINS_PATH = '/api/open-artifacts.admin.plugins';

/**
 * Why a person has the role they have on an artifact (`?artifact=<id>&email=<address>`): the host's own rule and each
 * permission plugin's answer, as {@link explainAccess} gives them. Someone who never signed in is answered as they
 * would be once they do.
 */
export const ADMIN_ACCESS_PATH = '/api/open-artifacts.admin.access';

const ADMIN_USERS_LOOKUP_PATH = '/api/open-artifacts.admin.users.lookup';
const ADMIN_SESSIONS_REVOKE_PATH = '/api/open-artifacts.admin.sessions.revoke';

/** Check the target again at confirmation. An address may have moved, or the member may now be an admin. */
async function sessionTarget(request: Request, ctx: AppCtx, field: 'user' | 'userId'): Promise<{ adminId: string; member: UserRecord }> {
  const { person, auth } = await signedIn(request, ctx);
  if (auth.credential !== 'session' || person.siteRole !== 'admin') throw httpError('not_granted', 'Only a site admin can manage member sessions.');

  const body = await readJson<Record<string, unknown>>(request, 4096);
  const value = body && typeof body === 'object' && Object.keys(body).length === 1 ? body[field] : null;
  const key = typeof value === 'string' ? value.trim() : '';
  const byId = /^usr_[A-Za-z0-9_-]+$/.test(key);
  if (!byId && (field === 'userId' || !/^[^\s@]+@[^\s@]+$/.test(key))) {
    throw httpError('invalid_argument', field === 'userId' ? 'Send a user ID in "userId".' : 'Send a complete email address or user ID in "user".');
  }

  const member = byId ? await ctx.catalog.getUser(key) : await ctx.catalog.findUserByEmail(key);
  if (!member) throw httpError('not_found', 'No such member.');
  const owner = member.emailVerified && member.email && ctx.config.owners.includes(member.email);
  if (member.id === person.id || member.siteRole === 'admin' || owner || member.disabledAt) {
    throw httpError('not_granted', 'You can only manage sessions for active members without admin privileges.');
  }
  return { adminId: person.id, member };
}

/** Where the built Shell and home page are served (as the daemon serves them). */
export const UI_PATHS = { shell: '/_open-artifacts/shell/', home: '/_open-artifacts/home/' } as const;

/**
 * Site administration on both hosts: plugins, access checks, audit log and member sessions.
 * Site admins signed in in a browser only (an agent's Bearer token is refused on every app route).
 */
export function adminPluginRoutes(router: Router<AppCtx>): void {
  router.post(ADMIN_USERS_LOOKUP_PATH, async (request, ctx) => {
    const { member } = await sessionTarget(request, ctx, 'user');
    const { id, name, email, emailVerified } = member;
    return json({ id, name, email, emailVerified });
  });
  router.post(ADMIN_SESSIONS_REVOKE_PATH, async (request, ctx) => {
    const { adminId, member } = await sessionTarget(request, ctx, 'userId');
    const ended = await ctx.catalog.endUserSessions(member.id);
    await ctx.catalog.appendAudit({ actorKind: 'user', actorId: adminId, action: 'user.sessions_ended', detail: { user: member.id, ...ended } });
    return json(ended);
  });
  router.get(ADMIN_PLUGINS_PATH, async (request, ctx) => {
    const { person } = await signedIn(request, ctx);
    if (person.siteRole !== 'admin') throw httpError('not_granted', 'Only a site admin sees the plugin list.', { status: 403 });
    return json({ plugins: ctx.pluginDescriptions?.() ?? [] }, { headers: { 'cache-control': 'no-store' } });
  });
  router.get(ADMIN_ACCESS_PATH, async (request, ctx) => {
    const { person } = await signedIn(request, ctx);
    if (person.siteRole !== 'admin') throw httpError('not_granted', 'Only a site admin asks why someone has access.', { status: 403 });
    const query = new URL(request.url).searchParams;
    const artifact = query.get('artifact')?.trim() ?? '';
    const email = query.get('email')?.trim() ?? '';
    if (!artifact || !email.includes('@')) throw httpError('invalid_argument', 'Name the artifact (?artifact=<id>) and the person (&email=<address>).', { status: 400 });
    const answer = await explainAccess({ catalog: ctx.catalog, config: ctx.config, plugins: ctx.plugins }, artifact, email);
    if (!answer) throw httpError('not_found', `There is no artifact ${artifact} on this site.`, { status: 404 });
    return json(answer, { headers: { 'cache-control': 'no-store' } });
  });
  router.get(ADMIN_AUDIT_PATH, async (request, ctx) => {
    const { person } = await signedIn(request, ctx);
    if (person.siteRole !== 'admin') throw httpError('not_granted', 'Only a site admin reads the audit log.', { status: 403 });
    const page = await auditPage(ctx.catalog, auditQueryOf(new URL(request.url).searchParams));
    return json(page, { headers: { 'cache-control': 'no-store' } });
  });
}

/** The app origin's router: every route, without the origin rules (see {@link createAppHandler}). */
export function appRouter(options: { providers?: ProviderDeps } = {}): Router<AppCtx> {
  const router = new Router<AppCtx>();
  authRoutes(router, options.providers);
  pageRoutes(router);
  folderPageRoutes(router);
  libraryRoutes(router);
  folderRoutes(router);
  shareRoutes(router);
  folderShareRoutes(router);
  linkRoutes(router);
  eventRoutes(router);
  adminPluginRoutes(router);
  siteMediaRoutes(router);
  router.get('/_open-artifacts/*', uiFileAnswer);
  return router;
}

/**
 * A file of the Shell or the home page (`/_open-artifacts/*`), 404 when there is none. The events worker's script gets
 * its own CSP ({@link EVENTS_WORKER_CSP}): a worker takes its CSP from its own answer.
 */
export async function uiFileAnswer(request: Request, ctx: Pick<AppCtx, 'uiFile'>): Promise<Response> {
  const pathname = new URL(request.url).pathname;
  const file = await ctx.uiFile(pathname, request);
  if (!file) throw httpError('not_found', `No file ${pathname}.`, { status: 404 });
  if (!isEventsWorkerPath(pathname)) return file;
  // A static asset's headers may not be changeable (Cloudflare's): a copy with the worker's own CSP.
  const headers = new Headers(file.headers);
  headers.set('content-security-policy', EVENTS_WORKER_CSP);
  return new Response(file.body, { status: file.status, statusText: file.statusText, headers });
}

/**
 * Whether an app-origin path takes an agent's Bearer token: the Link API only (its routes then require the `link`
 * scope). `/mcp` and the OAuth routes take MCP tokens, but they are answered before the app handler (`isMcpPath`).
 */
export function takesAgentToken(pathname: string): boolean {
  return pathname.startsWith(LINK_API_PREFIX);
}

/**
 * The 401 for an agent token sent to a route that is the browser's. It says which kind of token came (looked up by its
 * hash) and where that kind works: a Link token (a computer linked with `open-artifacts remote add`) only on the Link
 * API, an MCP token (an MCP client's OAuth sign-in) only on `/mcp`; a token the site does not know, neither.
 */
export async function agentTokenRefused(request: Request, ctx: Pick<BaseCtx, 'catalog'>): Promise<Response> {
  const presented = /^Bearer\s+(\S+)/i.exec(request.headers.get('authorization')?.trim() ?? '')?.[1];
  const record = presented ? await ctx.catalog.findAgentTokenByAccess(presented).catch(() => undefined) : undefined;
  const link = record?.scopes.includes(LINK_SCOPE) ?? false;
  // A Link token's own scopes (`link`, `share`) do not make it an MCP token; any other scope is an MCP one.
  const mcp = record?.scopes.some((scope) => scope !== LINK_SCOPE && scope !== LINK_SHARE_SCOPE) ?? false;
  const browser = 'This route takes a signed-in browser (or a share link\'s guest), with no Authorization header.';
  let message: string;
  let fix: string;
  if (link && mcp) {
    message = `The Bearer token sent is an agent token for the Link API (${LINK_API_PREFIX}*) and /mcp: it works only there. ${browser}`;
    fix = 'Send no Authorization header here: sign in in a browser, or use the Link API or /mcp with this token.';
  } else if (link) {
    message = `The Bearer token sent is a Link token (a computer linked with \`open-artifacts remote add\`): it works only on the Link API (${LINK_API_PREFIX}*), not here and not on /mcp. ${browser}`;
    fix = 'Use it on the Link API only (the daemon does); for /mcp, connect the MCP client to /mcp so it signs in with OAuth and gets an MCP token.';
  } else if (mcp) {
    message = `The Bearer token sent is an MCP token (from an MCP client's OAuth sign-in): it works only on /mcp, not here and not on the Link API. ${browser}`;
    fix = 'Use it on /mcp only; to publish from a computer, link it with `open-artifacts remote add`.';
  } else {
    message = `The Bearer token sent is not one this site knows now (revoked, expired, or from another site). ${browser}`;
    fix = 'Send no Authorization header here: sign in in a browser. Link tokens work on the Link API only, MCP tokens on /mcp only.';
  }
  return json(
    { code: 'unauthorized', message, fix },
    { status: 401, headers: { 'www-authenticate': `Bearer error="invalid_token", error_description="${message.replace(/"/g, "'")}"` } },
  );
}

/** The app origin's handler: {@link appRouter} behind the origin rules of the module comment. */
export function createAppHandler(options: { providers?: ProviderDeps; router?: Router<AppCtx> } = {}): Handler<AppCtx> {
  const router = options.router ?? appRouter(options);
  const guarded = guardAppOrigin<AppCtx>(async (request, ctx) => {
    let response: Response;
    const plugin = await answerPluginRoute(request, ctx);
    if (plugin) return plugin;
    try {
      const pathname = new URL(request.url).pathname;
      if (hasBearer(request) && !takesAgentToken(pathname)) return withAppHeaders(await asPageWhenNavigating(request, await agentTokenRefused(request, ctx), pageSite(ctx)), ctx.config);
      if (pathname === DESKTOP_REDEEM_PATH && request.method.toUpperCase() === 'POST') assertRedeemOrigin(request, ctx.config);
      else assertSameOrigin(request, ctx.config);
      if (ctx.plugins?.hasAuthenticate) {
        // A plugin named someone the site does not let in: say so (once per request: `authenticate` is remembered).
        const { refused } = await authenticate(request, ctx);
        const answer = refused ? await signInRefusedAnswer(request, ctx, refused, options.providers) : null;
        if (answer) return withAppHeaders(answer, ctx.config);
      }
      response = await router.handle(request, ctx);
    } catch (error) {
      response = errorResponse(error, ctx.log);
    }
    return withSessionCookie(withAppHeaders(await asPageWhenNavigating(request, response, pageSite(ctx)), ctx.config), request, ctx);
  });
  // The site's discovery document, icon, Web App Manifest and Service Worker are public and cookie-free: answered
  // ahead of the app's rules and its cookie guard.
  return async (request, ctx) => {
    // `OA_AUTH=[]` and no plugin that signs anyone in: a site nobody could enter says so on every request (the Node
    // host refuses to start on it; this is where a Worker, which starts per request, reports it).
    const problem = signInMethodsProblem(ctx.config, ctx.plugins);
    if (problem) return new Response(`Open Artifacts is not configured: OA_AUTH: ${problem}\n`, { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    if (isDiscoveryPath(new URL(request.url).pathname)) return answerSiteDiscovery(request, ctx.config);
    const favicon = answerFavicon(request, ctx.config);
    if (favicon) return withAppHeaders(favicon, ctx.config);
    const manifest = answerManifest(request, ctx);
    if (manifest) return withAppHeaders(manifest, ctx.config);
    const sw = answerServiceWorker(request, ctx.version);
    if (sw) return withAppHeaders(sw, ctx.config);
    return guarded(request, ctx);
  };
}
