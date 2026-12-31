/** What kind of box an element is and where it stands: what the layouts for paper ask of the page. */

/** Elements that show a picture, or something else with a size of its own. */
export const PICTURES = 'canvas, svg, img, video, iframe';

export const childrenOf = (element: Element): HTMLElement[] => [...element.querySelectorAll<HTMLElement>(':scope > *')];

/** All elements of the page's body, itself included. */
export const bodyElements = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('body, body *')];

/** The elements around this one, nearest first, up to the body. */
export function ancestors(element: Element): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (let at = element.parentElement; at && at !== document.documentElement; at = at.parentElement) found.push(at);
  return found;
}

/** One of these words stands in a computed value. */
export const mentions = (value: string, ...words: string[]): boolean => words.some((word) => value.includes(word));

export const isSeen = (element: Element): boolean => element.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) !== false;

export const scrolls = (overflow: string): boolean => /auto|scroll/.test(overflow);
export const cutsOff = (overflow: string): boolean => /hidden|clip/.test(overflow);

/** The content is longer than the box, which scrolls it or cuts it off. */
export const holdsBack = (element: Element): boolean => getComputedStyle(element).overflowY !== 'visible' && element.scrollHeight > element.clientHeight + 1;

/** The boxes around an element that may cut it off. The body's own overflow goes to the window unless the root has one too. */
export function clippers(element: Element): HTMLElement[] {
  const isWindow = [document.documentElement, document.body].some((each) => getComputedStyle(each).overflowY === 'visible');
  return ancestors(element).filter((at) => !(isWindow && at === document.body) && getComputedStyle(at).overflowY !== 'visible');
}

export const isPlaced = ({ position }: CSSStyleDeclaration): boolean => /absolute|fixed/.test(position);
export const isInFlow = (style: CSSStyleDeclaration): boolean => !isPlaced(style) && ['none', ''].includes(style.float);

export const paints = ({ backgroundColor, backgroundImage }: CSSStyleDeclaration): boolean =>
  !/^(?:rgba\(0, 0, 0, 0\)|transparent|)$/.test(backgroundColor) || !/^(?:none|)$/.test(backgroundImage);

export const laysOutChildren = ({ display }: CSSStyleDeclaration): boolean => /flex|grid/.test(display);

export const hasText = (element: Element): boolean => /\S/.test(element.textContent ?? '');
/** Text stands in the element itself, not only in what it holds. */
export const hasOwnText = (element: Element): boolean => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && /\S/.test(node.nodeValue ?? ''));

/** The width and height that two boxes share; less than nothing for the space between them. */
export const sharedSize = (one: DOMRect, other: DOMRect): [width: number, height: number] => [
  Math.min(one.right, other.right) - Math.max(one.left, other.left),
  Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top),
];

/** The text on the page that can be seen, with the box it stands in and a range around it. */
export function* seenTexts(): Generator<{ node: Text; box: Element; range: Range }> {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const { currentNode: node } = walker;
    const box = node.parentElement;
    if (!(node instanceof Text) || !box || !/\S/.test(node.data) || !isSeen(box)) continue;
    const range = new Range();
    range.selectNodeContents(node);
    yield { node, box, range };
  }
}

/** Its content runs on in more than one text column. */
export function hasColumns(element: Element): boolean {
  const { columnCount, columnWidth, columnGap, display } = getComputedStyle(element);
  const [count, width, gap] = [Number(columnCount), parseFloat(columnWidth), parseFloat(columnGap) || 0];
  if (!(count > 1 || width > 0) || count === 1 || /flex|grid/.test(display) || element.getClientRects().length === 0) return false;
  return !(width > 0 && element.clientWidth > 0 && element.clientWidth < 2 * width + gap);
}

/** A distance down the page, wherever it is scrolled to. */
export const topOf = (element: Element): number => element.getBoundingClientRect().top + scrollY;
export const bottomOf = (element: Element): number => element.getBoundingClientRect().bottom + scrollY;

/** Something that can be seen starts at this height of the page or below it, outside of what scrolls or is fixed. */
export function reachesBelow(height: number, at: Element = document.body): boolean {
  return childrenOf(at).some((element) => {
    const { position, overflowY } = getComputedStyle(element);
    if (position === 'fixed') return false;
    if (isSeen(element) && element.getBoundingClientRect().height > 0 && topOf(element) >= height) return true;
    return (overflowY === 'visible' || element.scrollHeight <= element.clientHeight) && reachesBelow(height, element);
  });
}

export const pageHeight = (): number => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);

export const zoomOf = (element: Element): number => Number(getComputedStyle(element).zoom) || 1;
/** What an element is scaled by, all that is around it included. */
export const wholeZoomOf = (element: Element): number => [element, ...ancestors(element)].reduce((zoom, at) => zoom * zoomOf(at), 1);

/** The shadow roots in here, those inside others included. */
export function shadowRoots(root: ParentNode = document): ShadowRoot[] {
  const found: ShadowRoot[] = [];
  for (const { shadowRoot } of root.querySelectorAll('*')) if (shadowRoot instanceof ShadowRoot) found.push(shadowRoot, ...shadowRoots(shadowRoot));
  return found;
}
export const documentAndShadows = (): (Document | ShadowRoot)[] => [document, ...shadowRoots()];

/** The value of `height` with which the element's whole box is this many pixels high. */
export function heightValue(element: Element, height: number): string {
  const style = getComputedStyle(element);
  if (style.boxSizing === 'border-box') return `${Math.max(0, height)}px`;
  const around = [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth];
  return `${Math.max(0, around.reduce((left, edge) => left - (parseFloat(edge) || 0), height))}px`;
}

/** A browser whose text columns can follow one another downwards (WebKit). */
export const isWebKit = (): boolean => CSS.supports('-webkit-column-axis', 'vertical');
export const isAppleBrowser = (): boolean => navigator.vendor.startsWith('Apple');
