/**
 * Registers the app-origin Service Worker (`/sw.js`) on top-level secure browser tabs.
 *
 * Skipped inside frames (embedded artifacts, sidebar Library embeds), Electron desktop windows, insecure LAN HTTP
 * pages, and standalone type-server shells where no app-origin `/sw.js` exists.
 */

import { PWA_SW_PATH } from '@openartifactsai/protocol';

export interface PwaRegistrationOptions {
  /** Skip registration (e.g. a standalone type server without the daemon or cloud host). */
  disabled?: boolean;
}

/** Whether `win` should register the app-origin Service Worker. */
export function shouldRegisterServiceWorker(
  win: Pick<Window, 'isSecureContext' | 'parent' | 'navigator'> | undefined,
  options: PwaRegistrationOptions = {},
): boolean {
  if (options.disabled || !win) return false;
  if (!win.isSecureContext) return false;
  try {
    if (win.parent !== win) return false;
  } catch {
    return false;
  }
  const nav = win.navigator;
  if (!nav || !('serviceWorker' in nav) || !nav.serviceWorker) return false;
  if (/\bElectron\//i.test(nav.userAgent ?? '')) return false;
  return true;
}

/** Registers `/sw.js` once the page finishes loading; never throws or blocks startup. */
export function registerPwaServiceWorker(options: PwaRegistrationOptions = {}): void {
  if (typeof window === 'undefined' || !shouldRegisterServiceWorker(window, options)) return;
  const start = (): void => {
    void window.navigator.serviceWorker.register(PWA_SW_PATH, { scope: '/', updateViaCache: 'none' }).catch(() => undefined);
  };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}
