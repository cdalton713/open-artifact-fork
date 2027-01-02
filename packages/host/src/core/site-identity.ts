/**
 * The site's own name and icon on its pages (`OA_SITE_NAME`, `OA_SITE_ICON`), so that a browser tab of the site reads
 * as that site:
 *
 * - The name ({@link pageSiteName}): the plugins' brand name, else `OA_SITE_NAME`. The home page is titled with it;
 *   the host's own small pages (sign-in, linking a computer, sharing, no access, errors) and a type's page follow
 *   their title with it ("Sign in · Acme"); an artifact's page keeps the artifact's title, and an untitled artifact's
 *   tab shows the site's name. With neither set, every page keeps its own title. (The discovery document's name falls
 *   back to the app origin's host instead: `siteNameOf`.) Only titles use it: the Shell's top bar shows the brand alone.
 * - The icon: every page of the app origin declares it ({@link withSiteIcon}, `htmlPage`), and `/favicon.ico` sends
 *   there ({@link answerFavicon}), answered ahead of the plugins and the sign-in check, like the discovery document.
 *   Pages on an artifact's content origin are untouched.
 */

import { isSvgIconUrl, PWA_MANIFEST_PATH, PWA_SW_CSP, PWA_SW_PATH, serviceWorkerScript, webAppManifest } from '@openartifactsai/protocol';
import { escapeHtml, type PageSite } from './auth/pages.ts';
import type { BaseCtx } from './http.ts';
import { siteUi } from './plugins/hooks.ts';
import type { HostConfig } from './types.ts';

/** The site's name in its pages' titles: the plugins' brand name, else `OA_SITE_NAME`; undefined without either. */
export function pageSiteName(ctx: Pick<BaseCtx, 'plugins' | 'config'>): string | undefined {
  return siteUi(ctx)?.brand?.name || ctx.config.siteName || undefined;
}

/** The site's name and icon for one of the host's small pages (`htmlPage`'s `site`). */
export function pageSite(ctx: Pick<BaseCtx, 'plugins' | 'config'>): PageSite {
  const name = pageSiteName(ctx);
  return { ...(name ? { name } : {}), ...(ctx.config.siteIcon ? { icon: ctx.config.siteIcon } : {}) };
}

/** A `<link rel="icon">` (or `rel="shortcut icon"`) of a page. */
const ICON_LINK = /<link\b[^>]*\brel\s*=\s*["']?(?:shortcut\s+)?icon\b[^>]*>/i;
/** A `<link rel="apple-touch-icon">` of a page. */
const APPLE_TOUCH_ICON_LINK = /<link\b[^>]*\brel\s*=\s*["']?apple-touch-icon\b[^>]*>/i;

/**
 * A built page (the Shell, the home page) declaring `icon` as its tab's icon: in place of the icon it declares (the
 * Shell's blank one), else at the end of its `<head>`. Also updates an existing `apple-touch-icon` when `icon` is a
 * raster image (iOS ignores SVG touch icons). Unchanged without an icon. Scripts are not touched, so their hashes in
 * the page's CSP stay the same.
 */
export function withSiteIcon(html: string, icon: string | undefined): string {
  if (!icon) return html;
  const escaped = escapeHtml(icon);
  const tag = `<link rel="icon" href="${escaped}">`;
  let out = ICON_LINK.test(html)
    ? html.replace(ICON_LINK, () => tag)
    : /<\/head>/i.test(html)
      ? html.replace(/<\/head>/i, () => `${tag}</head>`)
      : html;
  if (!isSvgIconUrl(icon) && APPLE_TOUCH_ICON_LINK.test(out)) {
    out = out.replace(APPLE_TOUCH_ICON_LINK, () => `<link rel="apple-touch-icon" href="${escaped}">`);
  }
  return out;
}

/** A built page with `title` as its `<title>` (plain text, escaped here), before its script sets one. */
export function withTitle(html: string, title: string): string {
  return html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapeHtml(title)}</title>`);
}

/** The path browsers ask for a site's icon at when a page declares none. */
export const FAVICON_PATH = '/favicon.ico';

/** How long a browser may keep the answer: as long as the discovery document, so a changed icon shows within minutes. */
const FAVICON_MAX_AGE_SECONDS = 300;

/**
 * The app origin's answer to `GET`/`HEAD /favicon.ico`: a redirect to `OA_SITE_ICON`, else a 404 (no icon here). Null
 * for any other request, which the app's routes answer as before.
 */
export function answerFavicon(request: Request, config: Pick<HostConfig, 'siteIcon'>): Response | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  if (new URL(request.url).pathname !== FAVICON_PATH) return null;
  const headers = new Headers({ 'cache-control': `public, max-age=${FAVICON_MAX_AGE_SECONDS}` });
  if (!config.siteIcon) return new Response(null, { status: 404, headers });
  headers.set('location', config.siteIcon);
  return new Response(null, { status: 302, headers });
}

/**
 * The app origin's answer to `GET`/`HEAD /manifest.webmanifest`: public, cookie-free Web App Manifest carrying the
 * site's name and icons. Null for any other request.
 */
export function answerManifest(request: Request, ctx: Pick<BaseCtx, 'config' | 'plugins'>): Response | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  if (new URL(request.url).pathname !== PWA_MANIFEST_PATH) return null;
  const body = JSON.stringify(webAppManifest({ name: pageSiteName(ctx), siteIcon: ctx.config.siteIcon }));
  return new Response(request.method === 'HEAD' ? null : body, {
    status: 200,
    headers: {
      'content-type': 'application/manifest+json; charset=utf-8',
      'cache-control': `public, max-age=${FAVICON_MAX_AGE_SECONDS}`,
    },
  });
}

/**
 * The app origin's answer to `GET`/`HEAD /sw.js`: public, cookie-free Service Worker script stamped with the host
 * version and served `no-cache` so upgrades activate cleanly. Null for any other request.
 */
export function answerServiceWorker(request: Request, version: string): Response | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  if (new URL(request.url).pathname !== PWA_SW_PATH) return null;
  const body = serviceWorkerScript(version);
  return new Response(request.method === 'HEAD' ? null : body, {
    status: 200,
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-cache',
      'service-worker-allowed': '/',
      'content-security-policy': PWA_SW_CSP,
    },
  });
}
