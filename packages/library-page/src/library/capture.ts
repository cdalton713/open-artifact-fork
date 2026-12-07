/**
 * How each type's thumbnail is taken from its editor page, for a host's `PageHost.capture` (the DSH plugin's:
 * plugins/dsh/src/client/thumbnails.ts) and the daemon's "Use current view" in Edit details. A type without its own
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
}

/**
 * The design editor draws each artboard as a `[data-board]` element holding the board's iframe; the first artboard on
 * the canvas is the picture. The motion editor draws its stage inside `[data-video-stage]`. The slides editor draws the
 * slide it shows as the `.shadow-slide` box on its stage, without the slide list and the panels around it.
 */
const RECIPES: Record<string, CaptureRecipe> = {
  design: { width: 1280, height: 800, find: `document.querySelector('[data-board] > iframe')?.parentElement ?? null` },
  motion: { width: 1280, height: 800, find: `document.querySelector('[data-video-stage] > iframe')?.parentElement ?? null` },
  slides: { width: 1280, height: 800, find: `document.querySelector('[data-open-artifacts-stage] .shadow-slide')` },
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
