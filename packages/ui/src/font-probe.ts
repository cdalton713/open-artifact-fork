/**
 * Whether a font family renders on this computer, told by measuring text. The
 * measuring happens in a document of its own, so no face this page loads
 * counts as installed. Without a DOM only the generic families render.
 */

/** CSS generic families and keywords, which always render. */
export const GENERIC_FAMILIES: ReadonlySet<string> = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'math', 'emoji', 'fangsong',
]);

/** The longest family name worth measuring. */
const LONGEST_NAME = 80;
/** A family name in any script: letters, digits and the marks names are written with. */
const MEASURABLE = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .&+'_-]*$/u;
/** Text whose width differs between most faces. */
const SAMPLE = 'mmmmmmmmmmlli';

/** A family name inside the double quotes of a CSS string. */
const cssString = (name: string): string => `"${name.replace(/["\\]/g, '\\$&')}"`;

/**
 * True when `family` measures differently from both the monospace and the
 * serif fallback (a missing family falls back to them and measures the
 * same). `measure(font)` returns the width of a sample in a CSS `font`
 * shorthand.
 */
export function fontRenders(family: string, measure: (font: string) => number): boolean {
  const name = family.trim();
  if (GENERIC_FAMILIES.has(name.toLowerCase())) return true;
  if (name.length > LONGEST_NAME || !MEASURABLE.test(name)) return false;
  return ['monospace', 'serif'].some((fallback) => measure(`100px ${cssString(name)}, ${fallback}`) !== measure(`100px ${fallback}`));
}

/** What measuring needs of a canvas context. */
export interface Measurer {
  font: string;
  measureText(text: string): { width: number };
}

/** Marks the hidden frame fonts are measured in. */
export const PROBE_ATTRIBUTE = 'data-font-probe';

/** A canvas in a hidden document, away from the faces this page loads. */
function probeContext(): Measurer | null {
  if (typeof document === 'undefined' || !document.body) return null;
  const frame = document.createElement('iframe');
  frame.setAttribute(PROBE_ATTRIBUTE, '');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;border:0;visibility:hidden';
  document.body.append(frame);
  return frame.contentDocument?.createElement('canvas').getContext('2d') ?? null;
}

export interface FontProbe {
  renders(family: string): boolean;
  /** Width of `text` set in a CSS `font` shorthand; null without a canvas. */
  width(font: string, text: string): number | null;
  forget(): void;
}

/**
 * {@link fontRenders} measured with the context `makeContext` gives, which is
 * made once and kept. Answers are cached per family until `forget`. Without a
 * context only the generic families render.
 */
export function createFontProbe(makeContext: () => Measurer | null): FontProbe {
  const cache = new Map<string, boolean>();
  let context: Measurer | null = null;
  const width = (font: string, text: string): number | null => {
    context ??= makeContext();
    if (!context) return null;
    context.font = font;
    return context.measureText(text).width;
  };
  return {
    renders(family) {
      const key = family.trim().toLowerCase();
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
      context ??= makeContext();
      if (!context) return GENERIC_FAMILIES.has(key);
      const available = fontRenders(family, (font) => width(font, SAMPLE) ?? 0);
      cache.set(key, available);
      return available;
    },
    width,
    forget: () => cache.clear(),
  };
}

const probe = createFontProbe(probeContext);
if (typeof document !== 'undefined') document.fonts?.addEventListener('loadingdone', probe.forget);

/** Whether this computer has the family, whatever this page loads. Outside a browser, only generic names. */
export const isFontAvailable = (family: string): boolean => probe.renders(family);

/** Width of `text` in a CSS `font` shorthand, measured where only installed fonts exist; null outside a browser. */
export const installedTextWidth = (font: string, text: string): number | null => probe.width(font, text);
