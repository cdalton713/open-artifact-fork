/**
 * The fonts the picker offers, and which of them render on this computer. A
 * family that does not render shows in a substitute face, so the picker
 * leaves it out of "All fonts".
 */

import { createFontProbe as createProbe, fontRenders as renders, GENERIC_FAMILIES, isFontAvailable as isInstalled, type Measurer } from '@openartifactsai/ui/font-probe';

export { substituteFont } from '@openartifactsai/editor-kit';

/** Family names a design can hold: up to 40 Latin letters (accented too), digits, spaces, dashes. */
const NAME = /^[\d\p{Script=Latin}][\d\p{Script=Latin}\p{Mark} _-]{0,39}$/u;

const isName = (name: string): boolean => GENERIC_FAMILIES.has(name.trim().toLowerCase()) || NAME.test(name.trim());

/** Whether a design can use the family and it measures differently from the fallbacks. */
export const fontRenders = (name: string, measure: (font: string) => number): boolean => isName(name) && renders(name, measure);

export function createFontProbe(makeContext: () => Measurer | null): { renders(name: string): boolean; forget(): void } {
  const probe = createProbe(makeContext);
  return { renders: (name) => isName(name) && probe.renders(name), forget: probe.forget };
}

/** Whether this computer has the family. Outside a browser, only generic names. */
export const isFontAvailable = (name: string): boolean => isName(name) && isInstalled(name);

/** Names the browser maps to a system face, so no one installs them. */
const SYSTEM_ALIASES = new Set(['-apple-system', 'blinkmacsystemfont']);

export const isSystemFamily = (name: string): boolean => {
  const key = name.trim().toLowerCase();
  return GENERIC_FAMILIES.has(key) || SYSTEM_ALIASES.has(key);
};

/**
 * Fonts offered beyond those the design already uses. Only those that render
 * on this computer are listed: any other shows in a substitute face.
 */
export const ALL_FONTS: [string, string][] = [
  ['Inter', 'sans-serif'],
  ['Helvetica Neue', 'sans-serif'],
  ['Arial', 'sans-serif'],
  ['system-ui', ''],
  ['Roboto', 'sans-serif'],
  ['PingFang SC', 'sans-serif'],
  ['Noto Sans SC', 'sans-serif'],
  ['Noto Serif SC', 'serif'],
  ['Georgia', 'serif'],
  ['Times New Roman', 'serif'],
  ['Playfair Display', 'serif'],
  ['JetBrains Mono', 'monospace'],
  ['Menlo', 'monospace'],
];

/** A family as a stack: quoted when it has spaces, then the fallback. */
export const familyCss = (name: string, fallback: string): string => (fallback ? `${/\s/.test(name) ? `"${name}"` : name}, ${fallback}` : name);
