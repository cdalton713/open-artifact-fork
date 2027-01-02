/**
 * Safari needs `dir="auto"` on a `unicode-bidi: plaintext` block while its words are typed into. The attribute is
 * set for the visit only.
 */

import { FORM_CONTROL_SELECTOR } from './runs.ts';

const TEXT_BLOCK_SELECTOR = 'h1, h2, h3, h4, p, figcaption';
const BREAKS = ['\n', '\r', '\u2028', '\u2029'];
/** The breaks that show whatever the block's `white-space` is. */
const SEPARATORS = BREAKS.slice(2);

const holdsAny = (text: string, characters: readonly string[]): boolean => characters.some((character) => text.includes(character));

export interface DirectionNode<Self> {
  closest(selector: string): Self | null;
  hasAttribute(name: string): boolean;
  querySelectorAll(selector: string): Iterable<Self>;
  readonly textContent: string | null;
}

export type DirectionStyle = Pick<CSSStyleDeclaration, 'unicodeBidi' | 'direction' | 'display' | 'whiteSpace'>;

/** Whether the words can take more than one line of their own; what a form control inside keeps is its own affair. */
function canBreakLines<E extends DirectionNode<E>>(words: E, styleOf: (element: E) => DirectionStyle): boolean {
  if (holdsAny(words.textContent ?? '', SEPARATORS)) return true;
  for (const element of [words, ...words.querySelectorAll('*')]) {
    const { whiteSpace } = styleOf(element);
    const keepsBreaks = whiteSpace.startsWith('pre') || whiteSpace === 'break-spaces';
    if (keepsBreaks && element.closest(FORM_CONTROL_SELECTOR) === null) return true;
  }
  return false;
}

/**
 * The block around `words` that takes `dir="auto"`, if any. A left-to-right flex or grid block takes it only when
 * the words break lines: setting it elsewhere there would change nothing the person needs.
 */
export function autoDirectionBlock<E extends DirectionNode<E>>(words: E, styleOf: (element: E) => DirectionStyle): E | null {
  const block = words.closest(TEXT_BLOCK_SELECTOR);
  const style = block === null || block.hasAttribute('dir') ? null : styleOf(block);
  if (style?.unicodeBidi !== 'plaintext') return null;
  const laysOutItems = ['flex', 'grid'].some((layout) => style.display.includes(layout));
  const onlyForBreaks = laysOutItems && style.direction === 'ltr';
  return onlyForBreaks && !canBreakLines(words, styleOf) ? null : block;
}

/** Pasted or dropped text as one line: a run of space with a line break or separator in it becomes one space. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, (space) => (holdsAny(space, BREAKS) ? ' ' : space));
}
