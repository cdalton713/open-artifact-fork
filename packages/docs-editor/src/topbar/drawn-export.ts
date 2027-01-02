/**
 * Diagrams and formulas drawn by this browser, for a page to print or save where the host has no browser of its own (a
 * cloud host, or a computer without Chrome), and for Copy HTML. The page they are drawn in is the one the export's
 * Chrome uses (code/draw-page.ts), in a frame out of sight.
 */
import { type DrawnCode, type DrawnPage, leftToDraw, pageToDraw, placeDrawings } from '@openartifactsai/docs-core';
import type { ExportDrawing } from '../code/draw-page.ts';

const DRAW_TIMEOUT_MS = 60_000;

const late = (ms: number) => new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the drawing took too long')), ms));

/** Draws what is to be drawn in `html` and hands it over; the frame is gone when `use` is done, or when it took too long. */
async function inFrame<T>(html: string, use: (page: DrawnPage, drawing: ExportDrawing) => T | Promise<T>): Promise<T> {
  const frame = document.createElement('iframe');
  // Laid out, so that words can be measured, and as wide as the page with its text at full width.
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1000px;height:1000px;border:0;visibility:hidden';
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  try {
    const draw = async () => {
      const { DRAW_PAGE_MODULE } = await import('../code/draw-page.ts');
      const loaded = new Promise<void>((resolve, reject) => {
        frame.onload = () => resolve();
        frame.onerror = () => reject(new Error('the page to draw in did not load'));
      });
      frame.srcdoc = `<!doctype html><html data-theme="light"><head><script type="module" src="${DRAW_PAGE_MODULE}"></script></head><body></body></html>`;
      document.body.append(frame);
      await loaded;
      const drawing = frame.contentWindow?.exportDrawing;
      if (!drawing) throw new Error('the page to draw in did not start');
      return use(await drawing.draw(pageToDraw(html)), drawing);
    };
    return await Promise.race([draw(), late(DRAW_TIMEOUT_MS)]);
  } finally {
    frame.remove();
  }
}

/** The page with its diagrams and formulas drawn; as it was where that fails. */
export async function drawnHere(html: string): Promise<string> {
  if (!leftToDraw(html).length) return html;
  return inFrame(html, page => placeDrawings(html, page)).catch(() => html);
}

/** A drawing by itself: its size, and a PNG of it when one was asked for. */
export type CodeDrawnHere = DrawnCode & { png?: Blob };

/**
 * The diagrams and formulas of `html`, a page with nothing else on it, by their names in `keys`, in order. What was
 * drawn before a failure is kept; a source that says nothing to draw is `broken`.
 */
export async function codeDrawnHere(html: string, keys: readonly string[], asPictures: boolean): Promise<ReadonlyMap<string, CodeDrawnHere | 'broken'>> {
  const drawn = new Map<string, CodeDrawnHere | 'broken'>();
  if (!keys.length) return drawn;
  const take = async ({ blocks }: DrawnPage, drawing: ExportDrawing) => {
    for (const [at, key] of keys.entries()) {
      if (blocks[at]?.state === 'broken') drawn.set(key, 'broken');
      const size = drawing.show(at);
      if (!size) continue;
      const png = asPictures ? await drawing.picture().catch(() => null) : undefined;
      if (png !== null) drawn.set(key, { ...size, ...(png ? { png } : {}) });
    }
    for (let sheet = drawing.nextLines(); sheet; sheet = drawing.nextLines()) {
      const pictures = asPictures ? await drawing.linePictures().catch(() => null) : [];
      if (!pictures) continue;
      for (const [index, { at, ...size }] of sheet.formulas.entries()) drawn.set(keys[at]!, { ...size, ...(asPictures ? { png: pictures[index]! } : {}) });
    }
  };
  await inFrame(html, take).catch(() => undefined);
  return drawn;
}
