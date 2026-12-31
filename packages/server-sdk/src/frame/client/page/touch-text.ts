/**
 * Text and fields in Safari on a phone or a tablet, and in the other browsers there: it enlarges the text of a page that
 * is wider than the screen, and draws date fields wider than the box they are in.
 */

export const isTouchWebKit = (): boolean => CSS.supports('-webkit-touch-callout', 'default');

/**
 * How many times too large the browser draws text in a part zoomed to `zoom`, by the size it says the text has and by the
 * room a letter takes. 1: the text is scaled with its part.
 */
function growthAt(zoom: number, sizeAdjust: string, fontSize: number): number {
  const measure = (partZoom: number): { size: number; share: number } => {
    const part = document.createElement('div');
    part.style.cssText = `position:fixed;visibility:hidden;width:900px;max-width:none!important;zoom:${partZoom};-webkit-text-size-adjust:${sizeAdjust}`;
    const letter = document.createElement('span');
    letter.style.cssText = `display:inline!important;font-size:${fontSize}px`;
    letter.textContent = 'M';
    part.append(letter);
    document.documentElement.append(part);
    const size = parseFloat(getComputedStyle(letter).fontSize);
    const share = letter.getBoundingClientRect().width / part.getBoundingClientRect().width;
    part.remove();
    return { size, share };
  };
  const [zoomed, plain] = [measure(zoom), measure(1)];
  return Math.max(zoomed.size / plain.size, zoomed.share / plain.share || 0);
}

/** The browser makes up for the zoom of a part by drawing its text larger. `auto`: when the page has not asked it not to. */
export const enlargesZoomedText = (sizeAdjust: '100%' | 'auto' = '100%'): boolean => isTouchWebKit() && growthAt(0.5, sizeAdjust, 100) >= 1.5;

/** The smallest size in pixels that the reader's browser draws text at, to a tenth; 0 when it is next to nothing. */
export function smallestTextSize(): number {
  // A letter of 20 pixels in a part at one hundredth would be a fifth of a pixel.
  const smallest = Math.round(2 * growthAt(0.01, '100%', 20)) / 10;
  return smallest > 1.5 ? smallest : 0;
}

function addSheet(css: string): CSSStyleSheet {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  return sheet;
}

/** The widths a page is laid out at as a whole, where its text has to keep its size: sheets of paper are among them. */
const WHOLE_WIDTHS = [675, 793, 816, 1056, 1122];

const DATE_FIELDS = ['date', 'datetime-local', 'month', 'time', 'week'].map((type) => `[type=${type}]`).join();

const hiddenHeight = (box: Element): number => box.scrollHeight - box.clientHeight;

/** The text of a page that has itself made larger keeps its written size on paper. */
const PAPER_TEXT = '@layer own{body{-webkit-text-size-adjust:100%!important}}';
const ON_PAPER = `@media print{${PAPER_TEXT}}`;
const LOOK_AGAIN_MS = 200;

/**
 * A page that asks for larger text keeps to the written size on paper, and on the screen too when the larger text is what
 * no longer fits its large boxes: that is tried, and stays only if what was cut off comes back.
 */
function keepEnlargedTextInside(): void {
  let sheet: CSSStyleSheet | undefined;
  let watch: ResizeObserver | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Boxes that fit because of the smaller text, and boxes it did nothing for. */
  let helped: Element[] = [];
  const hopeless = new WeakSet<Element>();
  /** The heights of the cut boxes at the last look: they are judged once they stand still. */
  let lastHeights = new Map<Element, number>();
  const later = (): void => {
    timer ??= setTimeout(() => {
      timer = undefined;
      look();
    }, LOOK_AGAIN_MS);
  };
  const cutBoxes = (): Element[] =>
    [...document.querySelectorAll('body, body *')].filter((box) => box.clientWidth >= 500 && box.clientHeight >= 500 && hiddenHeight(box) > 40 && !hopeless.has(box) && /hidden|clip/.test(getComputedStyle(box).overflowY));
  const look = (): void => {
    if (!document.body || helped.some((box) => box.clientHeight > 0)) return;
    const helpedBefore = helped.length > 0 ? helped : null;
    helped = [];
    if (helpedBefore) sheet?.replaceSync(ON_PAPER);
    if (!(parseFloat(getComputedStyle(document.body).getPropertyValue('-webkit-text-size-adjust')) > 100)) return;
    sheet ??= addSheet(ON_PAPER);
    if (!watch) {
      watch = new ResizeObserver(later);
      watch.observe(document.documentElement);
    }
    const boxes = cutBoxes();
    const heights = new Map(boxes.map((box) => [box, box.clientHeight]));
    const standsStill = boxes.every((box) => lastHeights.get(box) === box.clientHeight);
    lastHeights = heights;
    if (boxes.length === 0) return;
    if (!standsStill) {
      if (helpedBefore) {
        helped = helpedBefore;
        sheet.replaceSync(PAPER_TEXT);
      }
      return later();
    }
    const hidden = new Map(boxes.map((box) => [box, hiddenHeight(box)]));
    const scrolled = [...document.querySelectorAll('*')].filter((box) => box.scrollTop || box.scrollLeft).map((box) => ({ box, top: box.scrollTop, left: box.scrollLeft }));
    sheet.replaceSync(PAPER_TEXT);
    helped = boxes.filter((box) => hiddenHeight(box) < Math.min(hidden.get(box)! / 2, 100));
    for (const box of helped) watch.observe(box);
    if (helped.length > 0) return;
    sheet.replaceSync(ON_PAPER);
    for (const box of boxes) hopeless.add(box);
    for (const { box, top, left } of scrolled) if (box.scrollTop !== top || box.scrollLeft !== left) box.scrollTo({ top, left, behavior: 'instant' });
  };
  for (const type of ['DOMContentLoaded', 'load', 'resize']) addEventListener(type, later);
  later();
}

/** Installed by client/page.ts. Rules of the page itself win over what is set here. */
export function keepTouchTextInside(): void {
  if (!isTouchWebKit()) return;
  const keep = ':where(html){-webkit-text-size-adjust:100%}';
  addSheet(enlargesZoomedText() ? `@media ${WHOLE_WIDTHS.map((width) => `(width:${width}px)`).join()}{${keep}}` : keep);
  addSheet(`:where(input:is(${DATE_FIELDS}):not([class*=max-w])){max-width:-webkit-fill-available}`);
  keepEnlargedTextInside();
}
