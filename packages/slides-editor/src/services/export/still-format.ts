import { canvasBlob, decodePicture } from '@openartifactsai/export-kit';

/** A PNG still whose `data:` address is longer than this is written as a JPEG where it can be. */
const LONG_ADDRESS = 1048576;
const JPEG_QUALITY = 0.92;

const pngAddressLength = (bytes: number): number => 'data:image/png;base64,'.length + 4 * Math.ceil(bytes / 3);

/** Whether a PNG of `bytes` is long enough to try as a JPEG, and has no see-through pixel a JPEG would lose. */
export function suitsJpeg(bytes: number, rgba: () => Uint8ClampedArray): boolean {
  if (pngAddressLength(bytes) <= LONG_ADDRESS) return false;
  const pixels = rgba();
  for (let alpha = 3; alpha < pixels.length; alpha += 4) if (pixels[alpha] !== 255) return false;
  return true;
}

/** The still of an embedded page as the smaller of a PNG and, when it is large and opaque, a JPEG. */
export async function lighterStill(png: Blob): Promise<Blob> {
  const none = new Uint8ClampedArray();
  if (png.type !== 'image/png' || !suitsJpeg(png.size, () => none)) return png;
  const picture = await decodePicture(png);
  if (!picture) return png;
  const canvas = document.createElement('canvas');
  canvas.width = picture.width;
  canvas.height = picture.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context?.drawImage(picture, 0, 0);
  if ('close' in picture) picture.close();
  if (!context || !suitsJpeg(png.size, () => context.getImageData(0, 0, canvas.width, canvas.height).data)) return png;
  const jpeg = await canvasBlob(canvas, 'image/jpeg', JPEG_QUALITY);
  return jpeg && jpeg.size < png.size ? jpeg : png;
}
