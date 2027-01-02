import type { Rectangle } from 'electron';
import { errorInfo, objectOf } from './errors.ts';
import type { LibraryClient } from './library.ts';
import type { OriginAllowlist } from './navigation.ts';
import type { Log } from './types.ts';
/**
 * The home page's thumbnails.
 *
 * Shown: the page's `<img>` asks for `oa-thumbnail://artifact/<id>?v=<stamp>`, a scheme only the window's own session
 * answers (the artifact views are in another partition and never see it); this process fetches the daemon's thumbnail
 * with the token and hands back the bytes. A type's own icon (a template's tile) comes the same way, from
 * `oa-thumbnail://type/<id>`.
 *
 * Taken: the page's store decides which artifact needs a picture (the package's own rule: it has none) and asks for it;
 * this process loads the type's preview page in a window that is never shown (offscreen rendering, its own in-memory
 * partition with no permissions, nothing loaded but that page's origin), waits until the artifact is drawn on it
 * (`shownScript`), takes a picture of the part that is the artifact (`captureRecipe`), and gives the page the JPEG to
 * save. The page then saves it with the version it was taken at. That picture stays, so a page with nothing to show gives
 * none: its card keeps the drawing of its type.
 */
import { almostEmptyPicture, areaScript, captureRecipe, flatPicture, shownScript } from '@openartifactsai/library-page/library';
import { BrowserWindow, session as electronSession, protocol } from 'electron';
import { artifactIdOf, httpish, subframeAllowed } from './navigation.ts';

export const THUMBNAIL_SCHEME = 'oa-thumbnail';
/** The picture windows' storage: nothing kept, nothing shared with the tabs. */
export const CAPTURE_PARTITION = 'open-artifacts-thumbnails';
/** The picture's width: twice a card's, for a Retina screen (as the DSH plugin takes them). */
const WIDTH = 720;
const QUALITY = 82;
const LOAD_MS = 20_000;
/** How long a loaded page has to draw its artifact. One with nothing in it never does. */
const SHOWN_MS = 10_000;
/** After it is drawn: its fonts, its images. */
const SETTLE_MS = 1_800;
/** Then two pictures this far apart have to be the same, for at most {@link STILL_MS} (a page may never hold still). */
const STILL_STEP_MS = 700;
const STILL_MS = 6_000;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Before the app is ready: the scheme is a standard, secure one (an `<img>` of a file:// page may load it). */
export function registerThumbnailScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: THUMBNAIL_SCHEME, privileges: { standard: true, secure: true } }]);
}

/** The page's address for a thumbnail. */
export const thumbnailAddress = (id: string, version: string) =>
  `${THUMBNAIL_SCHEME}://artifact/${encodeURIComponent(id)}?fit=1&v=${encodeURIComponent(version ?? '')}`;

/** A type id as an icon's address may carry it: the daemon's ids are short words of letters, digits, `-`, `_` and `.`. */
const typeIdOf = (raw: string): string | null => (/^[A-Za-z0-9][\w.-]{0,127}$/.test(raw) ? raw : null);

/** The pictures a type's icon may be, as the page shows them. */
const ICON_TYPES = /^image\/(?:svg\+xml|png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon)\b/;

/** Answers the scheme on the window's session, from the daemon (`library.thumbnail`, `library.typeIcon`). */
export function serveThumbnails(library: Pick<LibraryClient, 'thumbnail' | 'typeIcon'>, log: Log) {
  electronSession.defaultSession.protocol.handle(THUMBNAIL_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname === 'type') {
        const type = typeIdOf(decodeURIComponent(url.pathname.slice(1)));
        if (!type) return new Response('not found', { status: 404 });
        const answer = await library.typeIcon(type);
        const kind = answer.headers.get('content-type') ?? '';
        if (!answer.ok || !ICON_TYPES.test(kind)) return new Response('no icon', { status: 404 });
        return new Response(await answer.arrayBuffer(), { headers: { 'content-type': kind, 'cache-control': 'no-cache' } });
      }
      const id = url.hostname === 'artifact' ? artifactIdOf(decodeURIComponent(url.pathname.slice(1))) : null;
      if (!id) return new Response('not found', { status: 404 });
      const answer = await library.thumbnail(id, url.searchParams.get('v') ?? '');
      if (!answer.ok) return new Response('no thumbnail yet', { status: 404 });
      return new Response(await answer.arrayBuffer(), {
        headers: { 'content-type': 'image/jpeg', 'cache-control': answer.headers.get('cache-control') ?? 'no-store' },
      });
    } catch (error) {
      log(`thumbnail ${request.url}: ${errorInfo(error).message ?? error}`);
      return new Response('unavailable', { status: 502 });
    }
  });
}

/** Takes pictures, one at a time, of preview pages. `allowlist`: the views' `OriginAllowlist`, for the page's frames. */
export class Photographer {
  allowlist: OriginAllowlist;
  log: Log;
  busy: Promise<unknown> = Promise.resolve();
  windows = new Set<BrowserWindow>();
  constructor({ allowlist, log }: { allowlist: OriginAllowlist; log: Log }) {
    this.allowlist = allowlist;
    this.log = log;
    this.busy = Promise.resolve();
    this.windows = new Set();
    const ses = electronSession.fromPartition(CAPTURE_PARTITION);
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
  }

  /** A JPEG of the preview page at `url` of an artifact of `type`. */
  take(url: string, type: string) {
    const run = this.busy.then(() => this.capture(url, type));
    this.busy = run.catch(() => undefined);
    return run;
  }

  async capture(url: string, type: string) {
    if (!httpish(url)) throw new Error('not a page address');
    const origin = new URL(url).origin;
    const recipe = captureRecipe(type);
    const window = new BrowserWindow({
      show: false,
      width: recipe.width,
      height: recipe.height,
      useContentSize: true,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        offscreen: true,
        partition: CAPTURE_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        backgroundThrottling: false,
      },
    });
    this.windows.add(window);
    const contents = window.webContents;
    try {
      contents.setAudioMuted(true);
      const sameOrigin = (address: string) => {
        try {
          return new URL(address).origin === origin;
        } catch {
          return false;
        }
      };
      contents.on('will-navigate', (event) => !sameOrigin(event.url) && event.preventDefault());
      contents.on('will-redirect', (event) => event.isMainFrame !== false && !sameOrigin(event.url) && event.preventDefault());
      contents.on('will-frame-navigate', (event) => {
        if (event.isMainFrame || sameOrigin(event.url) || subframeAllowed(event.url, this.allowlist)) return;
        event.preventDefault();
      });
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-attach-webview', (event) => event.preventDefault());
      contents.setFrameRate(15);

      await Promise.race([contents.loadURL(url).catch(() => undefined), sleep(LOAD_MS)]);
      const shown = shownScript(recipe);
      const deadline = Date.now() + SHOWN_MS;
      while (!(await contents.executeJavaScript(shown).catch(() => false))) {
        if (Date.now() > deadline) throw new Error('the page shows nothing of the artifact');
        await sleep(250);
      }
      await contents.insertCSS('::-webkit-scrollbar{display:none!important}').catch(() => '');
      await contents.executeJavaScript('document.fonts.ready.then(() => true)').catch(() => null);
      await sleep(SETTLE_MS);
      const whole = recipe.find === 'null';
      // Measured only now: a board settles into place as its fonts land.
      const rect = await contents
        .executeJavaScript(areaScript(recipe.find))
        .then(captureRect)
        .catch(() => null);
      if (!rect && !whole) throw new Error('the page shows nothing of the artifact');
      const area = rect ? { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) } : undefined;

      const shoot = async () => {
        const image = await contents.capturePage(area);
        if (image.isEmpty()) throw new Error('the page gave no picture');
        return image;
      };
      let image = await shoot();
      for (const until = Date.now() + STILL_MS; Date.now() < until; ) {
        await sleep(STILL_STEP_MS);
        const next = await shoot();
        const still = next.toBitmap().equals(image.toBitmap());
        image = next;
        if (still && !flatPicture(image.toBitmap())) break;
      }
      if (flatPicture(image.toBitmap())) throw new Error('the page is one flat color');
      const size = image.getSize();
      const scaled = size.width > WIDTH ? image.resize({ width: WIDTH, quality: 'best' }) : image;
      const jpeg = new Uint8Array(scaled.toJPEG(QUALITY));
      if (whole && almostEmptyPicture(jpeg)) throw new Error('the page shows next to nothing');
      return jpeg;
    } finally {
      this.windows.delete(window);
      if (!window.isDestroyed()) window.destroy();
    }
  }

  closeAll() {
    for (const window of this.windows) if (!window.isDestroyed()) window.destroy();
    this.windows.clear();
  }
}

function captureRect(value: unknown): Rectangle | null {
  const rect = objectOf(value);
  const { x, y, width, height } = rect;
  return typeof x === 'number' && typeof y === 'number' && typeof width === 'number' && typeof height === 'number' ? { x, y, width, height } : null;
}
