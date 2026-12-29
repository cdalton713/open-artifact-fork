/**
 * How each type's thumbnail is taken from its editor page, for a host's `PageHost.capture` (the DSH plugin's:
 * plugins/dsh/src/client/thumbnails.ts) and the daemon's Take screenshot (Edit thumbnail). A type without its own
 * recipe is taken whole, at 1280×800. How a type looks on the page (colors, icon, drawing) is in ../look.tsx.
 */

/** How a type's thumbnail is taken from its editor page. */
export interface CaptureRecipe {
  /** The viewport the editor is loaded at, CSS pixels. */
  width: number;
  height: number;
  /**
   * An expression run in the editor's page: the element that is the artifact, or a `{ x, y, width, height }` area.
   * Null until it has drawn; the whole page is taken if it never does.
   */
  find: string;
  /**
   * An expression run in the editor's page, for a type taken whole: truthy once something of the artifact itself is
   * drawn, not only the editor around it (an artifact with nothing in it yet never is). Absent where {@link find} says
   * so already, and for a type the library knows nothing of.
   */
  shown?: string;
}

/**
 * The design editor draws each artboard as a `[data-board]` element holding the board's iframe; a chosen thumbnail is
 * drawn alone for the capture, falling back to the first artboard when none is set. The motion editor draws its stage inside `[data-video-stage]`, which says while the film
 * is loading, or holds a thumbnail frame of its own that is not on the stage yet (`data-thumbnail-frame`): the recipe
 * waits for it, and asks the editor to move to that frame. The slides editor draws the
 * slide it shows as the `.shadow-slide` box on its stage, without the slide list and the panels around it.
 */
const DESIGN_COVER = `(() => {
  const canvas = document.querySelector('[data-design-cover]');
  if (!canvas) return document.querySelector('[data-board] > iframe')?.parentElement ?? null;
  if (canvas.dataset.designCover === 'ready') return canvas;
  canvas.dispatchEvent(new CustomEvent('showthumbnailframe'));
  return null;
})()`;

const MOTION_STAGE = `(() => {
  const stage = document.querySelector('[data-video-stage] > iframe')?.parentElement ?? null;
  const frame = stage?.getAttribute('data-thumbnail-frame');
  if (frame === 'ready') stage.dispatchEvent(new CustomEvent('showthumbnailframe'));
  return frame === 'wait' || frame === 'ready' ? null : stage;
})()`;

/** A type taken whole once `shown` says its artifact is there. */
const whole = (shown: string): CaptureRecipe => ({ width: 1280, height: 800, find: 'null', shown });

const RECIPES: Record<string, CaptureRecipe> = {
  design: { width: 1280, height: 800, find: DESIGN_COVER },
  motion: { width: 1280, height: 800, find: MOTION_STAGE },
  slides: { width: 1280, height: 800, find: `document.querySelector('[data-open-artifacts-stage] .shadow-slide')` },
  // The open tab's text, or something in it that is not text (the editor's own `<img>` around a cursor aside).
  docs: whole(`(() => {
    const text = document.querySelector('.doc-text');
    return !!text && (text.textContent.trim() !== '' || !!text.querySelector('img:not(.ProseMirror-separator), iframe, video, canvas, table'));
  })()`),
  sheets: whole(`!!document.querySelector('.sheet-placed-view') || [...document.querySelectorAll('[role=gridcell]')].some((cell) => cell.textContent.trim() !== '')`),
  whiteboard: whole(`!document.querySelector('[data-wb-veil]') && !!document.querySelector('.wb-elements [data-wb-id]')`),
  data: whole(`(() => {
    const page = document.querySelector('[data-dash-content]');
    return !!page && !page.querySelector('.dash-empty, [aria-busy=true]') && (page.innerText.trim() !== '' || !!page.querySelector('svg, canvas, img'));
  })()`),
  'design-system': whole(`!!document.querySelector('[data-system-main]') && !document.querySelector('[data-system-welcome]')`),
  // The page itself is on another origin: what can be seen from here is that its shell has shown it.
  page: whole(`document.documentElement.dataset.openArtifactsShell === 'revealed'`),
};

/** The thumbnail recipe of a type; the whole page at 1280×800 for one without its own. */
export function captureRecipe(id: string): CaptureRecipe {
  return RECIPES[id] ?? { width: 1280, height: 800, find: 'null' };
}

/**
 * An expression for the editor's page that gives the area `find` names, in the page's CSS pixels and cut to the
 * window, or `null` while it is not there (or too small to be the artifact yet). `find` is tried on the page, then on
 * each same-origin frame in it (a page host draws the editor in one), as if that frame's document were the page's.
 */
export function areaScript(find: string): string {
  return `(() => {
    const look = (document) => ${find};
    let found = look(document), dx = 0, dy = 0;
    for (const frame of found ? [] : document.querySelectorAll('iframe')) {
      let inner = null;
      try { inner = frame.contentDocument; } catch {}
      found = inner ? look(inner) : null;
      if (!found) continue;
      const at = frame.getBoundingClientRect();
      dx = at.x + frame.clientLeft;
      dy = at.y + frame.clientTop;
      break;
    }
    if (!found) return null;
    const r = found.getBoundingClientRect ? found.getBoundingClientRect() : found;
    if (r.width < 80 || r.height < 60) return null;
    const x = Math.max(0, r.x + dx), y = Math.max(0, r.y + dy);
    return { x, y, width: Math.min(r.width, innerWidth - x), height: Math.min(r.height, innerHeight - y) };
  })()`;
}

/**
 * An expression for the editor's page: whether the artifact is there to take a picture of ({@link CaptureRecipe.shown},
 * or its area found), on the page or in a same-origin frame of it. True at once for a type without a recipe.
 */
export function shownScript(recipe: CaptureRecipe): string {
  if (recipe.find !== 'null') return `${areaScript(recipe.find)} !== null`;
  if (!recipe.shown) return 'true';
  return `(() => {
    const look = (document) => !!(${recipe.shown});
    if (look(document)) return true;
    for (const frame of document.querySelectorAll('iframe')) {
      try {
        if (frame.contentDocument && look(frame.contentDocument)) return true;
      } catch {}
    }
    return false;
  })()`;
}

/** Every how many pixels {@link flatPicture} looks: a prime, so that no width has it look at one column only. */
const FLAT_STEP = 97;

/** Whether a picture's pixels (4 bytes each, row by row) are one color, as those of a page that had not drawn yet. */
export function flatPicture(pixels: ArrayLike<number>): boolean {
  for (let i = FLAT_STEP * 4; i + 2 < pixels.length; i += FLAT_STEP * 4) {
    for (let channel = 0; channel < 3; channel++) if (Math.abs(pixels[i + channel]! - pixels[channel]!) > 3) return false;
  }
  return true;
}

/**
 * Bytes per pixel below which a JPEG shows next to nothing. Of 308 thumbnails of real artifacts, those below it were a
 * page still loading, one that failed to open or one with nothing in it yet, and two pages of a single line; every
 * other one was above it.
 */
const EMPTY_BYTES_PER_PIXEL = 0.025;

/** A JPEG's size in pixels, from its frame header; null when it has none that can be read. */
function jpegSize(jpeg: Uint8Array): { width: number; height: number } | null {
  let at = 2;
  while (at + 8 < jpeg.length && jpeg[at] === 0xff) {
    const marker = jpeg[at + 1]!;
    // SOF0 to SOF15, without the three markers in that range that are not frames (DHT, JPG, DAC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: jpeg[at + 5]! * 256 + jpeg[at + 6]!, width: jpeg[at + 7]! * 256 + jpeg[at + 8]! };
    }
    at += 2 + jpeg[at + 2]! * 256 + jpeg[at + 3]!;
  }
  return null;
}

/**
 * Whether a JPEG of a page shows next to nothing (one flat color, a spinner, a line of words on an empty page): such a
 * picture compresses to almost no bytes for its size. False for one whose size cannot be read.
 */
export function almostEmptyPicture(jpeg: Uint8Array): boolean {
  const size = jpegSize(jpeg);
  return size !== null && jpeg.length < size.width * size.height * EMPTY_BYTES_PER_PIXEL;
}
