/**
 * How tall the page is on paper when the person prints from the browser's menu: the Shell's print rules (`styles.css`)
 * show the page's frame alone, this tall. ⌘P goes another way (`printPage` in `bridge.ts`): the page lays itself out for paper first.
 */

/** The tallest frame that is printed, px. */
const MAX_HEIGHT = 500_000;

/** Null for what is no height. */
export const printedHeightOf = (said: unknown): string | null =>
  typeof said === 'number' && Number.isFinite(said) && said > 0 ? `${Math.min(Math.round(said), MAX_HEIGHT)}px` : null;

export function setPrintedHeight(said: unknown): void {
  const height = printedHeightOf(said);
  if (height) document.documentElement.style.setProperty('--printed-page-height', height);
}
