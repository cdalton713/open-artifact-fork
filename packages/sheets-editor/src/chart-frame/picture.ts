/**
 * A picture of the chart the frame shows, for the clipboard: its drawings (svg) with their computed paint written into
 * them, in the light theme, on white, with the fonts they name. It has twice the pixels of the size on screen.
 */
import { MAX_FRAME_PIXELS_SIDE, type PixelsFromFrame } from '../charts/frame-messages.ts';

const PAINT =
  'fill fill-opacity fill-rule opacity visibility display paint-order color stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray'.split(' ');
const PAINT_OF_WORDS = [
  ...PAINT,
  ...'font-family font-size font-weight font-style font-variant-numeric letter-spacing word-spacing text-anchor dominant-baseline alignment-baseline baseline-shift'.split(' '),
];

const PICTURE_PIXELS_PER_PIXEL_SHOWN = 2;
/** WebKit draws an SVG image's own fonts only once it has drawn the image before and had a moment. */
const WEBKIT_FONT_WAIT_MS = 150;

/**
 * The pixels of a picture of a chart laid out `width` by `height` and shown `zoomOnScreen` times that: twice what
 * shows, never under twice its own size, and no side longer than the page takes.
 */
export function pictureSize(width: number, height: number, zoomOnScreen: number): { width: number; height: number } {
  const scale = Math.min(PICTURE_PIXELS_PER_PIXEL_SHOWN * Math.max(1, zoomOnScreen), MAX_FRAME_PIXELS_SIDE / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** Writes what the frame's styles give each shape into its copy: the picture has none of those styles. */
function writeStylesInto(shown: Element, copy: Element): void {
  const computed = getComputedStyle(shown);
  const names = shown.matches('text, tspan') ? PAINT_OF_WORDS : PAINT;
  copy.setAttribute('style', names.map((name) => `${name}:${computed.getPropertyValue(name)}`).join(';'));
  for (const [index, child] of Array.from(shown.children).entries()) {
    const childCopy = copy.children[index];
    if (childCopy !== undefined) writeStylesInto(child, childCopy);
  }
}

/** A drawing as markup that looks the same outside the frame, placed where it stands in it. */
function markupOf(drawing: SVGSVGElement): string {
  const copy = drawing.cloneNode(true) as SVGSVGElement;
  writeStylesInto(drawing, copy);
  const { x, y, width, height } = drawing.getBoundingClientRect();
  for (const [name, value] of Object.entries({ x, y, width, height })) copy.setAttribute(name, String(value));
  return new XMLSerializer().serializeToString(copy);
}

/** `read()` with the frame in the light theme, as a picture on white wants it; the theme is put back at once. */
function inLightTheme<T>(read: () => T): T {
  const root = document.documentElement;
  const theme = root.getAttribute('data-mode');
  root.setAttribute('data-mode', 'light');
  try {
    return read();
  } finally {
    if (theme === null) root.removeAttribute('data-mode');
    else root.setAttribute('data-mode', theme);
  }
}

/** The `@font-face` rules of the families `markup` names: a picture loaded as an image has none of the frame's fonts. */
const fontRulesNamedIn = (markup: string): string =>
  Array.from(document.styleSheets, (sheet) => Array.from(sheet.cssRules))
    .flat()
    .filter((rule): rule is CSSFontFaceRule => rule instanceof CSSFontFaceRule)
    .filter((rule) => markup.includes(rule.style.getPropertyValue('font-family').replaceAll(/["']/g, '')))
    .map((rule) => rule.cssText)
    .join('');

/** The picture of what `container` draws, as pixels, or null where it draws no svg. */
export async function pictureOfChart(container: Element, zoomOnScreen: number): Promise<PixelsFromFrame | null> {
  const { innerWidth: width, innerHeight: height } = window;
  const drawings = Array.from(container.querySelectorAll('svg')).filter((svg) => svg.ownerSVGElement === null);
  if (drawings.length === 0 || width < 1 || height < 1) return null;
  const markup = inLightTheme(() => drawings.map(markupOf).join(''));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}"><style>${fontRulesNamedIn(markup)}</style>${markup}</svg>`;
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const size = pictureSize(width, height, zoomOnScreen);
  const context = Object.assign(document.createElement('canvas'), size).getContext('2d');
  if (context === null) return null;
  const draw = (): void => context.drawImage(image, 0, 0, size.width, size.height);
  if (navigator.vendor.startsWith('Apple')) {
    draw();
    await new Promise((resolve) => void setTimeout(resolve, WEBKIT_FONT_WAIT_MS));
  }
  context.fillStyle = '#fff';
  context.fillRect(0, 0, size.width, size.height);
  draw();
  return { ...size, pixels: context.getImageData(0, 0, size.width, size.height).data.buffer };
}
