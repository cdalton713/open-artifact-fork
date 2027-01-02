/** Reading the colours of computed styles. */

type Channels = [red: number, green: number, blue: number, alpha: number];

let pixel: CanvasRenderingContext2D | null | undefined;

/** A canvas of one pixel to read colours from that are not written as red, green and blue. */
function onePixel(): CanvasRenderingContext2D | null {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  // Each colour takes the place of the one before, also one that lets something through.
  if (context) context.globalCompositeOperation = 'copy';
  return context;
}

/** Red, green, blue and alpha of a CSS colour, each from 0 to 255. Something that is no colour covers nothing. */
export function channelsOf(color: string): Channels {
  const plain = /^rgba?\(([\d., ]+)\)$/.exec(color)?.[1]?.split(',').map(Number);
  if (plain && plain.length >= 3) return [plain[0]!, plain[1]!, plain[2]!, (plain[3] ?? 1) * 255];
  if (!CSS.supports('color', color) || !(pixel ??= onePixel())) return [0, 0, 0, 0];
  pixel.fillStyle = color;
  pixel.fillRect(0, 0, 1, 1);
  const { data } = pixel.getImageData(0, 0, 1, 1);
  return [data[0]!, data[1]!, data[2]!, data[3]!];
}

/** At least half of what is behind it still shows through. */
export const isFaint = (color: string): boolean => channelsOf(color)[3] <= 127;

/** Green says most about how bright a colour looks. */
export const isLight = (color: string): boolean => channelsOf(color)[1] > 127;

/** How bright a colour looks, from 0 to 1. */
function brightness(color: string): number {
  const [red, green, blue] = channelsOf(color);
  const linear = (channel: number): number => (channel / 255) ** 2.2;
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

/** The contrast ratio of two colours, from 1 to 21. */
export function contrast(one: string, other: string): number {
  const [first, second] = [brightness(one) + 0.05, brightness(other) + 0.05];
  return Math.max(first, second) / Math.min(first, second);
}

/** The colours in a computed `background-image`, in the order they are written. */
export const gradientColors = (image: string): string[] => image.match(/\b[a-z-]{3,12}\([^()]*\)/g)?.filter((text) => CSS.supports('color', text)) ?? [];
