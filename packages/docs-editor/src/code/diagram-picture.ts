/** A drawn diagram as a PNG, at twice its own size and on the ground it lies on: copied, or offered as a file. */
import { toast } from '@openartifactsai/ui';
import { uiText } from '@openartifactsai/ui/language';
import { copyPng, savePicture } from '../visuals/picture.ts';
import { diagramSize } from './diagram-size.ts';
import { withoutMarks } from './drawn-marks.ts';

/** What a label's own box and words are drawn with; everything else of a drawing is in the drawing's sheet. */
const LABEL_STYLES = [
  'box-sizing', 'color', 'background-color', 'display', 'font-family', 'font-size', 'font-style', 'font-weight', 'letter-spacing', 'line-height', 'margin', 'max-width',
  'overflow-wrap', 'padding', 'text-align', 'text-decoration', 'white-space', 'width', 'vertical-align',
] as const;

const XHTML = 'http://www.w3.org/1999/xhtml';

/** The colour behind `element`: the nearest one that isn't see-through, or white. */
function groundOf(element: Element): string {
  for (let at: Element | null = element; at; at = at.parentElement) {
    const { backgroundColor } = getComputedStyle(at);
    if (backgroundColor && backgroundColor !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(backgroundColor)) return backgroundColor;
  }
  return '#ffffff';
}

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

async function pngOf(svg: SVGSVGElement): Promise<Blob> {
  const { embeddedFontCss, rasterize } = await import('@openartifactsai/export-kit');
  const { css } = await embeddedFontCss(document).catch(() => ({ css: '' }));
  // A wide diagram shows smaller where the page has no room for it; its picture doesn't.
  const size = diagramSize(svg);
  if (!size) throw new Error('The diagram is not shown.');
  const [width, height] = [Math.ceil(size.w), Math.ceil(size.h)];
  return rasterize(standalone(svg, width, height, css), width, height, { background: groundOf(svg) });
}

const gone = () => void toast.add({ title: uiText('This diagram can’t be turned into an image.'), type: 'error' });

export function copyDiagram(svg: SVGSVGElement | null): void {
  if (svg) void copyPng(pngOf(svg));
  else gone();
}

export function downloadDiagram(svg: SVGSVGElement | null, tabName: string | undefined): void {
  if (svg) savePicture(() => pngOf(svg), 'diagram', tabName);
  else gone();
}
