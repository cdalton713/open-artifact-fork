/**
 * What is wider than its box scrolls sideways on the screen; on paper it is scaled down until all of it shows. The names
 * beside a chart and the headings over a table are scaled along, so that they still belong to it.
 */

import { ancestors, bodyElements, childrenOf, cutsOff, hasOwnText, heightValue, holdsBack, isPlaced, isSeen, scrolls } from './boxes.ts';
import { roomFor, snappingSlides } from './decks.ts';
import { keepTableLines, TextSizes, type TextScaling } from './text-size.ts';
import { Changes, styleOf } from './undo.ts';

/** What would have to be scaled to this or less is too small to read: it stays cut off. */
const LEAST_ZOOM = 0.5;
const MOST_ROUNDS = 4;

const inlineZoom = (element: Element): string => styleOf(element)?.zoom ?? '';

/** How far tables that nothing else holds stick out of the box at a side. */
function tableOverhang(box: Element): number {
  const rect = box.getBoundingClientRect();
  let most = 0;
  for (const table of box.querySelectorAll('table')) {
    if (isPlaced(getComputedStyle(table)) || !isSeen(table)) continue;
    if (ancestors(table).find((at) => getComputedStyle(at).overflowX !== 'visible') !== box) continue;
    const { left, right } = table.getBoundingClientRect();
    if (left < rect.right && right > rect.left) most = Math.max(most, right - rect.right, rect.left - left);
  }
  return most;
}

/** The share of the box's content that shows across; 1: all of it. */
function shownAcross(box: Element): number {
  if (scrolls(getComputedStyle(box).overflowX)) return box.clientWidth / box.scrollWidth;
  const { width } = box.getBoundingClientRect();
  return width / (width + tableOverhang(box));
}

/** The parts of the box that cut something off, with the share of it that shows. */
function cutsIn(box: Element): Map<Element, number> {
  const cuts = new Map<Element, number>();
  for (const part of box.querySelectorAll(':not(svg, svg *)')) {
    const shares = [part.clientWidth / part.scrollWidth, part.clientHeight / part.scrollHeight];
    const isCut = part.scrollWidth > part.clientWidth + 2 || part.scrollHeight > part.clientHeight + 2;
    if (part.clientWidth > 0 && isCut) cuts.set(part, Math.min(...shares));
  }
  return cuts;
}

/** In a row of a flex box the width that is written has to count. */
function fixedInRow(box: Element): Record<string, string> {
  const { display, flexDirection } = getComputedStyle(box.parentElement!);
  return display.endsWith('flex') && flexDirection === 'row' ? { 'flex-grow': '0', 'flex-shrink': '0', 'flex-basis': 'auto' } : {};
}

const zoomed = (box: Element, zoom: number, width: number): Record<string, string> => ({
  zoom: String(zoom),
  width: `${width / zoom}px`,
  ...fixedInRow(box),
  'max-width': 'none',
  'box-sizing': 'border-box',
});

/**
 * How the text of a scaled part gets its size. `left`: by the browser. `written`: by a size on every element. `any`: by
 * the browser, whatever that cuts off.
 */
type TextWay = 'left' | 'written' | 'any';

interface Fit {
  changes: Changes;
  /** How many parts are cut off that were not before. */
  cuts: number;
}

/** Scales the box to its content one way. Null: it does not get there. */
function fitOneWay(box: HTMLElement, way: TextWay, scaling: TextScaling): Fit | null {
  const changes = new Changes();
  let share = shownAcross(box);
  const width = box.offsetWidth - ('flex-basis' in fixedInRow(box) ? 0.5 : 0);
  const cutBefore = way === 'any' ? null : cutsIn(box);
  const drawLines = keepTableLines(box, changes);
  const texts = way === 'written' ? new TextSizes(box, changes, scaling.smallest, share) : null;
  // Letters held at the browser's smallest size leave the box wider than its zoom says: it is a rough fit then.
  const isRough = way === 'left' && scaling.smallest > 0;
  let zoom = Math.min(1, share * (texts?.shrunk ?? 1));
  let textScale = 1;
  for (let round = 1; ; round++) {
    if (scaling.enlarges) changes.force(box, { '-webkit-text-size-adjust': texts ? '100%' : 'auto' });
    changes.force(box, zoomed(box, zoom, width));
    drawLines(zoom);
    texts?.write(zoom, textScale);
    const missing = 1 - share;
    share = shownAcross(box);
    zoom *= share;
    if (share < 0.99) {
      // Another round only while each leaves clearly less missing.
      if (round < MOST_ROUNDS && 1 - share < missing * (isRough ? 0.6 : 1)) continue;
      changes.undo();
      return null;
    }
    if (!cutBefore) return { changes, cuts: 0 };
    const worse = [...cutsIn(box)].flatMap(([part, shown]) => {
      const before = cutBefore.get(part);
      if (before === undefined) return [shown];
      return !isRough && shown < before * 0.95 ? [shown / before] : [];
    });
    const least = Math.min(1, ...worse);
    if (texts && textScale === 1 && least < 1 && least > 0.8) {
      textScale = least;
      continue;
    }
    return { changes, cuts: worse.length };
  }
}

/** Scales the box until all of its content shows, the way that cuts off least inside of it. */
function fitToContent(box: HTMLElement, scaling: TextScaling): Changes | null {
  if (scaling.enlarges || scaling.smallest > 0) {
    const left = fitOneWay(box, 'left', scaling);
    if (left?.cuts === 0) return left.changes;
    left?.changes.undo();
    const written = fitOneWay(box, 'written', scaling);
    if (written && (written.cuts === 0 || written.cuts < (left?.cuts ?? Infinity))) return written.changes;
    written?.changes.undo();
  }
  return fitOneWay(box, 'any', scaling)?.changes ?? null;
}

/** The scale of what the page says about places: `box` pixels the scaled box is shown in, `page` pixels to a pixel of the page. */
interface Scales {
  box: number;
  page: number;
}

/**
 * Something scaled may stand further in than before. Moves it out until `anchor` starts a pixel from where it did, unless
 * that takes it down the page.
 */
function keepAtEdge(element: HTMLElement, anchor: Element, before: DOMRect, scale: number, changes: Changes): void {
  const style = getComputedStyle(element);
  const isRtl = style.direction === 'rtl';
  const side = isRtl ? 'right' : 'left';
  const property = style.position !== 'static' && parseFloat(style.getPropertyValue(side)) ? side : `margin-${side}`;
  const missing = (): number => {
    const rect = anchor.getBoundingClientRect();
    return isRtl ? rect.right * scale - before.right : before.left - rect.left * scale;
  };
  const { top } = anchor.getBoundingClientRect();
  const first = missing();
  const written = parseFloat(style.getPropertyValue(property)) || 0;
  // A box that moved by more than its own margin was moved by something else.
  if (first <= 1 || (element === anchor && first > written)) return;
  const steps = new Changes();
  let at = { value: written, missing: first };
  let next = written + first - 1;
  for (let round = 0; round < 6 && Math.abs(at.missing - 1) >= 1; round++) {
    steps.force(element, { [property]: `${next}px` });
    const now = { value: next, missing: missing() };
    const perPixel = (at.missing - now.missing) / (now.value - at.value);
    next += (now.missing - 1) / (perPixel > 0.1 ? perPixel : 1);
    at = now;
  }
  if (at.missing > -1 && at.missing < first && anchor.getBoundingClientRect().top <= top + 1) changes.absorb(steps);
  else steps.undo();
}

const DRAWN = 'svg, canvas, img, table';
const isControl = (part: Element): boolean => part.matches('a, button, input');
const isScaledOrCut = (part: Element): boolean => !!styleOf(part) && (!!inlineZoom(part) || (getComputedStyle(part).overflowX !== 'visible' && shownAcross(part) < 1));

/** Narrow boxes beside a chart with short words down most of its height: the names of its rows. */
function rowNames(chart: Element, rect: DOMRect): HTMLElement[] {
  return childrenOf(chart.parentElement!).filter((side) => {
    if (side === chart || !styleOf(side)) return false;
    const own = side.getBoundingClientRect();
    const isDrawn = side.matches(DRAWN) || !!side.querySelector(DRAWN);
    if (own.width > rect.width * (isDrawn ? 0.3 : 0.45) || own.height > rect.height * 1.2 || own.top > rect.bottom || own.bottom < rect.top) return false;
    const parts = [side, ...side.querySelectorAll(':not(title, desc, style, script)')];
    if (parts.some((part) => isControl(part) || isScaledOrCut(part))) return false;
    const worded = parts.filter(hasOwnText);
    if (worded.some((part) => (part.textContent ?? '').trim().length > 40)) return false;
    const tops = worded.map((part) => part.getBoundingClientRect().top).filter((top) => top >= rect.top - 9 && top <= rect.bottom);
    return Math.max(...tops) - Math.min(...tops) > rect.height / 2;
  });
}

interface Names {
  element: HTMLElement;
  rect: DOMRect;
  holdsBack: boolean;
}

/** Scales the names of a chart's rows as much as the chart, and puts them where they stood against it. */
function scaleNames({ element, rect, holdsBack: isCut }: Names, chart: HTMLElement, chartRect: DOMRect, scales: Scales, scaling: TextScaling, changes: Changes): void {
  const zoom = Number(inlineZoom(chart));
  const texts = scaling.enlarges ? new TextSizes(element, changes, 0, 1) : null;
  const { position, translate } = getComputedStyle(element);
  const isAbsolute = position === 'absolute';
  if (texts) changes.force(element, { '-webkit-text-size-adjust': '100%' });
  changes.force(element, { ...(isAbsolute && !isCut && { height: heightValue(element, rect.height / scales.page) }), zoom: String(zoom) });
  texts?.write(zoom, 1);
  if (!isAbsolute) return keepAtEdge(element, chart, chartRect, scales.box, changes);
  const now = element.getBoundingClientRect();
  const isAfter = rect.left > chartRect.left + chartRect.width / 2;
  const across = isAfter ? rect.right - now.right * scales.box : rect.left - now.left * scales.box;
  const down = (chart.getBoundingClientRect().top - now.top) * scales.box + (rect.top - chartRect.top) * zoom;
  const own = translate && translate !== 'none' ? translate.split(' ') : [];
  const moved = [across, down].map((pixels, axis) => `calc(${own[axis] ?? '0px'} + ${pixels / scales.page / zoom}px)`);
  changes.force(element, { translate: moved.join(' ') });
}

const contentWidth = (element: Element): number => Math.max(element.scrollWidth, ...childrenOf(element).map((child) => child.getBoundingClientRect().width));

/** The strip stands right over or under the scroller and is as wide inside and out: a script moves it along with it. */
function isHeadingOf(strip: Element, scroller: Element): boolean {
  if (inlineZoom(strip) || Math.abs(contentWidth(strip) - scroller.scrollWidth) >= 20) return false;
  const [own, rect] = [strip.getBoundingClientRect(), scroller.getBoundingClientRect()];
  const touches = Math.abs(own.bottom - rect.top) < 20 || Math.abs(own.top - rect.bottom) < 20;
  if (!touches || Math.abs(own.width - rect.width) >= 20 || Math.abs(own.left - rect.left) >= 2) return false;
  return shownAcross(strip) === 1 && rowNames(strip, own).length === 0;
}

/** Scales a strip of headings as much as its scroller. A page that notices and moves the headings by itself gets it back. */
function scaleHeading(strip: HTMLElement, rect: DOMRect, zoom: number, scales: Scales, scaling: TextScaling, changes: Changes): void {
  const steps = new Changes();
  const texts = scaling.enlarges ? new TextSizes(strip, steps, 0, 1) : null;
  if (texts) steps.force(strip, { '-webkit-text-size-adjust': '100%' });
  steps.force(strip, zoomed(strip, zoom, rect.width / scales.page));
  texts?.write(zoom, 1);
  keepAtEdge(strip, strip, rect, scales.box, steps);
  /** How far the headings reach from the first to the last, against the strip. */
  const spread = (): number => {
    const leaves = [...strip.querySelectorAll('*')].filter((part) => part.childElementCount === 0).map((part) => part.getBoundingClientRect());
    const shown = leaves.filter(({ width }) => width > 0);
    return (Math.max(...shown.map(({ right }) => right)) - Math.min(...shown.map(({ left }) => left))) / strip.getBoundingClientRect().width;
  };
  const before = spread();
  const observer = new MutationObserver(() => {
    if (Math.abs(spread() - before) > 0.01) steps.undo();
  });
  observer.observe(strip, { attributeFilter: ['style', 'width', 'x'], childList: true, subtree: true });
  steps.add(() => observer.disconnect());
  changes.add(() => steps.undo());
}

const isSidewaysDeck = (box: HTMLElement, windowHeight: number, pageText: number): boolean =>
  /^(?:x|inline|both)/.test(getComputedStyle(box).scrollSnapType) && snappingSlides(box, windowHeight, pageText).length > 0 && roomFor(box) !== null;

/** Scales everything that is too wide for its box, but for decks, whose slides get sheets of their own. */
export function fitWideContent(changes: Changes, windowHeight: number, pageText: number, scaling: TextScaling): void {
  const strips = bodyElements().filter((element) => styleOf(element) && cutsOff(getComputedStyle(element).overflowX) && contentWidth(element) > element.clientWidth + 1);
  for (const box of bodyElements()) {
    if (box.clientWidth >= box.scrollWidth || !styleOf(box) || inlineZoom(box) || getComputedStyle(box).overflowX === 'visible') continue;
    const share = shownAcross(box);
    if (!(share < 1 && share > LEAST_ZOOM) || isSidewaysDeck(box, windowHeight, pageText)) continue;
    // Without its scrollbar the box is as high as the chart in it.
    const bare = new Changes();
    bare.force(box, { 'scrollbar-width': 'none' });
    const chartRect = box.getBoundingClientRect();
    const names = rowNames(box, chartRect).map((element): Names => ({ element, rect: element.getBoundingClientRect(), holdsBack: holdsBack(element) }));
    bare.undo();
    const rect = box.getBoundingClientRect();
    const headings = strips.filter((strip) => strip !== box && isHeadingOf(strip, box)).map((strip) => ({ strip, rect: strip.getBoundingClientRect() }));
    const page = rect.width / box.offsetWidth;
    const tallest = (): number => Math.max(...childrenOf(box).map((child) => child.getBoundingClientRect().height));
    const tallBefore = tallest();
    const hasTable = box.localName === 'table' || tableOverhang(box) > 1;
    const fit = fitToContent(box, hasTable ? scaling : { ...scaling, smallest: 0 });
    if (!fit) continue;
    changes.absorb(fit);
    const zoom = Number(inlineZoom(box));
    // Some browsers give the place of a scaled box in its own pixels: then it seems wider than it was.
    const scales: Scales = { box: rect.width / box.getBoundingClientRect().width < (1 + zoom) / 2 ? zoom : 1, page };
    keepAtEdge(box, box, rect, scales.box, changes);
    for (const heading of headings) scaleHeading(heading.strip, heading.rect, zoom, scales, scaling, changes);
    // A chart that keeps its height in the scaled box has not moved away from its names.
    if (tallest() < tallBefore * (0.5 + 0.5 / zoom)) for (const each of names) scaleNames(each, box, chartRect, scales, scaling, changes);
  }
}
