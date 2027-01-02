/**
 * A design preview (`#preview-<name>`) on a phone's home screen: opened from its icon it takes the whole screen, with no
 * browser bars, as the app it pictures would.
 *
 * Only a site's Shell opened at a preview, on its own, says so in its `<head>`. Every other page is left as it is: its
 * bar and its editor do not keep clear of a phone's notch and home bar. The name form of an invitation says the same in
 * a script of its own (`HOME_SCREEN_SCRIPT` in the host's `core/app/share.ts`): keep the two alike.
 *
 * What an iPhone needs, each found missing on one (iOS 27.2):
 *
 * - `viewport-fit=cover` and the `apple-mobile-web-app-*` tags: the page reaches under the status bar.
 * - A manifest, `standalone`, whose scope is the whole site: without it an icon made at the invitation (`/s/…`) shows
 *   the browser's bars again as soon as it leads to the artifact (`/a/…`).
 * - Its start is the invitation, at the screen the preview opened at: an app on the home screen has cookies of its own, so a guest who
 *   joined in the browser is nobody there, and the artifact's own address asks them to sign in.
 * - {@link HOME_SCREEN_ATTRIBUTE}: `index.html` makes the page `100vh` tall there. In such an app `100%` and `100dvh`
 *   stop short of the bottom edge by the status bar's height; in a browser `100vh` reaches under its toolbar.
 *
 * `preboot.ts` runs {@link homeScreen} before the bundle. The manifest is not there yet: Safari keeps the first one it
 * reads for as long as the page is open, whatever is written later, so the app adds it once, when it knows the
 * invitation ({@link homeScreenStart}). No imports but types: the build inlines this file into the page with the
 * pre-boot script.
 */

import type { ShareView, ShellBoot } from '@openartifactsai/protocol';

/** On `<html>` while the page is such a preview. */
export const HOME_SCREEN_ATTRIBUTE = 'data-oa-home-screen';

/** `DESIGN_PREVIEW_FRAGMENT` of the protocol, spelled out: this file imports no values. */
const PREVIEW = /^#preview-[^=&#\s]{1,400}$/;

/** Adds the tags, at a preview on a site that no other page frames; the manifest comes with {@link homeScreenStart}. */
export function homeScreen(win: Window, boot: ShellBoot | null | undefined): void {
  if (!boot?.cloud || boot.type !== 'design' || win.parent !== win || !PREVIEW.test(win.location.hash)) return;
  const doc = win.document;
  const viewport = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (viewport) viewport.content += ', viewport-fit=cover';
  const meta = (name: string, content: string): void => doc.head.append(Object.assign(doc.createElement('meta'), { name, content }));
  meta('apple-mobile-web-app-capable', 'yes');
  meta('apple-mobile-web-app-status-bar-style', 'black-translucent');
  doc.documentElement.setAttribute(HOME_SCREEN_ATTRIBUTE, '');
}

/**
 * Links the site-wide / Library Web App Manifest (`/manifest.webmanifest`) for every top-level Shell page that is not
 * a `#preview-` home-screen preview (Safari keeps the first manifest it reads, so previews keep their own `data:`
 * manifest alone) and not served by a standalone type server without an app origin.
 *
 * Not in WebKit (Safari, and every browser on an iPhone): there Add to Home Screen and Add to Dock are how a person
 * keeps the page in front of them, and with this manifest the icon would open the library at `/`, which asks a viewer
 * of one artifact to sign in. Without one it opens the artifact. The library's own page has the manifest everywhere.
 */
export function appManifest(win: Window, boot: ShellBoot | null | undefined): void {
  const doc = win.document;
  if (!doc?.head || typeof doc.createElement !== 'function') return;
  if (win.parent !== win || doc.documentElement?.hasAttribute?.(HOME_SCREEN_ATTRIBUTE) || boot?.typeServer) return;
  if (/Apple Computer/.test(win.navigator?.vendor ?? '')) return;
  if (typeof doc.querySelector === 'function' && doc.querySelector('link[rel="manifest"]')) return;
  doc.head.append(Object.assign(doc.createElement('link'), { rel: 'manifest', href: '/manifest.webmanifest', crossOrigin: 'use-credentials' }));
}

/**
 * Adds the manifest, at a page {@link homeScreen} tagged: the icon opens `invitation` (or this address, when there is
 * none) at the screen shown. Call it once. It is a `data:` address, so the addresses in it are whole ones.
 */
export function homeScreenStart(win: Window, title: string, invitation: string | null): void {
  const doc = win.document;
  if (!doc.documentElement.hasAttribute(HOME_SCREEN_ATTRIBUTE)) return;
  const { origin, pathname, search, hash } = win.location;
  const json = JSON.stringify({ name: title, display: 'standalone', scope: `${origin}/`, start_url: (invitation ?? origin + pathname + search) + hash });
  doc.head.append(Object.assign(doc.createElement('link'), { rel: 'manifest', href: `data:application/manifest+json,${encodeURIComponent(json)}` }));
}

/**
 * The invitation the icon opens at: the narrowest one the viewer may pass on, as a preview is for viewing. `null` where
 * the artifact's own address does: open to everyone, or to nobody by link.
 */
export function homeScreenInvitation(view: Pick<ShareView, 'links' | 'cloud'>): string | null {
  if (view.cloud?.access !== 'link') return null;
  for (const role of ['viewer', 'commenter', 'editor'] as const) {
    const link = view.links[role];
    if (link?.on && link.url) return link.url;
  }
  return null;
}
