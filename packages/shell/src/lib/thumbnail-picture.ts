/**
 * The thumbnail a person chooses in Edit thumbnail: a link preview's shape, filled from an image placed by a focus point,
 * as a JPEG small enough to keep. The arithmetic is plain; {@link pictureOf} draws it in the page.
 */

/** The thumbnail's size, CSS pixels: a link preview's. */
export const PICTURE_WIDTH = 1200;
export const PICTURE_HEIGHT = 630;

/** The images a thumbnail is made from. */
export const PICTURE_TYPES: readonly string[] = ['image/png', 'image/jpeg'];

/** The largest image file opened, bytes. */
export const PICTURE_FILE_MAX = 50_000_000;

/** Qualities tried in turn: the first whose JPEG is under {@link PICTURE_BYTES_MAX} is kept (else the last). */
export const PICTURE_QUALITIES: readonly number[] = [0.9, 0.7, 0.5];
export const PICTURE_BYTES_MAX = 1_000_000;

/**
 * An image with pixels to spare is drawn sharper, up to this many times the thumbnail's size, when that JPEG (at the
 * best quality) stays under {@link SHARP_BYTES_MAX}.
 */
export const SHARP_SCALE_MAX = 1.6;
export const SHARP_BYTES_MAX = 400_000;

/**
 * Which part of an image that overflows the thumbnail shows: `x` 0 shows its left edge, 1 its right edge, and `y` the
 * same from top to bottom.
 */
export interface Focus {
  x: number;
  y: number;
}

/** The image's middle. */
export const CENTER: Focus = { x: 0.5, y: 0.5 };

/** A width and a height. */
export interface Size {
  width: number;
  height: number;
}

/** Where an image is drawn in a box: its top-left corner (zero or less) and its drawn size, in the box's units. */
export interface Placement {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The image scaled to cover a box of `box` size, and placed in it by `focus`. */
export function cover(box: Size, image: Size, focus: Focus = CENTER): Placement {
  const scale = Math.max(box.width / image.width, box.height / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  return { x: (box.width - width) * focus.x, y: (box.height - height) * focus.y, width, height };
}

const THUMBNAIL: Size = { width: PICTURE_WIDTH, height: PICTURE_HEIGHT };

/** How much wider (`x`) and taller (`y`) than the thumbnail the covering image is, as a share of the thumbnail. */
export function spare(image: Size): Focus {
  const drawn = cover(THUMBNAIL, image);
  const above = (value: number): number => (value > 1e-6 ? value : 0);
  return { x: above(drawn.width / PICTURE_WIDTH - 1), y: above(drawn.height / PICTURE_HEIGHT - 1) };
}

/** Whether the image can be moved in the thumbnail at all: it is not exactly the thumbnail's shape. */
export function canReposition(image: Size): boolean {
  const room = spare(image);
  return room.x > 0 || room.y > 0;
}

const unit = (value: number): number => Math.min(1, Math.max(0, value));

/**
 * The focus once the image is moved by `dx` and `dy`, each a share of the thumbnail's width and height (right and down
 * are positive): the image follows the pointer, so its focus goes the other way. A way it cannot move is kept.
 */
export function moveFocus(focus: Focus, image: Size, dx: number, dy: number): Focus {
  const room = spare(image);
  return { x: room.x > 0 ? unit(focus.x - dx / room.x) : focus.x, y: room.y > 0 ? unit(focus.y - dy / room.y) : focus.y };
}

/** The move an arrow key makes, as a share of the thumbnail: 2%, or 10% with Shift. `null` for any other key. */
export function arrowMove(key: string, shift: boolean): [number, number] | null {
  const step = shift ? 0.1 : 0.02;
  switch (key) {
    case 'ArrowLeft':
      return [-step, 0];
    case 'ArrowRight':
      return [step, 0];
    case 'ArrowUp':
      return [0, -step];
    case 'ArrowDown':
      return [0, step];
    default:
      return null;
  }
}

/** Whether two focus points are the same. */
export function sameFocus(a: Focus, b: Focus): boolean {
  return a.x === b.x && a.y === b.y;
}

/** How the covering image sits in a box of any size, as CSS percentages of the box. */
export function placementStyle(image: Size, focus: Focus): { left: string; top: string; width: string; height: string } {
  const drawn = cover(THUMBNAIL, image, focus);
  const percent = (value: number, of: number): string => `${(value / of) * 100}%`;
  return { left: percent(drawn.x, PICTURE_WIDTH), top: percent(drawn.y, PICTURE_HEIGHT), width: percent(drawn.width, PICTURE_WIDTH), height: percent(drawn.height, PICTURE_HEIGHT) };
}

/** About how many bytes a `data:` URL's base64 payload holds. */
export function dataUrlBytes(url: string): number {
  return url.length * 0.75;
}

/** The JPEG kept from `encode`: the best quality under {@link PICTURE_BYTES_MAX}, or the smallest tried. */
export function smallestJpeg(encode: (quality: number) => string): string {
  let url = '';
  for (const quality of PICTURE_QUALITIES) {
    url = encode(quality);
    if (dataUrlBytes(url) < PICTURE_BYTES_MAX) break;
  }
  return url;
}

/** How much sharper than the thumbnail's own size an image allows it to be drawn (1 or less: not sharper). */
export function sharpScale(image: Size): number {
  return Math.min(SHARP_SCALE_MAX, image.width / PICTURE_WIDTH, image.height / PICTURE_HEIGHT);
}

/** Why an image is not taken: not a PNG or JPEG, or too large a file. `null` when it is taken. */
export function refusedFile(file: { type: string; size: number }): 'wrongType' | 'tooLarge' | null {
  if (!PICTURE_TYPES.includes(file.type)) return 'wrongType';
  if (file.size > PICTURE_FILE_MAX) return 'tooLarge';
  return null;
}

/** What went wrong saving the thumbnail, from the answer's HTTP status; `uploaded`: the person's own image. */
export function thumbnailProblem(status: number, uploaded: boolean): 'unreadable' | 'noThumbnail' | 'sessionExpired' | 'refused' | 'thumbnailFailed' {
  if (status === 400 && uploaded) return 'unreadable';
  if (status === 422) return 'noThumbnail';
  const other = wordsProblem(status);
  return other === 'failed' ? 'thumbnailFailed' : other;
}

/** What went wrong saving the title, from the answer's HTTP status. */
export function wordsProblem(status: number): 'sessionExpired' | 'refused' | 'failed' {
  if (status === 401) return 'sessionExpired';
  if (status === 403 || status === 404) return 'refused';
  return 'failed';
}

/** The thumbnail drawn from `image` at `scale` times its size, on white (a PNG's clear parts). */
function draw(image: HTMLImageElement, scale: number, focus: Focus): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(PICTURE_WIDTH * scale);
  canvas.height = Math.round(PICTURE_HEIGHT * scale);
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = 'high';
  const at = cover({ width: canvas.width, height: canvas.height }, { width: image.naturalWidth, height: image.naturalHeight }, focus);
  context.drawImage(image, at.x, at.y, at.width, at.height);
  return canvas;
}

/** The thumbnail made from an image file, placed by `focus`, as a JPEG `data:` URL; `undefined` when it cannot be read. */
export async function pictureOf(file: Blob, focus: Focus = CENTER): Promise<string | undefined> {
  const address = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = address;
    await image.decode();
    const scale = sharpScale({ width: image.naturalWidth, height: image.naturalHeight });
    if (scale > 1) {
      const sharp = draw(image, scale, focus)?.toDataURL('image/jpeg', PICTURE_QUALITIES[0]);
      if (sharp && dataUrlBytes(sharp) < SHARP_BYTES_MAX) return sharp;
    }
    const canvas = draw(image, 1, focus);
    return canvas ? smallestJpeg((quality) => canvas.toDataURL('image/jpeg', quality)) : undefined;
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(address);
  }
}

/** An image's pixel size, or `undefined` when it cannot be read. */
export async function imageSize(file: Blob): Promise<Size | undefined> {
  const address = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = address;
    await image.decode();
    return { width: image.naturalWidth, height: image.naturalHeight };
  } catch {
    return undefined;
  } finally {
    URL.revokeObjectURL(address);
  }
}
