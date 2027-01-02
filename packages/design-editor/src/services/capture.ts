/**
 * Copy as PNG / SVG / HTML: captures one rendered element of an artboard.
 *
 * SVG is a real vector drawing (dom-to-svg: boxes, text and images as SVG
 * shapes, no `<foreignObject>`), so it pastes into design tools. PNG captures
 * at 2×, using browser paint for CSS masks and SVG symbols. HTML copies the element
 * with its computed styles inlined (trimmed against browser defaults).
 *
 * `pageImage` (export-kit) draws a whole artboard (exports, and the canvas's
 * snapshots). Every picture carries the web fonts its document uses, inlined
 * (`embeddedFontCss`): a picture is drawn apart from the page and cannot
 * load them itself.
 */

import { withAuthoredMotion } from '../lib/reduced-motion.ts';
import { markOtherCopy } from './own-copy.ts';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { blobToDataUrl, browserDrawing, captureHtml, cleanSvg, cssUrls, documentFonts, elementSvg, needsBrowserPaint, paintRoom, rasterize, selectionMirror, svgSize, SVG_NS, type Mirror, type RasterOptions } from '@openartifactsai/export-kit';
import { canWriteClipboard, writeClipboard } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { elementsFor } from '@openartifactsai/dc';
import { useView, type ElementSelection } from '../state/view.ts';
import { writtenDrawingHrefs } from '../lib/still-drawings.ts';
import { frameOf } from './frames.ts';
import { maybeSession } from './session.ts';

export type CaptureFormat = 'png' | 'svg' | 'html';

const MAX_HTML = 8 * 1024 * 1024;

/** Drawing a whole artboard and its standalone HTML live in export-kit (the Data editor's PDF uses them too). */
export { captureLimits, pageImage, standaloneHtml } from '@openartifactsai/export-kit';

/** True when exactly one element or one artboard is selected. */
export function canCaptureSelection(): boolean {
  const { selection } = useView.getState();
  if (selection.kind === 'elements') return selection.items.length === 1;
  return selection.kind === 'objects' && selection.boards.length === 1 && selection.notes.length === 0;
}

/** True when the formats can go on the clipboard (by the browser, or the Shell framing the editor). */
export function canCopyAs(): boolean {
  return canWriteClipboard(maybeSession()?.shell);
}

/**
 * The rendered element of a selected template element (the clicked
 * instance; inside an SVG, its enclosing `<svg>`). `descend` steps into
 * component boundaries, which render as `display: contents`; `svg` takes a
 * shape's nearest SVG viewport.
 */
export function liveElementOf(board: string, item: ElementSelection, { descend = true, svg = true } = {}): Element | null {
  const doc = frameOf(board)?.contentDocument;
  if (!doc) return null;
  // A component drawn without a box is found by its root.
  const instances = elementsFor<Element>(doc, item.tid);
  let element: Element | null = instances[item.instance] ?? instances[0] ?? null;
  if (!element) return null;
  if (descend) while (element && element.ownerDocument.defaultView!.getComputedStyle(element).display === 'contents') element = element.firstElementChild;
  if (!element) return null;
  if (svg && element.namespaceURI === SVG_NS) element = element.closest('svg') ?? element;
  return element;
}

/** The rendered element of the single selected element, or a selected artboard's page. */
function selectedLiveElement(): Element | null {
  const { selection } = useView.getState();
  // A whole artboard: its page.
  if (selection.kind === 'objects' && selection.boards.length === 1 && !selection.notes.length) return frameOf(selection.boards[0]!)?.contentDocument?.body ?? null;
  if (selection.kind !== 'elements' || selection.items.length !== 1) return null;
  return liveElementOf(selection.board, selection.items[0]!);
}

/** Runs a capture with the element's own placement transforms neutralised. */
async function withoutTransform<T>(element: Element, run: () => Promise<T>): Promise<T> {
  const style = (element as HTMLElement).style;
  if (!style) return run();
  const saved = ['transform', 'rotate', 'scale', 'translate'].map((name) => [name, style.getPropertyValue(name), style.getPropertyPriority(name)] as const);
  for (const [name] of saved) style.setProperty(name, 'none', 'important');
  try {
    return await run();
  } finally {
    for (const [name, value, priority] of saved) {
      if (value) style.setProperty(name, value, priority);
      else style.removeProperty(name);
    }
  }
}


/** Page copies use the viewport. A selection includes its outline and the strokes spilling out of its SVG. */
function drawingBounds(element: Element) {
  const view = element.ownerDocument.defaultView!;
  if (element === element.ownerDocument.body) {
    return { x: 0, y: 0, width: view.innerWidth, height: view.innerHeight, room: { x: 0, y: 0 } };
  }
  const box = element.getBoundingClientRect();
  const read = (node: Element) => view.getComputedStyle(node);
  const size = element.localName === 'svg' ? svgSize(read(element), box) : box;
  const room = paintRoom(element, size.width, size.height, read);
  return { x: box.x - room.x, y: box.y - room.y, width: size.width + 2 * room.x, height: size.height + 2 * room.y, room };
}

/** The transform is around the drawing's centre, in the same units as its viewBox. */
function reflectDrawing(svg: Element, mirror: Mirror, bounds: ReturnType<typeof drawingBounds>) {
  const group = svg.ownerDocument.createElementNS(SVG_NS, 'g');
  const x = mirror[0] < 0 ? 2 * bounds.x + bounds.width : 0;
  const y = mirror[1] < 0 ? 2 * bounds.y + bounds.height : 0;
  group.setAttribute('transform', `matrix(${mirror[0]} 0 0 ${mirror[1]} ${x} ${y})`);
  group.append(...svg.children);
  svg.append(group);
}

async function captureSvg(element: Element, fontCss?: string) {
  const page = element.ownerDocument;
  return withAuthoredMotion(page, () => {
    const mirror = selectionMirror(element, el => page.defaultView!.getComputedStyle(el));
    return withoutTransform(element, async () => {
      const bounds = drawingBounds(element);
      if (!(bounds.width > 0 && bounds.height > 0)) throw new Error(uiText('The element has no size.'));
      const target = element === page.body ? page.documentElement : element;
      const doc = await elementSvg(target, bounds, { fontCss: fontCss ?? '' });
      const root = doc.documentElement;
      if (fontCss === undefined) for (const sheet of root.querySelectorAll('style')) sheet.remove();
      cleanSvg(root);
      root.setAttribute('width', String(Math.round(bounds.width * 100) / 100));
      root.setAttribute('height', String(Math.round(bounds.height * 100) / 100));
      for (const node of [...root.childNodes]) if (node.nodeType === Node.COMMENT_NODE) node.remove();
      if (mirror && fontCss === undefined) reflectDrawing(root, mirror, bounds);
      const missing = [...root.getElementsByTagNameNS(SVG_NS, 'image')].filter(image =>
        !image.getAttribute('href') && !image.getAttribute('xlink:href')).length;
      return { svg: writtenDrawingHrefs(new XMLSerializer().serializeToString(doc)), width: bounds.width, height: bounds.height, mirror, missing };
    });
  });
}

export async function elementImage(element: Element, options: RasterOptions = {}, onSkippedFonts?: (families: string[]) => void): Promise<Blob> {
  const fonts = await documentFonts(element.ownerDocument);
  if (fonts.skipped.length || fonts.unreadSheet) onSkippedFonts?.(fonts.skipped);
  if (needsBrowserPaint(element)) {
    try {
      const mirror = selectionMirror(element, el => element.ownerDocument.defaultView!.getComputedStyle(el));
      return await withoutTransform(element, async () => {
        const { width, height, room } = drawingBounds(element);
        const svg = await browserDrawing(element, width - 2 * room.x, height - 2 * room.y, 0, fonts.css, undefined, room);
        return rasterize(svg, width, height, { ...options, mirror });
      });
    } catch { /* Fall back to native SVG shapes when foreignObject is unavailable. */ }
  }
  const { svg, width, height, mirror } = await captureSvg(element, fonts.css);
  return rasterize(svg, width, height, { ...options, mirror });
}

/** The extension paints a centred SVG mask at its intrinsic size. Give fitted
 * masks that size in the asset itself, keeping the paths and the CSS mask. */
export async function captureFigmaHtml(element: Element): Promise<string> {
  const html = writtenDrawingHrefs(await captureHtml(element, 'figma'));
  if (!html.includes('mask-image:')) return html;
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const node of template.content.querySelectorAll<HTMLElement>('[style*="mask-image:"]')) {
    const style = node.style;
    if (style.maskSize !== 'contain' || style.maskRepeat !== 'no-repeat' || style.maskPosition !== '50% 50%') continue;
    const urls = cssUrls(style.maskImage);
    if (urls.length !== 1 || !urls[0]!.url.startsWith('data:image/svg+xml')) continue;
    const w = parseFloat(style.width), h = parseFloat(style.height);
    if (!(w > 0 && h > 0) || !style.width.endsWith('px') || !style.height.endsWith('px')) continue;
    try {
      const data = await (await fetch(urls[0]!.url)).text();
      const svg = new DOMParser().parseFromString(data, 'image/svg+xml').documentElement;
      if (svg.localName !== 'svg') continue;
      const sw = svg.getAttribute('width'), sh = svg.getAttribute('height');
      if (!sw || !sh || !/^\d+(?:\.\d+)?(?:px)?$/.test(sw) || !/^\d+(?:\.\d+)?(?:px)?$/.test(sh)) continue;
      const intrinsicW = parseFloat(sw), intrinsicH = parseFloat(sh);
      if (!intrinsicH || Math.abs(intrinsicW / intrinsicH - w / h) > 0.0001) continue;
      if (!svg.hasAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${intrinsicW} ${intrinsicH}`);
      svg.setAttribute('width', String(w));
      svg.setAttribute('height', String(h));
      const url = await blobToDataUrl(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
      style.maskImage = `url("${url}")`;
    } catch {
      // Leave any mask we cannot resize in its original embedded form.
    }
  }
  return template.innerHTML;
}

/* --------------------------------- command -------------------------------- */

let busy = false;

/** Copies the single selected element in a format. */
export async function copyAs(format: CaptureFormat): Promise<void> {
  if (busy) {
    toast.add({ title: uiText('Still copying\u2026') });
    return;
  }
  const element = selectedLiveElement();
  if (!element) {
    toast.add({ title: uiFormat`Select just one element to copy it as ${format.toUpperCase()}` });
    return;
  }
  if (!canCopyAs()) {
    toast.add({ title: uiText('This browser cannot copy images or markup to the clipboard.') });
    return;
  }
  busy = true;
  // Start the clipboard write on the press; the content can finish later. Where
  // the browser keeps the clipboard from the framed editor, the Shell writes it.
  let missing = 0;
  const content: Promise<Blob | string> = format === 'png' ? elementImage(element)
    : format === 'svg' ? captureSvg(element).then(result => { missing = result.missing; return result.svg; })
      : captureHtml(element, 'clipboard', count => { missing = count; }).then((read) => {
        const html = writtenDrawingHrefs(read);
        if (!html.trim()) throw new Error(uiText('The element is empty.'));
        if (html.length > MAX_HTML) throw new Error(uiText('This selection is too large to copy as HTML. Right-click a smaller element inside it and copy that instead.'));
        return html;
      });
  const as = (type: string): Promise<Blob> => {
    const blob = content.then((value) => (value instanceof Blob ? value : new Blob([value], { type })));
    blob.catch(() => undefined); // reported below, from `content`
    return blob;
  };
  const items: Record<string, Promise<Blob>> = format === 'png' ? { 'image/png': as('image/png') }
    : format === 'svg' ? { 'text/plain': as('text/plain'), ...(typeof ClipboardItem === 'undefined' || ClipboardItem.supports?.('image/svg+xml') ? { 'image/svg+xml': as('image/svg+xml') } : {}) }
      : { 'text/html': as('text/html'), 'text/plain': as('text/plain') };
  try {
    markOtherCopy();
    await writeClipboard(items, maybeSession()?.shell);
    const title = uiFormat`Copied as ${format.toUpperCase()}`;
    const description = !missing ? undefined : format === 'svg'
      ? missing === 1 ? uiText('One image couldn\u2019t be copied into the SVG and is left empty.') : uiFormat`${missing} images couldn\u2019t be copied into the SVG and are left empty.`
      : missing === 1 ? uiText('One image couldn\u2019t be copied and is missing from the copy.') : uiFormat`${missing} images couldn\u2019t be copied and are missing from the copy.`;
    toast.add({ title, description });
  } catch (error) {
    // Say what went wrong with the content, rather than how the clipboard took it.
    const reason = await content.then(() => error, (failure: unknown) => failure);
    toast.add({ title: uiFormat`Couldn\u2019t copy as ${format.toUpperCase()}`, description: reason instanceof Error ? reason.message : String(reason) });
  } finally {
    busy = false;
  }
}
