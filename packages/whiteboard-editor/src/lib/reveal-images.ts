/** When a picture counts as ready for the board to be shown. */

/** How a picture is drawn: its width on screen in device pixels, its file's own width, and whether it shows at all. */
export interface DrawnPicture {
  deviceWidth: number;
  naturalWidth: number;
  visible: boolean;
}

/** A file more than twice as wide as it is drawn takes long to decode for no sharper a picture. */
export function decodesBeforeReveal({ deviceWidth, naturalWidth, visible }: DrawnPicture): boolean {
  return visible && (deviceWidth === 0 || naturalWidth <= deviceWidth * 2);
}

function drawnPicture(img: HTMLImageElement): DrawnPicture {
  return {
    deviceWidth: img.getBoundingClientRect().width * window.devicePixelRatio,
    naturalWidth: img.naturalWidth,
    visible: typeof img.checkVisibility !== 'function' || img.checkVisibility({ visibilityProperty: true }),
  };
}

/** Resolves once `img` has loaded or failed, and is decoded if it is worth waiting for (`decodeAll`: always). */
export async function pictureReady(img: HTMLImageElement, signal: AbortSignal, decodeAll: boolean): Promise<void> {
  if (!img.complete && !signal.aborted) {
    const settled = new AbortController();
    await new Promise<void>((resolve) => {
      for (const target of [img, signal]) for (const type of ['load', 'error', 'abort']) target.addEventListener(type, () => resolve(), { signal: settled.signal });
    });
    settled.abort();
  }
  if (signal.aborted || typeof img.decode !== 'function') return;
  // A picture whose address changed meanwhile fails to decode; the new one is waited for on its own.
  if (decodeAll || decodesBeforeReveal(drawnPicture(img))) await img.decode().catch(() => undefined);
}
