import { spaceOfSvg } from '../drawn-svg/layers.ts';
import { drawingLookOf, drawingLookRenderer } from '../drawn-svg/looks.ts';
import { resizedDrawing } from '../drawn-svg/viewport.ts';
import { decodeSvgDataUrl } from '../image-source.ts';
import { canonicalValuesEqual } from '../json.ts';
import type { ImageElement } from '../schema.ts';

/** Express an older frame in the current drawing's coordinates, keeping its paper fixed. */
export function frameOnDrawing(frame: ImageElement, live: ImageElement): ImageElement | undefined {
  const first = decodeSvgDataUrl(frame.src);
  const second = decodeSvgDataUrl(live.src);
  if (first === undefined || second === undefined) return undefined;
  const before = spaceOfSvg(first);
  const after = spaceOfSvg(second);
  if (!before || !after) {
    const rawView = (svg: string) => svg.match(/\sviewBox\s*=\s*(['"])([^'"<>]*)\1/)?.[2];
    const view = rawView(first);
    return view !== undefined && view === rawView(second) ? frame : undefined;
  }
  if (!canonicalValuesEqual(before.page, after.page)) return undefined;
  if (canonicalValuesEqual(before.view, after.view)) return frame;
  const contain = drawingLookRenderer(drawingLookOf(live.style)) === 'svg';
  return { ...frame, ...resizedDrawing(frame, before.view, after.view, contain) };
}
