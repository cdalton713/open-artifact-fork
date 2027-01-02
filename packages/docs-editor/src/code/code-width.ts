/** How wide a block of plain code asks to be: its widest line. */

/** Only the start of a long line is measured; the rest is taken to run on at the same rate. */
const MEASURED = 2000;
/** No page has room for more than this, so measuring stops there. */
const ENOUGH = 8192;

/** The widest line of `code`, given what a piece of text measures. */
export function widestLine(code: string, measure: (text: string) => number, tab = 2): number {
  let widest = 0;
  let longest = 0;
  for (const line of code.split('\n')) {
    const text = line.replaceAll('\t', ' '.repeat(tab));
    longest = Math.max(longest, text.length);
    // The measure of a line grows with its length: one much shorter than the widest can't pass it.
    const start = text.slice(0, MEASURED);
    const width = start.length < text.length ? (measure(start) * text.length) / start.length : measure(start);
    widest = Math.max(widest, width);
    if (widest > ENOUGH) return ENOUGH;
  }
  // A page draws a long line a little wider than a canvas measures it.
  return Math.ceil(widest + longest / 64);
}

let canvas: CanvasRenderingContext2D | null = null;

/** The width `code` takes on one line each, in the font it is set in. */
export function codeWidth(code: string, shown: Element): number {
  const style = getComputedStyle(shown);
  canvas ??= document.createElement('canvas').getContext('2d');
  if (!canvas) return 0;
  canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const context = canvas;
  return widestLine(code, text => context.measureText(text).width);
}
