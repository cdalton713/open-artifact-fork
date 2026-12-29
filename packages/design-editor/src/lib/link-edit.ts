import { uiText } from '../i18n/locale.ts';
import { applySplices, attributeValue, formatAttribute, parseTemplate, type HtmlElement, type Splice } from '@openartifactsai/dc';

const DIRECT_MEDIA = new Set(['img', 'picture', 'svg', 'video', 'canvas', 'audio']);
const CONTROLS = new Set(['a', 'button', 'label', 'input', 'select', 'textarea', 'iframe', 'x-import']);

function containsAction(root: HtmlElement): boolean {
  return root.children.some(child => child.type === 'element' && (CONTROLS.has(child.tag) || child.tag === 'video' || containsAction(child)));
}

/** Changing a shared template from a single row would silently change its siblings. */
export function linkBlock(element: HtmlElement, whole = false): string | null {
  if (DIRECT_MEDIA.has(element.tag)) return uiText('Images, drawings and videos can\u2019t have a link yet. To link one, give the frame around it a link.');
  for (let node: HtmlElement | null = element; node; node = node.parent) {
    if (node.tag === 'sc-for') return uiText('This link repeats in a list, so it can\u2019t be changed here. Ask the agent to change it.');
    if (attributeValue(node, 'data-uneditable') !== undefined || node.tag === 'x-import') {
      return uiText('This component manages itself, so its link can\u2019t be changed here');
    }
    if (CONTROLS.has(node.tag) && !(node === element && node.tag === 'a')) {
      return uiText('This object is inside a link, button, label or form field, which can\u2019t hold a link');
    }
  }
  if (element.tag === 'a' && attributeValue(element, 'href')?.includes('{{')) return uiText('This link comes from data. Ask the agent to change it.');
  if (whole && element.tag !== 'a' && containsAction(element)) return uiText('It can\u2019t have a link: something inside it already responds to clicks (a link, button, field, video or component)');
  return null;
}

export function attributeBlock(element: HtmlElement, name: string): string | null {
  if (name === 'srcdoc') return uiText('This embedded page\u2019s HTML can\u2019t be edited here. Ask the agent to change it.');
  return name === 'href' && element.tag === 'a' ? linkBlock(element) : null;
}

interface LinkContent {
  html: string;
  change?: { anchor: HtmlElement; href: string };
}

/** HTML copied into an existing link can include another link, which HTML cannot nest. */
export function insideLink(element: HtmlElement, html: string): LinkContent {
  if (!html.toLowerCase().includes('<a')) return { html };
  let anchor: HtmlElement | null = element;
  while (anchor && anchor.tag !== 'a') anchor = anchor.parent;
  if (!anchor) return { html };
  const edits: Splice[] = [];
  let change: LinkContent['change'];
  const writable = !linkBlock(anchor);
  for (const inner of parseTemplate(html).elements) {
    if (inner.tag !== 'a') continue;
    const address = attributeValue(inner, 'href');
    if (writable && address && URL.canParse(address) && /^https?:\/\//i.test(address) && !/[\s<>]/.test(address) && !address.includes('{{')) {
      change = { anchor, href: address };
    }
    const style = attributeValue(inner, 'style');
    const styled = inner.attrs.some(attr => !['href', 'target', 'rel'].includes(attr.name.toLowerCase()));
    edits.push(
      { start: inner.start, end: inner.openEnd, text: styled ? `<span ${formatAttribute('style', style ?? '')}>` : '' },
      { start: inner.closeStart, end: inner.end, text: styled ? '</span>' : '' },
    );
  }
  return { html: applySplices(html, edits), ...(change ? { change } : {}) };
}
