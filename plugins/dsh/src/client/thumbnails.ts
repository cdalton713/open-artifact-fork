/**
 * The page's thumbnails: a real picture of each artifact, taken from its own editor. The desktop app's right sidebar
 * Browser is an Electron `<webview>` on a lease the app's preload hands out (`dshDesktop.browser`); the page takes one
 * the same way, loads the editor in it out of sight, and takes a picture of the part of the page that is the artifact
 * (`captureRecipe` says which), without the editor's toolbars. That picture stays the artifact's thumbnail, so a page
 * with nothing of it to show gives none.
 *
 * Only the desktop app has this. Elsewhere (`dsh web`) {@link desktopBrowser} is undefined and the cards keep the drawn
 * picture of their type.
 */
import { almostEmptyPicture, areaScript, captureRecipe, flatPicture, shownScript } from '@openartifactsai/library-page/library';

/** What the app's preload exposes for a Browser guest (`window.dshDesktop.browser`). */
export interface DesktopBrowser {
  acquire(workspace: string): Promise<{ lease: string; partition: string }>;
  release(lease: string): Promise<void>;
}

/** What an Electron NativeImage offers the page: `toPNG`, `toJPEG` and `toBitmap` need a Buffer, which the page has none of. */
interface NativeImageLike {
  isEmpty(): boolean;
  toDataURL(): string;
}

interface WebviewElement extends HTMLElement {
  loadURL(url: string): Promise<void>;
  setAudioMuted(muted: boolean): void;
  insertCSS(css: string): Promise<string>;
  executeJavaScript(code: string): Promise<unknown>;
  capturePage(rect?: Rect): Promise<NativeImageLike>;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The desktop app's Browser guests, when the page runs in it. */
export function desktopBrowser(): DesktopBrowser | undefined {
  const carrier = (globalThis as { dshDesktop?: { protocolVersion?: number; browser?: DesktopBrowser } }).dshDesktop;
  return carrier?.protocolVersion === 1 ? carrier.browser : undefined;
}

/**
 * The storage the guests share. The app gives each such name its own partition for as long as it runs, so a thumbnail's
 * page shares nothing with the Browser tab a person has an artifact open in.
 */
const WORKSPACE = 'open-artifacts-thumbnails';
/** The picture's width: twice a card's, for a Retina screen. */
const WIDTH = 720;
const QUALITY = 0.82;
/** How long a page has to load. */
const LOAD_MS = 20_000;
/** How long a loaded page has to draw its artifact. One with nothing in it never does. */
const SHOWN_MS = 10_000;
/** After it is drawn: its fonts, its images. */
const SETTLE_MS = 1_800;
/** Then two pictures this far apart have to be the same, for at most {@link STILL_MS} (a page may never hold still). */
const STILL_STEP_MS = 700;
const STILL_MS = 6_000;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason as Error);
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason as Error);
      },
      { once: true },
    );
  });

/** A picture at the thumbnail's width, on a canvas. */
async function toCanvas(image: NativeImageLike): Promise<HTMLCanvasElement> {
  const picture = new Image();
  await new Promise<void>((resolve, reject) => {
    picture.onload = () => resolve();
    picture.onerror = () => reject(new Error('the picture did not decode'));
    picture.src = image.toDataURL();
  });
  const scale = Math.min(1, WIDTH / picture.naturalWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(picture.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(picture.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('no canvas to draw on');
  context.imageSmoothingQuality = 'high';
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const isFlat = (canvas: HTMLCanvasElement): boolean => flatPicture(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data);

/** The page's picture, as a JPEG. The guest has to be in the window to be drawn at all, so one pixel of it is. */
export async function captureThumbnail(browser: DesktopBrowser, url: string, type: string, signal: AbortSignal): Promise<Uint8Array> {
  const recipe = captureRecipe(type);
  const { lease, partition } = await browser.acquire(WORKSPACE);
  const guest = document.createElement('webview') as WebviewElement;
  try {
    // The attributes the app's main process checks before it lets a guest attach: the lease's name and partition.
    guest.setAttribute('name', lease);
    guest.setAttribute('partition', partition);
    guest.setAttribute('src', `about:blank#${lease}`);
    guest.setAttribute('aria-hidden', 'true');
    guest.tabIndex = -1;
    guest.style.cssText = `position:fixed;left:calc(100vw - 1px);top:0;width:${recipe.width}px;height:${recipe.height}px;opacity:.01;pointer-events:none;z-index:-1`;
    const ready = new Promise<void>((resolve) => guest.addEventListener('dom-ready', () => resolve(), { once: true }));
    document.body.append(guest);
    await Promise.race([ready, sleep(LOAD_MS, signal)]);
    guest.setAudioMuted(true);
    const loaded = new Promise<void>((resolve) => guest.addEventListener('did-stop-loading', () => resolve(), { once: true }));
    void guest.loadURL(url).catch(() => undefined);
    await Promise.race([loaded, sleep(LOAD_MS, signal)]);

    const shown = shownScript(recipe);
    const deadline = Date.now() + SHOWN_MS;
    while (!(await guest.executeJavaScript(shown).catch(() => false))) {
      if (Date.now() > deadline) throw new Error('the page shows nothing of the artifact');
      await sleep(250, signal);
    }
    await guest.insertCSS('::-webkit-scrollbar{display:none!important}').catch(() => '');
    await guest.executeJavaScript('document.fonts.ready.then(() => true)').catch(() => null);
    await sleep(SETTLE_MS, signal);
    const whole = recipe.find === 'null';
    // Measured only now: a board settles into place as its fonts land.
    const rect = (await guest.executeJavaScript(areaScript(recipe.find)).catch(() => null)) as Rect | null;
    if (rect === null && !whole) throw new Error('the page shows nothing of the artifact');
    const area = rect && { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };

    const take = async () => {
      const image = await guest.capturePage(area ?? undefined);
      if (image.isEmpty()) throw new Error('the page gave no picture');
      return image;
    };
    let image = await take();
    let canvas = await toCanvas(image);
    for (const until = Date.now() + STILL_MS; Date.now() < until; ) {
      await sleep(STILL_STEP_MS, signal);
      const next = await take();
      const still = next.toDataURL() === image.toDataURL();
      image = next;
      canvas = await toCanvas(image);
      if (still && !isFlat(canvas)) break;
    }
    if (isFlat(canvas)) throw new Error('the page is one flat color');
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY));
    if (blob === null) throw new Error('the picture did not encode');
    const jpeg = new Uint8Array(await blob.arrayBuffer());
    if (whole && almostEmptyPicture(jpeg)) throw new Error('the page shows next to nothing');
    return jpeg;
  } finally {
    guest.remove();
    await browser.release(lease).catch(() => undefined);
  }
}
