/**
 * Colors a deck's stylesheet takes from the design systems installed in it. A sheet may write `var(--accent)` for a
 * color that only a system's `tokens.json` defines: the slides are read with that color declared in front of the
 * sheet. The file itself is never changed.
 */

import { parseColor } from './css/color.ts';

/** The colors of one installed system: token name (without `--`) → a color slides accept. */
export type DesignColors = ReadonlyMap<string, string>;

/** What {@link designColors} reads of a normalized `tokens.json`. */
export interface ColorTokens {
  themes: readonly { id: string }[];
  colors: readonly { name: string; resolved: Readonly<Record<string, string>> }[];
}

/** A system's colors in its first theme. */
export function designColors(tokens: ColorTokens): DesignColors {
  const first = tokens.themes[0]?.id;
  const table = new Map<string, string>();
  for (const { name, resolved } of tokens.colors) {
    const written = (first === undefined ? undefined : resolved[first]) ?? Object.values(resolved)[0];
    const color = written === undefined ? null : parseColor(written);
    if (color && !table.has(name)) table.set(name, color);
  }
  return table;
}

/** Comments, quoted text and bare `url(…)`: a name in there is not a variable. */
const LITERAL_TEXT = /\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\burl\(\s*[^\s"')][^)]*\)/gi;
const NAME = String.raw`--([^\s"'(),:;{}]+)`;

/** The variables (without `--`) a sheet uses with no fallback and never declares, in the order it first uses them. */
export function undeclaredNames(css: string): string[] {
  const code = css.replace(LITERAL_TEXT, ' ');
  const names = new Set<string>();
  for (const [, name] of code.matchAll(new RegExp(String.raw`\bvar\(\s*${NAME}\s*\)`, 'gi'))) names.add(name!);
  if (names.size) for (const [, name] of code.matchAll(new RegExp(String.raw`(?<![\w-])${NAME}\s*:`, 'g'))) names.delete(name!);
  return [...names];
}

/** The sheet as slides are read with it: colors it leaves to the systems are declared before its first line, each from the first system that has it. */
export function withDesignColors(css: string, systems: readonly DesignColors[]): string {
  const declared = undeclaredNames(css).flatMap((name) => {
    const system = systems.find((colors) => colors.has(name));
    return system ? [`--${name}:${system.get(name)!}`] : [];
  });
  return declared.length ? `:root{${declared.join(';')}}${css}` : css;
}
