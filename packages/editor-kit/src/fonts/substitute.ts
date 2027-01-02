/** What to offer in place of a font this computer doesn't have. */

/** The usual faces of each generic family. */
const USUAL: Record<string, readonly string[]> = {
  serif: ['Lora', 'Georgia'],
  'sans-serif': ['Inter', 'Arial'],
  monospace: ['Courier New'],
};

/**
 * The font preselected in place of a missing one: the one `previous`ly chosen
 * for it, else a usual face of its kind, else the first offered.
 */
export function substituteFont(offered: readonly string[], generic: string, previous?: string): string {
  return [previous, ...(USUAL[generic] ?? [])].find((name) => name !== undefined && offered.includes(name)) ?? offered[0] ?? '';
}
