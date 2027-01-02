/** Words of a find match smaller than this on screen are too small to spot, so their node is framed. */
const LEGIBLE_PX = 9;

export function wordsTooSmall(fontSize: number, scale: number): boolean {
  return fontSize * scale < LEGIBLE_PX;
}
