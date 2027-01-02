/**
 * Signing Desktop's sites partition (`SERVER_PARTITION`) into a connected site whose sign-in redirects off-site
 * (external OAuth, OIDC, or plugin SSO).
 *
 * Two-tier strategy:
 * 1. **System-browser PKCE handoff** (preferred, when `GET /api/open-artifacts.auth.me` advertises `desktopSignInUrl`):
 *    starts a short-lived loopback callback server (`http://127.0.0.1:<port>/callback`), opens `/auth/desktop?...` in
 *    the system browser so the person can use their existing browser session / Google OAuth / Passkeys, then redeems
 *    the single-use code via `POST /auth/desktop/redeem` inside `SERVER_PARTITION`'s network session so the session
 *    cookie lands directly in Desktop.
 * 2. **Fallback Desktop sign-in popup** (for older sites that do not advertise `desktopSignInUrl`):
 *    opens an isolated, sandboxed `BrowserWindow` in `SERVER_PARTITION` (no preload, no daemon channel, blocks local
 *    daemon/loopback pages) at `/auth/<provider>/start`, follows the off-site sign-in until it returns to the site's
 *    origin outside `/auth/*`, closes the popup, and reloads the waiting tab(s).
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { BrowserWindow, nativeTheme, session as electronSession } from 'electron';
import { guardSubframes, SERVER_PARTITION } from './artifact-view.ts';
import { errorInfo } from './errors.ts';
import {
  buildDesktopAuthUrl,
  desktopSignInEndpoint,
  popupNavigationAllowed,
  popupSignInDone,
  serverSubframeAllowed,
  type OriginAllowlist,
  type SiteSignIn,
} from './navigation.ts';
import type { Log } from './types.ts';

/** How long a pending browser handoff waits for its loopback callback before closing, ms. */
const HANDOFF_TTL_MS = 10 * 60_000;
/** Timeout for probing `/api/open-artifacts.auth.me`, ms. */
const PROBE_TIMEOUT_MS = 4_000;
/** Timeout for redeeming a single-use code at `/auth/desktop/redeem`, ms. */
const REDEEM_TIMEOUT_MS = 10_000;

interface PendingBrowserHandoff {
  kind: 'browser';
  origin: string;
  browserUrl: string;
  server: Server;
  timer: ReturnType<typeof setTimeout>;
  waiters: Set<(returnTo?: string) => void>;
}

interface PendingPopupSignIn {
  kind: 'popup';
  origin: string;
  popup: BrowserWindow;
  waiters: Set<(returnTo?: string) => void>;
}

interface PendingProbe {
  kind: 'probing';
  origin: string;
  cancelled: boolean;
  waiters: Set<(returnTo?: string) => void>;
}

type PendingSignIn = PendingProbe | PendingBrowserHandoff | PendingPopupSignIn;

export interface SiteAuthOptions {
  window: BrowserWindow;
  allowlist: OriginAllowlist;
  openExternal: (url: string) => void;
  /** Called once `SERVER_PARTITION` has acquired a session for `origin` (for reloading other signed-out tabs). */
  onOriginSignedIn?: (origin: string) => void;
  log: Log;
  testMode?: boolean;
}

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function callbackHtml(req: IncomingMessage, ok: boolean): string {
  const zh = /^zh\b/i.test(String(req.headers['accept-language'] ?? ''));
  const title = ok
    ? zh ? '已登录 Open Artifacts Desktop' : 'Signed in to Open Artifacts Desktop'
    : zh ? '无法完成登录' : 'Sign-in could not be completed';
  const body = ok
    ? zh
      ? '你已成功登录，可以关闭此标签页并返回 Open Artifacts Desktop。'
      : 'You are signed in. You can close this tab and return to Open Artifacts Desktop.'
    : zh
      ? '登录凭据无效或已过期，请返回 Open Artifacts Desktop 重试。'
      : 'The sign-in code was invalid or expired. Return to Open Artifacts Desktop and try again.';
  return (
    `<!doctype html><html lang="${zh ? 'zh' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${title}</title><style>` +
    `:root{color-scheme:light dark;--bg:#f7f6f3;--card:#fff;--fg:#1f1e1d;--muted:#6b6a66;--line:#e3e1dc}` +
    `@media(prefers-color-scheme:dark){:root{--bg:#1f1e1d;--card:#2a2927;--fg:#f2f1ee;--muted:#a8a6a0;--line:#3a3936}}` +
    `body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;padding:16px}` +
    `main{width:min(420px,100%);background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px}` +
    `h1{font-size:20px;margin:0 0 8px}p{margin:0;color:var(--muted)}` +
    `</style></head><body><main><h1>${title}</h1><p>${body}</p></main></body></html>`
  );
}

function sendCallbackPage(req: IncomingMessage, res: ServerResponse, status: number, ok: boolean) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  });
  res.end(callbackHtml(req, ok));
}

export class SiteAuth {
  private readonly window: BrowserWindow;
  private readonly allowlist: OriginAllowlist;
  private readonly openExternal: (url: string) => void;
  private readonly onOriginSignedIn?: (origin: string) => void;
  private readonly log: Log;
  private readonly testMode: boolean;
  private readonly pending = new Map<string, PendingSignIn>();
  private closed = false;

  constructor({ window, allowlist, openExternal, onOriginSignedIn, log, testMode = false }: SiteAuthOptions) {
    this.window = window;
    this.allowlist = allowlist;
    this.openExternal = openExternal;
    this.onOriginSignedIn = onOriginSignedIn;
    this.log = log;
    this.testMode = testMode;
  }

  /**
   * Starts (or joins) an external sign-in flow for `signIn.origin`.
   * `manual`: true when the person clicked a sign-in button on an already-loaded sign-in page (re-opens/focuses).
   */
  start(signIn: SiteSignIn, { manual, onSignedIn }: { manual: boolean; onSignedIn: (returnTo?: string) => void }) {
    if (this.closed || !this.allowlist.serverOf(signIn.origin)) return;
    const existing = this.pending.get(signIn.origin);
    if (existing) {
      existing.waiters.add(onSignedIn);
      if (manual) {
        if (existing.kind === 'browser') this.openExternal(existing.browserUrl);
        else if (existing.kind === 'popup' && !existing.popup.isDestroyed() && !this.testMode) {
          existing.popup.show();
          existing.popup.focus();
        }
      }
      return;
    }

    const waiters = new Set<(returnTo?: string) => void>([onSignedIn]);
    const probe: PendingProbe = { kind: 'probing', origin: signIn.origin, cancelled: false, waiters };
    this.pending.set(signIn.origin, probe);

    void this.probeAndBegin(signIn, probe);
  }

  private async probeAndBegin(signIn: SiteSignIn, probe: PendingProbe) {
    const endpoint = await this.probeDesktopEndpoint(signIn.origin);
    if (this.closed || probe.cancelled || this.pending.get(signIn.origin) !== probe) return;
    if (endpoint) {
      await this.startBrowserHandoff(signIn, endpoint, probe.waiters);
    } else {
      this.startPopup(signIn, probe.waiters);
    }
  }

  /** Checks `GET <origin>/api/open-artifacts.auth.me` (cookie-free) for `desktopSignInUrl`. */
  private async probeDesktopEndpoint(origin: string): Promise<string | null> {
    try {
      const serverSession = electronSession.fromPartition(SERVER_PARTITION);
      const response = await serverSession.fetch(`${origin}/api/open-artifacts.auth.me`, {
        method: 'GET',
        credentials: 'omit',
        redirect: 'manual',
        cache: 'no-store',
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      const body = (await response.json().catch(() => null)) as unknown;
      return desktopSignInEndpoint(origin, body);
    } catch (error) {
      this.log(`site auth probe ${origin}: ${errorInfo(error).message ?? error}`);
      return null;
    }
  }

  private async startBrowserHandoff(signIn: SiteSignIn, endpoint: string, waiters: Set<(returnTo?: string) => void>) {
    const { verifier, challenge } = pkcePair();
    const state = randomBytes(24).toString('base64url');
    let settled = false;

    const cleanup = (entry?: PendingBrowserHandoff) => {
      if (entry) {
        clearTimeout(entry.timer);
        if (this.pending.get(signIn.origin) === entry) this.pending.delete(signIn.origin);
      } else {
        const cur = this.pending.get(signIn.origin);
        if (cur?.kind === 'browser') {
          clearTimeout(cur.timer);
          this.pending.delete(signIn.origin);
        }
      }
      server.close();
    };

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204).end();
        return;
      }
      if (req.method !== 'GET' || url.pathname !== '/callback') {
        sendCallbackPage(req, res, 404, false);
        return;
      }
      const code = url.searchParams.get('code') ?? '';
      const returnedState = url.searchParams.get('state') ?? '';
      if (settled || !code || !returnedState || !safeEqual(returnedState, state)) {
        sendCallbackPage(req, res, 400, false);
        return;
      }
      settled = true;
      void this.redeemCode(signIn.origin, { code, codeVerifier: verifier, redirectUri })
        .then((result) => {
          cleanup();
          if (!result.ok) {
            this.log(`site auth redeem ${signIn.origin}: failed (${result.reason})`);
            sendCallbackPage(req, res, 400, false);
            return;
          }
          this.log(`site auth ${signIn.origin}: signed in via browser handoff`);
          sendCallbackPage(req, res, 200, true);
          this.notifySignedIn(signIn.origin, waiters, result.returnTo);
        })
        .catch((error: unknown) => {
          cleanup();
          this.log(`site auth redeem ${signIn.origin}: ${errorInfo(error).message ?? error}`);
          sendCallbackPage(req, res, 500, false);
        });
    });

    let redirectUri = '';
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      const address = server.address();
      if (!address || typeof address !== 'object') throw new Error('no loopback port');
      redirectUri = `http://127.0.0.1:${address.port}/callback`;
    } catch (error) {
      this.log(`site auth loopback ${signIn.origin}: ${errorInfo(error).message ?? error}`);
      server.close();
      this.startPopup(signIn, waiters);
      return;
    }

    if (this.closed) {
      server.close();
      return;
    }

    const browserUrl = buildDesktopAuthUrl(endpoint, {
      redirectUri,
      codeChallenge: challenge,
      state,
      returnTo: signIn.returnTo,
    });
    const entry: PendingBrowserHandoff = {
      kind: 'browser',
      origin: signIn.origin,
      browserUrl,
      server,
      timer: setTimeout(() => {
        if (!settled) {
          settled = true;
          this.log(`site auth ${signIn.origin}: timed out waiting for browser callback`);
          cleanup(entry);
        }
      }, HANDOFF_TTL_MS),
      waiters,
    };
    entry.timer.unref?.();
    this.pending.set(signIn.origin, entry);
    this.openExternal(browserUrl);
  }

  private async redeemCode(
    origin: string,
    { code, codeVerifier, redirectUri }: { code: string; codeVerifier: string; redirectUri: string },
  ): Promise<{ ok: true; returnTo?: string } | { ok: false; reason: string }> {
    const serverSession = electronSession.fromPartition(SERVER_PARTITION);
    const response = await serverSession.fetch(`${origin}/auth/desktop/redeem`, {
      method: 'POST',
      credentials: 'include',
      redirect: 'manual',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: codeVerifier, redirect_uri: redirectUri }),
      signal: AbortSignal.timeout(REDEEM_TIMEOUT_MS),
    });
    if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
    const body = (await response.json().catch(() => null)) as { ok?: unknown; returnTo?: unknown } | null;
    if (body?.ok !== true) return { ok: false, reason: 'unexpected response body' };
    return { ok: true, ...(typeof body.returnTo === 'string' ? { returnTo: body.returnTo } : {}) };
  }

  private startPopup(signIn: SiteSignIn, waiters: Set<(returnTo?: string) => void>) {
    if (this.closed) return;
    const popup = new BrowserWindow({
      parent: this.window.isDestroyed() ? undefined : this.window,
      width: 520,
      height: 680,
      show: !this.testMode,
      autoHideMenuBar: true,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#18181b' : '#ffffff',
      webPreferences: {
        partition: SERVER_PARTITION,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webviewTag: false,
        spellcheck: false,
      },
    });
    const entry: PendingPopupSignIn = { kind: 'popup', origin: signIn.origin, popup, waiters };
    this.pending.set(signIn.origin, entry);

    const contents = popup.webContents;
    // Drop the Electron token from UA so strict IdPs do not reject an embedded sign-in popup.
    const ua = contents.getUserAgent().replace(/\s*Electron\/\S+/i, '');
    if (ua) contents.setUserAgent(ua);

    let leftSite = false;
    let done = false;

    const noteHop = (url: string) => {
      try {
        const parsed = new URL(url);
        if (parsed.origin !== signIn.origin || /^\/auth\/[^/]+\/callback$/.test(parsed.pathname)) leftSite = true;
      } catch {
        /* ignore */
      }
    };

    const guardTop = (event: Electron.Event, url: string) => {
      if (!popupNavigationAllowed(url, signIn.origin, this.allowlist)) {
        event.preventDefault();
        this.log(`blocked sign-in popup navigation to ${url}`);
        return;
      }
      noteHop(url);
    };

    contents.on('will-navigate', (event) => guardTop(event, event.url));
    contents.on('will-redirect', (event) => {
      if (event.isMainFrame) guardTop(event, event.url);
    });
    contents.on('did-redirect-navigation', (event) => {
      if (event.isMainFrame) noteHop(event.url);
    });
    guardSubframes(contents, (url) => serverSubframeAllowed(url, this.allowlist), this.log);
    contents.setWindowOpenHandler(({ url }) => {
      if (popupNavigationAllowed(url, signIn.origin, this.allowlist)) {
        noteHop(url);
        void contents.loadURL(url).catch(() => {});
      } else {
        this.log(`blocked sign-in popup window to ${url}`);
      }
      return { action: 'deny' };
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());

    contents.on('did-navigate', (_event, url) => {
      if (done) return;
      noteHop(url);
      if (!leftSite) return;
      const landed = popupSignInDone(url, signIn.origin);
      if (!landed) return;
      done = true;
      this.log(`site auth ${signIn.origin}: signed in via popup`);
      if (this.pending.get(signIn.origin) === entry) this.pending.delete(signIn.origin);
      if (!popup.isDestroyed()) popup.close();
      this.notifySignedIn(signIn.origin, waiters, landed);
    });

    popup.on('closed', () => {
      if (this.pending.get(signIn.origin) === entry) this.pending.delete(signIn.origin);
    });

    this.log(`site auth ${signIn.origin}: opening fallback sign-in window`);
    void contents.loadURL(signIn.start).catch((error: unknown) => {
      this.log(`site auth popup ${signIn.origin}: ${errorInfo(error).message ?? error}`);
    });
  }

  private notifySignedIn(origin: string, waiters: Set<(returnTo?: string) => void>, returnTo?: string) {
    if (!this.testMode && !this.window.isDestroyed()) {
      if (this.window.isMinimized()) this.window.restore();
      this.window.show();
      this.window.focus();
    }
    for (const waiter of waiters) {
      try {
        waiter(returnTo);
      } catch (error) {
        this.log(`site auth reload ${origin}: ${errorInfo(error).message ?? error}`);
      }
    }
    waiters.clear();
    this.onOriginSignedIn?.(origin);
  }

  close() {
    this.closed = true;
    for (const entry of this.pending.values()) {
      if (entry.kind === 'probing') entry.cancelled = true;
      else if (entry.kind === 'browser') {
        clearTimeout(entry.timer);
        entry.server.close();
      } else if (entry.kind === 'popup' && !entry.popup.isDestroyed()) {
        entry.popup.destroy();
      }
    }
    this.pending.clear();
  }
}
