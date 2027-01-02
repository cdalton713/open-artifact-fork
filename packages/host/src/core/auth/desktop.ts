/**
 * Signing Open Artifacts Desktop into this site from the person's system browser (PKCE + loopback callback).
 *
 * | Route | |
 * |---|---|
 * | `GET /auth/desktop?redirect_uri=&code_challenge=&state=&return_to=` | signs in if needed, then asks the person to confirm continuing in Desktop |
 * | `POST /auth/desktop` | same-origin confirmation → issues a short-lived, single-use code and redirects to the loopback `redirect_uri` |
 * | `POST /auth/desktop/redeem` | `{ code, code_verifier, redirect_uri }` → sets the session cookie for Desktop's sites partition and answers `{ ok: true, returnTo }` |
 *
 * Why a confirmation step and PKCE:
 * - A malicious local program listening on loopback must not silently turn an existing browser session into its own
 *   session without the person clicking Continue.
 * - `redirect_uri` is restricted to `http://127.0.0.1:<port>/callback` (ports 1024–65535, no userinfo, query or fragment).
 * - The code lives 2 minutes in `plugin_kv` under {@link HOST_DESKTOP_AUTH_SCOPE} (keyed by its SHA-256) and is deleted
 *   atomically on the first redeem attempt (even a failed one).
 * - `POST /auth/desktop/redeem` authenticates purely with the one-time PKCE pair and never reads cookies, so it cannot
 *   ride on an ambient session.
 */

import { randomToken, sha256Hex, timingSafeEqual } from '../crypto.ts';
import { assertSameOrigin, fetchSite, httpError, json, readBody, readJson, type BaseCtx, type Router } from '../http.ts';
import { pageSite } from '../site-identity.ts';
import { pkceChallenge, redirect, RETURN_TO_MAX, safeReturnTo } from './flow.ts';
import { escapeHtml, htmlPage, pageLanguage, siteTitle, type PageLanguage } from './pages.ts';
import { authenticate, startSession } from './session.ts';

export const DESKTOP_SIGN_IN_PATH = '/auth/desktop';
export const DESKTOP_REDEEM_PATH = '/auth/desktop/redeem';
/** `plugin_kv` namespace for single-use Desktop sign-in codes (contains `:`, so no plugin can read it). */
export const HOST_DESKTOP_AUTH_SCOPE = 'host:desktop-auth';
/** How long an issued Desktop sign-in code stays valid, ms. */
export const DESKTOP_CODE_TTL_MS = 120_000;
const DESKTOP_BODY_BYTES = 8 * 1024;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const VERIFIER_RE = /^[A-Za-z0-9_~.-]{43,128}$/;
const STATE_RE = /^[A-Za-z0-9_-]{16,128}$/;
const CODE_RE = /^[A-Za-z0-9_-]{24,128}$/;

interface StoredDesktopCode {
  userId: string;
  codeChallenge: string;
  redirectUri: string;
  returnTo: string;
}

interface Words {
  title: string;
  lead(account: string): string;
  note: string;
  confirm: string;
  inBrowser: string;
  invalid: string;
}

const EN: Words = {
  title: 'Sign in to Open Artifacts Desktop',
  lead: (account) => `Continue to Open Artifacts Desktop as ${account}?`,
  note: 'This signs Open Artifacts Desktop on this computer in to this site with your account.',
  confirm: 'Continue in Desktop',
  inBrowser: 'Open in browser instead',
  invalid: 'This Desktop sign-in link is missing required parameters or is not valid. Start again from Open Artifacts Desktop.',
};

const ZH: Words = {
  title: '登录 Open Artifacts Desktop',
  lead: (account) => `以 ${account} 的身份在 Open Artifacts Desktop 中继续？`,
  note: '这会在这台电脑的 Open Artifacts Desktop 中登录此站点。',
  confirm: '在 Desktop 中继续',
  inBrowser: '改为在浏览器中打开',
  invalid: '此 Desktop 登录链接缺少必要参数或无效，请从 Open Artifacts Desktop 重新发起登录。',
};

const wordsOf = (lang: PageLanguage): Words => (lang === 'zh' ? ZH : EN);

/** Validates a Desktop loopback callback address: `http://127.0.0.1:<1024..65535>/callback` only. */
export function desktopRedirectUri(value: unknown): { href: string; origin: string } | null {
  if (typeof value !== 'string' || !value || value.length > 128) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') return null;
  if (url.username || url.password || url.pathname !== '/callback' || url.search || url.hash) return null;
  if (!/^\d+$/.test(url.port)) return null;
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  return { href: `http://127.0.0.1:${port}/callback`, origin: `http://127.0.0.1:${port}` };
}

interface ParsedDesktopRequest {
  redirect: { href: string; origin: string };
  codeChallenge: string;
  state: string;
  returnTo: string;
}

function parseDesktopParams(params: URLSearchParams, config: BaseCtx['config']): ParsedDesktopRequest | null {
  const redirectTarget = desktopRedirectUri(params.get('redirect_uri'));
  const codeChallenge = params.get('code_challenge') ?? '';
  const state = params.get('state') ?? '';
  if (!redirectTarget || !CHALLENGE_RE.test(codeChallenge) || !STATE_RE.test(state)) return null;
  return {
    redirect: redirectTarget,
    codeChallenge,
    state,
    returnTo: safeReturnTo(params.get('return_to'), config),
  };
}

/** The path back to `/auth/desktop` after `/auth/sign-in`, kept within `RETURN_TO_MAX` so `safeReturnTo` keeps it. */
function selfPathOf(req: ParsedDesktopRequest): string {
  const build = (returnTo: string) => {
    const query = new URLSearchParams({
      redirect_uri: req.redirect.href,
      code_challenge: req.codeChallenge,
      state: req.state,
      ...(returnTo !== '/' ? { return_to: returnTo } : {}),
    });
    return `${DESKTOP_SIGN_IN_PATH}?${query.toString()}`;
  };
  const full = build(req.returnTo);
  return full.length <= RETURN_TO_MAX ? full : build('/');
}

function invalidPage(request: Request, ctx: BaseCtx): Promise<Response> {
  const lang = pageLanguage(request);
  const w = wordsOf(lang);
  return htmlPage({
    title: w.title,
    site: pageSite(ctx),
    body: `<h1>${escapeHtml(siteTitle(w.title, pageSite(ctx).name))}</h1><p class="error" role="alert">${escapeHtml(w.invalid)}</p>`,
    lang,
    status: 400,
  });
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`;
}

/**
 * Origin check for `POST /auth/desktop/redeem`: refuses cross-site and same-site browser requests and foreign `Origin`
 * headers, while allowing `Sec-Fetch-Site: none` (Electron's `session.fetch`) even when a stale cookie is present,
 * because redeem never trusts cookies and verifies the one-time PKCE pair instead.
 */
export function assertRedeemOrigin(request: Request, config: Pick<BaseCtx['config'], 'appOrigin'>): void {
  const site = fetchSite(request);
  if (site !== null && site !== 'same-origin' && site !== 'none') {
    throw httpError('not_granted', 'Cross-site requests may not change anything here.', { status: 403 });
  }
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== config.appOrigin) {
    throw httpError('not_granted', 'Cross-site requests may not change anything here.', { status: 403 });
  }
}

/** Registers `/auth/desktop` and `/auth/desktop/redeem`. */
export function desktopAuthRoutes<C extends BaseCtx>(router: Router<C>, signInPath: string): void {
  router.get(DESKTOP_SIGN_IN_PATH, async (request, ctx) => {
    const parsed = parseDesktopParams(new URL(request.url).searchParams, ctx.config);
    if (!parsed) return invalidPage(request, ctx);
    const auth = await authenticate(request, ctx);
    if (auth.principal.kind !== 'user' || auth.credential !== 'session') {
      const target = `${signInPath}?return_to=${encodeURIComponent(selfPathOf(parsed))}`;
      return redirect(target, auth.setCookie ? [auth.setCookie] : []);
    }
    const lang = pageLanguage(request);
    const w = wordsOf(lang);
    const site = pageSite(ctx);
    const account = auth.principal.email ? `${auth.principal.name} (${auth.principal.email})` : auth.principal.name;
    const body =
      `<h1>${escapeHtml(siteTitle(w.title, site.name))}</h1>` +
      `<p>${escapeHtml(w.lead(account))}</p>` +
      `<p class="note">${escapeHtml(w.note)}</p>` +
      `<form method="post" action="${DESKTOP_SIGN_IN_PATH}" style="margin-top:16px">` +
      hidden('redirect_uri', parsed.redirect.href) +
      hidden('code_challenge', parsed.codeChallenge) +
      hidden('state', parsed.state) +
      hidden('return_to', parsed.returnTo) +
      `<button type="submit">${escapeHtml(w.confirm)}</button>` +
      `<a class="button secondary" href="${escapeHtml(parsed.returnTo)}">${escapeHtml(w.inBrowser)}</a>` +
      `</form>`;
    const headers = new Headers();
    if (auth.setCookie) headers.append('set-cookie', auth.setCookie);
    const response = await htmlPage({ title: w.title, site, body, lang, headers });
    // The POST redirects 303 to Desktop's loopback listener; allow that origin in form-action.
    const csp = response.headers.get('content-security-policy') ?? '';
    response.headers.set('content-security-policy', csp.replace("form-action 'self'", `form-action 'self' ${parsed.redirect.origin}`));
    return response;
  });

  router.post(DESKTOP_SIGN_IN_PATH, async (request, ctx) => {
    assertSameOrigin(request, ctx.config);
    const text = new TextDecoder().decode(await readBody(request, DESKTOP_BODY_BYTES));
    const parsed = parseDesktopParams(new URLSearchParams(text), ctx.config);
    if (!parsed) return invalidPage(request, ctx);
    const auth = await authenticate(request, ctx);
    if (auth.principal.kind !== 'user' || auth.credential !== 'session') {
      const target = `${signInPath}?return_to=${encodeURIComponent(selfPathOf(parsed))}`;
      return redirect(target, auth.setCookie ? [auth.setCookie] : []);
    }
    const code = randomToken(32);
    const key = await sha256Hex(code);
    const record: StoredDesktopCode = {
      userId: auth.principal.id,
      codeChallenge: parsed.codeChallenge,
      redirectUri: parsed.redirect.href,
      returnTo: parsed.returnTo,
    };
    const expiresAt = new Date(ctx.now().getTime() + DESKTOP_CODE_TTL_MS).toISOString();
    await ctx.catalog.driver.run(
      'INSERT INTO plugin_kv (plugin_id, key, value, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT (plugin_id, key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at',
      [HOST_DESKTOP_AUTH_SCOPE, key, JSON.stringify(record), expiresAt],
    );
    await ctx.catalog.appendAudit({ actorKind: 'user', actorId: auth.principal.id, action: 'auth.desktop_approve' });
    const destination = `${parsed.redirect.href}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(parsed.state)}`;
    return redirect(destination, auth.setCookie ? [auth.setCookie] : []);
  });

  router.post(DESKTOP_REDEEM_PATH, async (request, ctx) => {
    assertRedeemOrigin(request, ctx.config);
    const body = await readJson<Record<string, unknown>>(request, DESKTOP_BODY_BYTES);
    const code = typeof body?.code === 'string' ? body.code : '';
    const codeVerifier = typeof body?.code_verifier === 'string' ? body.code_verifier : '';
    const redirectTarget = desktopRedirectUri(body?.redirect_uri);
    if (!CODE_RE.test(code) || !VERIFIER_RE.test(codeVerifier) || !redirectTarget) {
      throw httpError('invalid_argument', 'Send {"code", "code_verifier", "redirect_uri"}.', { status: 400 });
    }
    const key = await sha256Hex(code);
    const row = await ctx.catalog.driver.get<{ value: string; expires_at: string | null }>(
      'SELECT value, expires_at FROM plugin_kv WHERE plugin_id = ? AND key = ?',
      [HOST_DESKTOP_AUTH_SCOPE, key],
    );
    if (!row) throw httpError('unauthorized', 'The sign-in code is invalid, expired or already used.', { status: 401 });
    // Delete atomically before verifying PKCE: concurrent replays lose and wrong verifiers burn the code.
    const removed = await ctx.catalog.driver.run('DELETE FROM plugin_kv WHERE plugin_id = ? AND key = ?', [HOST_DESKTOP_AUTH_SCOPE, key]);
    if (removed.changes !== 1) throw httpError('unauthorized', 'The sign-in code is invalid, expired or already used.', { status: 401 });
    if (!row.expires_at || row.expires_at <= ctx.now().toISOString()) {
      throw httpError('unauthorized', 'The sign-in code has expired. Start again from Open Artifacts Desktop.', { status: 401 });
    }
    let record: StoredDesktopCode;
    try {
      record = JSON.parse(row.value) as StoredDesktopCode;
    } catch {
      throw httpError('unauthorized', 'The sign-in code is invalid, expired or already used.', { status: 401 });
    }
    const expectedChallenge = await pkceChallenge(codeVerifier);
    if (record.redirectUri !== redirectTarget.href || !timingSafeEqual(expectedChallenge, record.codeChallenge)) {
      throw httpError('unauthorized', 'The sign-in code verification failed.', { status: 401 });
    }
    const user = await ctx.catalog.getUser(record.userId);
    if (!user || user.disabledAt) {
      throw httpError('not_granted', 'This account is disabled. Ask the site’s admin.', { status: 403 });
    }
    const cookie = await startSession(user, request, ctx, { provider: 'desktop', subject: user.id });
    await ctx.catalog.appendAudit({ actorKind: 'user', actorId: user.id, action: 'auth.sign_in', detail: { provider: 'desktop' } });
    return json({ ok: true, returnTo: safeReturnTo(record.returnTo, ctx.config) }, { headers: { 'set-cookie': cookie } });
  });
}
