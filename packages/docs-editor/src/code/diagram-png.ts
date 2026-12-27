/**
 * A drawn diagram as a PNG: for the block's menu (diagram-picture.ts), and for the page an export draws in
 * (draw-page.ts), which carries no interface.
 */
import { diagramSize } from './diagram-size.ts';
import { withoutMarks } from './drawn-marks.ts';

/** What a label's own box and words are drawn with; everything else of a drawing is in the drawing's sheet. */
const LABEL_STYLES = [
  'box-sizing', 'color', 'background-color', 'display', 'font-family', 'font-size', 'font-style', 'font-weight', 'letter-spacing', 'line-height', 'margin', 'max-width',
  'overflow-wrap', 'padding', 'text-align', 'text-decoration', 'white-space', 'width', 'vertical-align',
] as const;

const XHTML = 'http://www.w3.org/1999/xhtml';

/** The drawing on its own, with what the page's styles add to it written into it. */
function standalone(svg: SVGSVGElement, width: number, height: number, fontCss: string): string {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute('width', String(width));
  copy.setAttribute('height', String(height));
  copy.style.cssText += `;max-width:none;min-width:0;width:${width}px;height:${height}px;font-family:${getComputedStyle(svg).fontFamily.replaceAll('"', "'")}`;
  const drawn = svg.querySelectorAll('foreignObject *');
  copy.querySelectorAll('foreignObject *').forEach((label, index) => {
    const from = drawn[index];
    if (!from || label.namespaceURI !== XHTML) return;
    const styles = getComputedStyle(from);
    for (const name of LABEL_STYLES) (label as HTMLElement).style.setProperty(name, styles.getPropertyValue(name), 'important');
  });
  withoutMarks(copy);
  if (fontCss) {
    const fonts = document.createElementNS('http://www.w3.org/2000/svg', 'style');
    fonts.textContent = fontCss;
    copy.prepend(fonts);
  }
  return new XMLSerializer().serializeToString(copy);
}

/** A drawn diagram at its full size, `scale` pixels for each of its own (2 when left out), on `background`. */
export async function diagramPng(svg: SVGSVGElement, background: string, scale?: (width: number, height: number) => number): Promise<Blob> {
  const { embeddedFontCss, rasterize } = await import('@openartifactsai/export-kit');
  const { css } = await embeddedFontCss(document).catch(() => ({ css: '' }));
  // A wide diagram shows smaller where the page has no room for it; its picture doesn't.
  const size = diagramSize(svg);
  if (!size) throw new Error('The diagram is not shown.');
  const [width, height] = [Math.ceil(size.w), Math.ceil(size.h)];
  return rasterize(standalone(svg, width, height, css), width, height, { background, ...(scale ? { scale: scale(width, height) } : {}) });
}
