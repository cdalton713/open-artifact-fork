/** Which pictures of a preview are worth decoding before it is taken. */

export interface PictureOnPreview {
  /** Not hidden by `display` or `visibility`. */
  visible: boolean;
  /** Width it is drawn at, CSS px (0 before it has a box). */
  width: number;
  dpr: number;
  naturalWidth: number;
  /** The slide asks for it to be left undecoded. */
  skip: boolean;
  /** The whole page is being captured. */
  capture: boolean;
}

/** A large picture drawn at less than half its width would cost the preview its time for pixels nobody sees. */
export function needsDecode({ visible, width, dpr, naturalWidth, skip, capture }: PictureOnPreview): boolean {
  if (skip) return false;
  if (capture) return true;
  return visible && (width === 0 || width * dpr * 2 >= naturalWidth);
}
