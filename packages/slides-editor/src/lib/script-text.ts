/** The size and height of a superscript or subscript whose words have a size of their own. */

const SCALE = 0.65;
/** What `super` and `sub` move a script by, in the size of the words around it. */
const RISE = { sup: 1 / 3, sub: -1 / 5 };

export type Script = keyof typeof RISE;

export function scriptOf(marks: { sup?: true; sub?: true } | undefined): Script | null {
  if (marks?.sup) return 'sup';
  return marks?.sub ? 'sub' : null;
}

/** The script is scaled itself, so that it does not grow the line by the size its words were given. */
export function scriptStyle(script: Script, size: string): { fontSize: string; verticalAlign: string } {
  const px = /^([\d.]+)px$/.exec(size);
  return {
    fontSize: px ? `${Number((Number(px[1]) * SCALE).toFixed(3))}px` : `calc(${size} * ${SCALE})`,
    verticalAlign: `${(RISE[script] / SCALE).toFixed(3)}em`,
  };
}
