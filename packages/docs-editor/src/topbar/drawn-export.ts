/**
 * Diagrams and formulas in a page to print or save, drawn by this browser where the host has none of its own (a cloud
 * host, or a computer without Chrome). The page they are drawn in is the one the export's Chrome uses
 * (code/draw-page.ts), in a frame out of sight.
 */
import { leftToDraw, pageToDraw, placeDrawings } from '@openartifactsai/docs-core';

const DRAW_TIMEOUT_MS = 60_000;

const late = (ms: number) => new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the drawing took too long')), ms));

/** The page with its diagrams and formulas drawn; as it was where that fails. */
export async function drawnHere(html: string): Promise<string> {
  if (!leftToDraw(html).length) return html;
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
      return placeDrawings(html, await drawing.draw(pageToDraw(html)));
    };
    return await Promise.race([draw(), late(DRAW_TIMEOUT_MS)]);
  } catch {
    return html;
  } finally {
    frame.remove();
  }
}
